// The export of rankings and backlinks: button in the page head, chosen rows, files
// and printed documents. The dialog itself is covered by export-dialog.test.ts.
// CF_WEB_DIST serves a separately built web bundle (the shared dist stays untouched).
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { verifyLayout } from './checks.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'
import { catchPrint, shoot, shots, tools } from './export-pages.ts'
import { product } from './product.ts'
import { open } from './ranking-fixture.ts'

async function heads(page: Page, name: string) {
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: shots + name + '-' + width + '.png' })
    await verifyLayout(page, name + ' ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}

await test('rankings export every tracked keyword, the filtered table or the ticked rows', async () => {
  const { p: opened, ranks, base, table } = await open()
  await using p = opened
  const { page, context } = p
  await mkdir(shots, { recursive: true })
  await context.addInitScript(catchPrint)
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  await context.route('**/api/v1/workspaces/*/domain-profile/export', (route) =>
    route.fulfill({ headers: { 'X-Crawl-Release': release }, json: { allowed: true } }),
  )
  const e = tools(page)
  await page.setViewportSize({ width: 1440, height: 940 })

  // The overview has no table, so it offers no choice of rows.
  await page.goto(base)
  await e.start()
  assert.equal(await e.button(/^Alle Treffer/).count(), 0)
  await shoot(page, 'rankings-dialog', [1440, 375])
  const all = await e.csv()
  assert.match(all.name, /-rankings-\d{4}-\d\d-\d\d\.csv$/)
  assert.equal(all.lines.length, ranks.fake.total + 1)
  const ids = e.checks.flatMap((check) => (check.kind === 'keywords' ? (check.ids ?? []) : []))
  assert.equal(new Set(ids).size, ranks.fake.total)
  await heads(page, 'rankings-kopf')

  const customer = await e.print('Kunden-PDF', 'rankings-kunde')
  assert.match(customer.title, /-rankings-kunde-/)
  assert.ok(!customer.text.includes('Ausschnitt'))
  assert.equal((await e.print('Zusammenfassung', 'rankings-zusammenfassung')).sheets, 1)

  // Two ticked rows: the dialog opens with them and checks only them.
  await page.goto(base + '?view=keywords')
  await table.locator('tbody tr').nth(2).waitFor()
  const boxes = table.locator('tbody input[type=checkbox]')
  await boxes.nth(0).check()
  await boxes.nth(1).check()
  const bar = page.getByRole('region', { name: 'Auswahl' })
  await bar
    .getByRole('button', { name: /exportieren/i })
    .or(bar.locator('.floating-selection-more > button'))
    .first()
    .click()
  if (!(await e.dialog.isVisible()))
    await bar.getByRole('menuitem', { name: 'Auswahl exportieren' }).click({ timeout: 3000 })
  assert.equal(await e.button(/^Auswahl/).getAttribute('aria-pressed'), 'true')
  e.checks.length = 0
  assert.equal((await e.csv()).lines.length, 3)
  assert.equal(e.checks[0]?.kind === 'keywords' && e.checks[0].ids?.length, 2)
  p.clean()
})

await test('backlinks export each list and the merged sources of the own website', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, context } = p
  await mkdir(shots, { recursive: true })
  await context.addInitScript(catchPrint)
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals)
  const other = 'blumenhaus.example'
  await seedBacklinks(site.urls.migrate, ws, other, [])
  const e = tools(page)
  await page.setViewportSize({ width: 1440, height: 940 })
  const url = site.origin + '/#/backlinks?site=' + ws

  // The overview exports the referring domains with every source of the own website.
  await page.goto(url)
  // Another address of the same page keeps the document, so the print hook needs a reload.
  await page.reload()
  await e.start()
  const merged = await e.csv()
  assert.match(merged.lines[0] ?? '', /domain.*authority.*links.*sources.*visits/)
  assert.ok(merged.lines.length > 2)
  assert.equal(e.checks[0]?.kind === 'backlinks' && e.checks[0].table, 'domains')
  await heads(page, 'backlinks-einstieg')
  await e.print('Kunden-PDF', 'backlinks-einstieg-kunde')

  // The situation of another domain has cards. Its export is the list of referring
  // domains and carries the name of that domain.
  await page.goto(url + '&blDomain=' + other)
  await page.locator('.bl2-course').waitFor()
  await e.start()
  assert.equal(await e.button(/^Alle Treffer/).count(), 0)
  await e.button('Abbrechen').click()
  await heads(page, 'backlinks-situation')
  const situation = await e.print('Zusammenfassung', 'backlinks-domains-zusammenfassung')
  assert.equal(situation.sheets, 1)
  assert.match(situation.title, /^blumenhaus\.example-backlinks-domains-zusammenfassung-/)
  assert.ok(situation.text.includes(other) && !situation.text.includes(own.domain))

  for (const list of ['domains', 'links', 'anchors', 'pages'] as const) {
    await page.goto(url + '&blTable=' + list)
    await page.locator('.ln-panel tbody tr').nth(1).waitFor()
    await e.start()
    const count = Number((await e.button(/^Alle Treffer/).innerText()).replace(/\D/g, ''))
    e.checks.length = 0
    const file = await e.csv()
    assert.ok(file.name.includes('-backlinks-' + list + '-'), file.name)
    assert.equal(file.lines.length, count + 1, list)
    assert.deepEqual(
      e.checks.map((check) => check.kind === 'backlinks' && check.table),
      [list],
    )
    await e.print('Kunden-PDF', 'backlinks-' + list + '-kunde')
  }

  // A filtered list names itself an excerpt in the document.
  await page.goto(url + '&blTable=domains&filter=lost')
  await page.locator('.ln-panel tbody tr').first().waitFor()
  assert.ok((await e.print('Zusammenfassung', 'backlinks-verloren')).text.includes('Ausschnitt'))

  // A list in several deliveries leaves whole, with the links fetched for a single domain.
  const long = 'langeliste.example'
  await seedBacklinks(site.urls.migrate, ws, long, [], {
    long: true,
    only: (title) => title.startsWith('Lange Liste') || title === 'Links einer Domain',
  })
  await page.goto(url + '&blDomain=' + long + '&blTable=links')
  await page.locator('.ln-panel tbody tr').nth(1).waitFor()
  await e.start()
  const { lines } = await e.csv()
  assert.equal(lines.length, 1 + 1100 + 1)
  for (const from of ['liste-1.example/0', 'liste-11.example/99', 'nachgeholt.example/n'])
    assert.equal(lines.filter((line) => line.includes('https://' + from + '"')).length, 1, from)
  p.clean()
})
