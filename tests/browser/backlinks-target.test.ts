import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

const folder = '&tgScope=folder&tgPath=/magazin'
const foreign = 'rivale.example'

await test('cards of the whole domain open lists of the whole domain', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  const situation = site.origin + '/#/backlinks?site=' + ws + folder
  const asked: unknown[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/backlinks/table')) asked.push(request.postDataJSON())
  })
  const whole = () => {
    assert.ok(asked.length > 0)
    for (const body of asked) assert.ok(body && typeof body === 'object' && !('target' in body))
  }
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  const side = page.locator('.ln-side')

  // A next step counts the losses of the whole domain.
  await page.goto(situation)
  const step = page.getByRole('button', { name: /Verlorene Domains zurückholen/ })
  await step.waitFor()
  asked.length = 0
  await step.click()
  await page.waitForURL(/\/backlinks\/opportunities\/lost/)
  await rows.first().waitFor()
  assert.doesNotMatch(page.url(), /[?&](?:tgScope|tgPath|scope|under)=/)
  whole()

  // So does a new domain of the overview, with the links behind it.
  await page.goto(situation)
  const fresh = page.getByRole('region', { name: 'Neu und verloren' }).getByRole('listitem').first()
  await fresh.waitFor()
  asked.length = 0
  await fresh.getByRole('button').click()
  await side.waitFor()
  await side.locator('.ln-cards li, .ln-void').first().waitFor()
  whole()

  // The filtered table keeps the folder beside the row.
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains&tgScope=host')
  await rows.first().waitFor()
  asked.length = 0
  await rows.first().click()
  await side.locator('.ln-cards li, .ln-void').first().waitFor()
  const links = asked.filter((body) => body && typeof body === 'object' && 'referrer' in body)
  assert.ok(links.length > 0)
  for (const body of links) assert.partialDeepStrictEqual(body, { target: { scope: 'host' } })
  p.clean()
})

await test('choosing a folder leads to its links without an address of its own', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, foreign, [])
  const start = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + foreign
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  await page.goto(start)
  await page.getByRole('button', { name: 'Andere Domain ansehen', exact: true }).click()
  await dialog
    .getByRole('textbox')
    .first()
    .fill(foreign + '/magazin')
  await dialog.getByRole('button', { name: 'Ansehen', exact: true }).click()
  await rows.first().waitFor()
  assert.match(page.url(), /magazin/)

  // Every list of the folder and the overview of the domain are one click away.
  const views = page.getByRole('navigation', { name: 'Backlinks' })
  await views.getByText('Überblick', { exact: true }).click()
  await page.locator('.bl2-course').waitFor()
  await views.getByText('Links', { exact: true }).click()
  await rows.first().waitFor()
  const asked: unknown[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/backlinks/table')) asked.push(request.postDataJSON())
  })
  const lists = page.getByRole('group', { name: 'Listen' })
  await lists.getByRole('button', { name: 'Linktexte' }).click()
  await page.locator('.ln-table tbody .col-anchor').first().waitFor()
  await lists.getByRole('button', { name: 'Domains' }).click()
  await page.locator('.ln-table tbody .col-domain').first().waitFor()
  assert.ok(asked.length > 0)
  for (const body of asked)
    assert.partialDeepStrictEqual(body, { target: { scope: 'folder', path: '/magazin' } })
  p.clean()
})

await test('the export of a folder follows the saved links, not the referring domains', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws } = await backlinkWorkspace(p)
  const situation = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + foreign
  const output = page.getByRole('button', { name: 'Exportieren', exact: true })
  const ready = page.getByRole('button', { name: 'Andere Domain ansehen', exact: true })
  // Links alone are enough for a folder.
  await seedBacklinks(site.urls.migrate, ws, foreign, [], {
    only: (title) => title === 'Einzelne Links',
  })
  await page.goto(situation + folder + '&blView=links')
  await output.waitFor()

  // Referring domains without links say nothing about a folder.
  const other = 'ohne-links.example'
  await seedBacklinks(site.urls.migrate, ws, other, [], {
    only: (title) => title === 'Verweisende Domains',
  })
  await page.goto(
    site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + other + folder + '&blView=links',
  )
  await page
    .getByText('Für Ordner und Seiten braucht diese Liste gespeicherte Links der Domain.')
    .waitFor()
  // A domain nothing was fetched for has nothing to export.
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=leer.example')
  await ready.waitFor()
  await page.getByText('Wer verlinkt leer.example?').waitFor()
  assert.equal(await output.count(), 0)
  p.clean()
})
