import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('research separates interactive examples from stored opportunities and passes the selected context to the database', async () => {
  await using p = await product({ suggestionsEnabled: true, suggestionSet: randomUUID() })
  const { page, site, visible, screens, click, dialog } = p
  let sent = 0
  await page.route('**/keywords/suggest', async (route) => {
    sent++
    await route.abort()
  })
  const root = site.origin + '/#/keywords?site=' + site.fixture.a
  const region = page.getByRole('combobox', { name: 'Markt', exact: true })
  const rows = page.getByRole('table')
  const heading = page.getByRole('main')
  const options = page.getByRole('button', { name: 'Optionen', exact: true })
  await page.goto(root)
  await visible('Probier eine Suche')
  await visible('Beispiele aus Rankings und Search Console')
  for (const term of [
    'gravelbike test',
    'e-bike leasing arbeitnehmer',
    'kinderfahrrad 20 zoll',
    'fahrrad inspektion kosten',
  ]) {
    await page.getByRole('button', { name: new RegExp('^' + term + ' ') }).waitFor()
  }
  await page.getByRole('button', { name: /^kinderfahrrad 20 zoll / }).click()
  await rows.getByRole('button', { name: 'kinderfahrrad 20 zoll', exact: true }).waitFor()
  await visible('18.100')
  await click('Neue Suche')
  await page.getByRole('button', { name: /^wie oft fahrradkette ölen / }).click()
  await visible('Für dieses Beispiel sind keine Messwerte hinterlegt.')
  await click('Neue Suche')
  await options.click()
  await screens('kw-opportunity-example')
  await page.setViewportSize({ width: 375, height: 900 })
  const groups = await page
    .locator('#kr-options > div')
    .evaluateAll((nodes) => nodes.map((node) => node.scrollHeight - node.clientHeight))
  assert.deepEqual(groups, [0, 0, 0])
  await page.setViewportSize({ width: 1440, height: 940 })
  const owner = await featureClient(site, 'owner')
  const result = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'AT',
        language: 'en',
        device: 'mobile',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: [
          { phrase: 'Rosenbogen', topic: null },
          { phrase: 'Rosenbogen stabil', topic: null },
        ],
      }),
    ),
  )
  assert.equal(result.ids.length, 2)
  await ok(
    await owner.call('documents/save', {
      id: randomUUID(),
      version: null,
      title: 'baum.example · AT',
      maximumCents: 0,
      body: { kind: 'competitor', domain: 'baum.example', market: 'AT', note: null },
    }),
  )
  await ok(
    await owner.call('keywords/readings', {
      id: result.ids[0],
      reading: {
        kind: 'serp',
        costCents: 0,
        source: 'manual',
        observedAt: Date.now() - 4000,
        value: {
          depth: 2,
          results: [
            { absolute: 1, organic: 1, url: 'https://baum.example/rosen', title: null },
            { absolute: 2, organic: 2, url: 'https://rose.example/rosen', title: null },
          ],
        },
      },
    }),
  )
  await page.reload()
  await visible('Rankings und Datenbank')
  await visible('Für diesen Markt und dieses Gerät gibt es noch keine passenden Keywords.')
  assert.doesNotMatch(await heading.innerText(), /alpenrad|gravelbike|Rosenbogen/i)
  await region.selectOption('AT-en')
  await options.click()
  await click('Mobil')
  await page.getByRole('button', { name: /^Rosenbogen stabil/ }).waitFor()
  assert.doesNotMatch(await heading.innerText(), /baum\.example/)
  await page.getByLabel('Lücke zu Wettbewerbern berechnen').check()
  await visible('Wettbewerber rankt, wir nicht')
  const period = page.locator('#period-header select')
  assert.equal(await period.inputValue(), '30')
  await period.selectOption('7')
  assert.equal(await period.inputValue(), '7')
  await visible('Wettbewerber rankt, wir nicht')
  assert.match(await heading.innerText(), /baum\.example auf Position 1/)
  await click('500')
  await page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' }).fill('Rosenbogen')
  await click('Suchen')
  const related = rows.getByText('Rosenbogen stabil', { exact: true })
  await related.waitFor()
  await page.getByLabel('Verwandte Begriffe einbeziehen').uncheck()
  await related.waitFor({ state: 'hidden' })
  await rows.getByText('Rosenbogen', { exact: true }).waitFor()
  await click('Autocomplete')
  assert.equal(await dialog.getByLabel('Suchmarkt').inputValue(), 'AT')
  assert.equal(await dialog.getByLabel('Suchsprache').inputValue(), 'en')
  await click('Abbrechen')
  assert.equal(sent, 0)
  await screens('kw-opportunity-results')
  await click('Datenbank öffnen')
  await page.waitForURL((u) => u.hash.startsWith('#/datenbank'))
  assert.doesNotMatch(page.url(), /Rosenbogen/)
  assert.equal(await page.getByRole('searchbox', { name: 'Keywords suchen' }).inputValue(), 'Rosenbogen')
  const more = page.getByRole('button', { name: 'Weitere Filter', exact: true })
  if ((await more.getAttribute('aria-expanded')) === 'false') await more.click()
  assert.equal(await page.getByRole('combobox', { name: 'Alle Märkte', exact: true }).inputValue(), 'AT')
  assert.equal(await page.getByRole('combobox', { name: 'Suchsprache', exact: true }).inputValue(), 'en')
  assert.equal(
    await page.getByRole('combobox', { name: 'Alle Geräte', exact: true }).inputValue(),
    'mobile',
  )
  await page.goto(root)
  await visible('Rankings und Datenbank')
  await region.selectOption('AT-en')
  await options.click()
  await click('Mobil')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await visible('Rankings and database')
  await page.getByRole('button', { name: /^Rosenbogen stabil/ }).waitFor()
  await screens('kw-opportunity-dark')
  p.clean()
})
