import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'

await test('changing periods discards a failed or pending index history export without losing the URL filter', async () => {
  const { providers, url, calls } = googleFixture()
  await using p = await product(providers, () => 'fixture-gsc')
  const { page, site, click, accept, dialog, visible } = p
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await click('Search Console verbinden')
  await dialog.getByLabel('Name für diesen Zugang').fill('Agentur')
  await accept('Mit Google verbinden')
  await accept('Properties abrufen')
  await dialog.getByLabel('Property auswählen').waitFor()
  await accept('Property verbinden')
  await visible('rosen pflegen')
  await page.getByLabel('Öffentliche URLs, eine pro Zeile').fill(url + '\n' + url + '/rot')
  await page.getByRole('checkbox', { name: 'Im Prüfverlauf dieser Website speichern' }).check()
  await click('Indexstatus abrufen')
  const history = page.locator('.gi-history')
  const filter = history.getByLabel('URL filtern')
  const period = periodPicker(page)
  const download = history.getByRole('button', { name: 'Verlauf exportieren' })
  const retry = history.getByRole('button', { name: 'Erneut versuchen', exact: true })
  await history.getByRole('button', { name: url, exact: true }).waitFor()
  // A new period loads its own report. The export itself never asks Google again.
  const inspections = () => calls.filter((path) => path.endsWith('index:inspect')).length
  const before = inspections()
  await filter.fill('/rot')
  await page.route('**/google/history', (route) => route.abort(), { times: 1 })
  await download.click()
  await retry.waitFor()
  await period.choose(7)
  await page.waitForURL(/(?:zeit|period)=(?:%22)?7(?:%22)?(?:&|$)/)
  await retry.waitFor({ state: 'hidden' })
  assert.equal(await filter.inputValue(), '/rot')
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const files: string[] = []
  page.on('download', (file) => files.push(file.suggestedFilename()))
  await page.route(
    '**/google/history',
    async (route) => {
      const response = await route.fetch()
      ready.resolve()
      await release.promise
      await route.fulfill({ response })
      done.resolve()
    },
    { times: 1 },
  )
  await download.click()
  await ready.promise
  try {
    await period.choose(180)
    await page.waitForURL(/(?:zeit|period)=(?:%22)?180(?:%22)?(?:&|$)/)
    await filter.waitFor()
    assert.ok(await filter.isEnabled())
  } finally {
    release.resolve()
  }
  await done.promise
  assert.equal(await filter.inputValue(), '/rot')
  await filter.fill('')
  const file = page.waitForEvent('download')
  await download.click()
  const rows: Buffer[] = []
  for await (const chunk of await (await file).createReadStream()) rows.push(chunk as Buffer)
  assert.equal(Buffer.concat(rows).toString('utf8').trim().split('\n').length, 3)
  assert.equal(files.length, 1)
  assert.equal(inspections(), before)
  p.clean()
})
