// The export of the keyword window: it takes the place of the window, asks the
// server about the saved documents and leaves the window as it was.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { accessibility, verifyLayout } from './checks.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { catchPrint, shoot, shots, tools } from './export-pages.ts'
import { product } from './product.ts'

const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']

await test('the keyword window exports its list, its matches and its ticked keywords', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, context } = p
  await mkdir(shots, { recursive: true })
  await context.addInitScript(catchPrint)
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  await seedProfiles(site.urls.migrate, ws, [
    {
      domain: own.domain,
      scale: 1,
      seed: 7,
      ages: { ranked: 1, totals: 1, history: 1, pages: 1, rivals: 1, gap: 1, linkTotals: 1 },
      rivals,
      brand: 'gartenglück',
      opened: ['domainOverview'],
    },
  ])
  const e = tools(page)
  const window = page.locator('dialog[open]').filter({ has: page.locator('.kw-window') })
  const heading = window.getByRole('heading').first()
  const card = (title: string) =>
    page.locator('.dv-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const documents = () =>
    e.checks.flatMap((check) => (check.kind === 'domainKeywords' ? check.documents : []))
  const open = async (query = '') => {
    // Only a fresh page carries the replaced print window.
    await page.goto('about:blank')
    await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de&zeit=480' + query)
    await page.locator('.dv-body .dv-card').first().waitFor()
    await page.waitForLoadState('networkidle')
  }
  const size = async () => Number(((await heading.textContent()) ?? '').replace(/^.* · /, ''))

  await page.setViewportSize({ width: 1440, height: 940 })
  await open()
  await card('Rankingverteilung').getByRole('button', { name: 'Position 4–10' }).click()
  await window.locator('tbody tr').first().waitFor()
  const count = await size()
  assert.ok(count > 3)
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: shots + 'fenster-' + width + '.png' })
    await verifyLayout(page, 'keyword window ' + width)
  }
  await accessibility(page)
  await page.setViewportSize({ width: 1440, height: 940 })

  // One dialog at a time. The real server allows the purchase of this website.
  await e.start()
  assert.equal(await page.locator('dialog[open]').count(), 1)
  assert.equal(await e.button(/^Diese Seite/).count(), 0)
  await shoot(page, 'fenster-dialog', [1440, 375])
  const back = async () => {
    await window.locator('tbody tr').first().waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 1)
  }
  await e.button('Abbrechen').click()
  await back()

  const csv = async () => {
    e.checks.length = 0
    const file = await e.csv(back)
    return { ...file, documents: documents() }
  }
  await e.start()
  const all = await csv()
  assert.match(
    all.name,
    new RegExp('^' + own.domain.replaceAll('.', '\\.') + '-rankings-[\\d-]+\\.csv$'),
  )
  assert.equal(all.lines.length, count + 1)
  assert.equal(all.documents.length, 1)

  // A search narrows the export, and stays in the window afterwards.
  const search = window.getByRole('searchbox', { name: 'In der Liste suchen' })
  const phrase = (await window.locator('tbody .dv-kw bdi').first().textContent()) ?? ''
  await search.fill(phrase)
  const found = await window.locator('tbody tr').count()
  assert.ok(found >= 1 && found < count)
  await e.start()
  assert.equal((await csv()).lines.length, found + 1)
  assert.equal(await search.inputValue(), phrase)
  await search.fill('')

  // Ticked keywords open the same dialog from the bar and stay ticked.
  for (const row of [0, 1]) await window.locator('tbody tr').nth(row).getByRole('checkbox').check()
  const bar = window.locator('.floating-selection')
  const direct = bar.getByRole('button', { name: 'Exportieren', exact: true })
  if (await direct.count()) await direct.click()
  else {
    await bar.locator('.floating-selection-more > button').click()
    await bar.getByRole('menuitem', { name: 'Exportieren', exact: true }).click()
  }
  await page.locator('dialog[open] .choice-card').first().waitFor()
  assert.equal(await e.button(/^Auswahl/).getAttribute('aria-pressed'), 'true')
  assert.equal((await csv()).lines.length, 3)
  await window.getByText('2 ausgewählt', { exact: true }).first().waitFor()

  // Paper names the part, a selection is marked as an excerpt.
  await window.getByRole('button', { name: 'Auswahl aufheben' }).click()
  const paper = await e.print('Kunden-PDF', 'fenster-kunde', back)
  assert.match(paper.text, /Position 4–10, Deutschland/)
  assert.ok(!paper.text.includes('Ausschnitt'))
  assert.equal((await e.print('Zusammenfassung', 'fenster-zusammenfassung', back)).sheets, 1)
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })

  // Missing keywords come from one document per competitor.
  await open('&doTab=market')
  await card('Keyword-Lücke')
    .getByRole('button', { name: /^Alle / })
    .click()
  await back()
  await e.start()
  const gap = await csv()
  assert.match(gap.name, /-keyword-gap-/)
  assert.ok(gap.documents.length > 1 && gap.documents.length <= rivals.length)
  assert.equal(new Set(gap.documents).size, gap.documents.length)
  await e.print('Kunden-PDF', 'fenster-luecke-kunde', back)

  // A refusal of the server keeps the dialog and writes nothing.
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  await context.route('**/api/v1/workspaces/*/domain-profile/export', (route) =>
    route.fulfill({ headers: { 'X-Crawl-Release': release }, json: { allowed: false } }),
  )
  let downloads = 0
  page.on('download', () => downloads++)
  await e.start()
  await page.locator('dialog[open] .choice-card').filter({ hasText: 'Daten' }).click()
  await e.button('Excel laden').click()
  await page.locator('dialog[open]').getByRole('alert').waitFor()
  assert.equal(downloads, 0)
  p.clean()
})
