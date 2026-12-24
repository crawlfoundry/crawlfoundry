import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

const folder = '&tgScope=folder&tgPath=/magazin'
// The own domain opens the entry, any other domain its overview.
const foreign = 'rivale.example'

await test('cards of the whole domain open lists of the whole domain', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  const situation = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + own.domain + folder
  const asked: unknown[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/backlinks/table')) asked.push(request.postDataJSON())
  })
  const whole = () => {
    assert.ok(asked.length > 0)
    for (const body of asked) assert.ok(body && typeof body === 'object' && !('target' in body))
  }

  // A next step counts the losses of the whole domain.
  await page.goto(situation)
  const step = page.getByRole('button', { name: /Verlorene Domains zurückholen/ })
  await step.waitFor()
  asked.length = 0
  await step.click()
  await page.waitForURL(/filter=lost/)
  await page.locator('.bl2-table tbody tr').first().waitFor()
  assert.doesNotMatch(page.url(), /[?&](?:tgScope|tgPath|scope|under)=/)
  whole()

  // So does the map with the domain behind a point.
  await page.goto(situation)
  await visible('Linkkarte · Ganze Domain')
  asked.length = 0
  const point = page.locator('.bl2-map svg circle').first()
  await point.hover({ force: true })
  await point.click({ force: true })
  await dialog.getByText('Verweisende Domain').waitFor()
  await dialog.locator('.bl2-facts').first().waitFor()
  whole()
  await page.keyboard.press('Escape')

  // The filtered table keeps the folder in the same dialog.
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains&tgScope=host')
  await page.locator('.bl2-table tbody tr').first().waitFor()
  asked.length = 0
  await page.locator('.bl2-cell-link').first().click()
  await dialog.getByText('Verweisende Domain').waitFor()
  assert.ok(asked.length > 0)
  for (const body of asked) assert.partialDeepStrictEqual(body, { target: { scope: 'host' } })
  p.clean()
})

await test('choosing a folder leads to its links without an address of its own', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, foreign, [])
  const start = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + foreign
  const rows = page.locator('.bl2-table tbody tr')
  await page.goto(start)
  await page.getByRole('button', { name: 'Fremde Domain prüfen', exact: true }).click()
  await dialog
    .getByRole('textbox')
    .first()
    .fill(foreign + '/magazin')
  await dialog.getByRole('button', { name: 'Prüfen', exact: true }).click()
  await rows.first().waitFor()
  assert.match(page.url(), /magazin/)

  // Every list of the folder and the overview of the domain are one click away.
  const views = page.getByRole('navigation', { name: /^Ansichten für .*\/magazin$/ })
  const view = async (name: string) => {
    const tab = views.getByRole('button', { name, exact: true })
    if (await tab.count()) return tab.click()
    // A narrow head folds the tab into its menu.
    await views.locator('.tabs-more').click()
    await views.getByRole('menuitem', { name, exact: true }).click()
  }
  await view('Überblick')
  await page.locator('.bl2-map').waitFor()
  const asked: unknown[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/backlinks/table')) asked.push(request.postDataJSON())
  })
  await view('Verweisende Domains')
  await rows.first().waitFor()
  assert.ok(asked.length > 0)
  for (const body of asked)
    assert.partialDeepStrictEqual(body, {
      table: 'domains',
      target: { scope: 'folder', path: '/magazin' },
    })
  p.clean()
})

await test('the export of a folder follows the saved links, not the referring domains', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws } = await backlinkWorkspace(p)
  const situation = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + foreign
  const output = page.getByRole('button', { name: 'Exportieren', exact: true })
  // Links alone are enough for a folder. The whole domain has no list of its own to export.
  await seedBacklinks(site.urls.migrate, ws, foreign, [], {
    only: (title) => title === 'Einzelne Links',
  })
  await page.goto(situation)
  // This button stands in the loaded overview only.
  await page.getByRole('button', { name: 'Fremde Domain prüfen', exact: true }).waitFor()
  assert.equal(await output.count(), 0)
  await page.goto(situation + folder)
  await output.waitFor()

  // Referring domains without links say nothing about a folder.
  const other = 'ohne-links.example'
  await seedBacklinks(site.urls.migrate, ws, other, [], {
    only: (title) => title === 'Verweisende Domains',
  })
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + other + folder)
  await output.click()
  await dialog
    .getByText('Für Ordner und Seiten braucht diese Liste gespeicherte Links der Domain.')
    .waitFor()
  p.clean()
})
