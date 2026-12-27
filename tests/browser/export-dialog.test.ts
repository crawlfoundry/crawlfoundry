// The shared export dialog on the keyword database: one server check before each
// output, files, clipboard and the printed customer documents.
// CF_WEB_DIST serves a separately built web bundle (the shared dist stays untouched).
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { Filter, KeywordRow, Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { pictures } from './browser.ts'
import { inspect, shoot, shots } from './export-pages.ts'
import { product } from './product.ts'

const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'mobile',
  location: null,
} as const
const topics = ['Gartenhaus', 'Hochbeet', 'Rasenpflege', 'Terrassenüberdachung', 'Carport', null]
const words = [
  'kaufen',
  'selber bauen',
  'kosten pro quadratmeter',
  'holz',
  'anleitung für anfänger',
  'ideen',
]
const observedAt = Date.UTC(2026, 11, 12, 9)

function rows(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const topic = topics[i % topics.length] ?? null
    const organic = i % 5 === 0 ? null : ((i * 7) % 60) + 1
    return KeywordRow.parse({
      ...market,
      id: '30000000-0000-4000-8000-' + String(i).padStart(12, '0'),
      phrase: [(topic ?? 'garten').toLowerCase(), words[i % words.length], i].join(' '),
      topic,
      source: 'csv',
      lists: [],
      tracked: false,
      createdAt: observedAt,
      updatedAt: observedAt,
      version: 1,
      metrics:
        i % 9 === 8
          ? null
          : {
              kind: 'metrics',
              source: 'provider',
              observedAt,
              costCents: null,
              value: {
                volume: 12000 - i * 17 > 0 ? 12000 - i * 17 : 10,
                difficulty: (i * 13) % 100,
                competition: null,
                cpc: null,
                intent: (['informational', 'commercial', 'transactional'] as const)[i % 3] ?? null,
                trend: [],
              },
            },
      position:
        i % 4 === 3
          ? null
          : {
              source: 'provider',
              observedAt,
              depth: 100,
              absolute: organic,
              organic,
              url:
                organic === null ? null : 'https://garten.example/' + words[i % 4]?.split(' ')[0] + '/',
            },
      previous: null,
    })
  })
}

// Bought figures alone: no website stands in these results.
const bought = (count: number) =>
  rows(count).map((row, i) => ({
    ...row,
    position: null,
    metrics: row.metrics && {
      ...row.metrics,
      value: {
        ...row.metrics.value,
        trend: Array.from({ length: 13 }, (_, month) => ({
          month: new Date(Date.UTC(2025, 10 + month, 1)).toISOString().slice(0, 10),
          volume: Math.round(900 + 600 * Math.sin((month + i) / 2)),
        })),
      },
    },
  }))

await test('the export dialog checks rights once per output and prints customer documents', async () => {
  await using p = await product()
  const { page, context, site, dialog } = p
  await mkdir(shots, { recursive: true })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.origin })
  await context.addInitScript(() => {
    window.print = () => {
      document.documentElement.dataset.printed = document.title
    }
  })
  const owner = await featureClient(site, 'owner')
  await ok(
    await owner.call('keywords/import', {
      ...market,
      source: 'manual',
      list: null,
      tracked: false,
      maximumCents: 0,
      entries: ['=1+1 rosen', 'gartenhaus', 'hochbeet'].map((phrase) => ({ phrase, topic: null })),
    }),
  ).then((value) => MutationResult.parse(value))

  const checks: MarketExport[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/domain-profile/export'))
      checks.push(MarketExport.parse(request.postDataJSON()))
  })
  const main = page.getByRole('main')
  const button = (name: string | RegExp) => dialog.getByRole('button', { name, exact: true })
  // The whole card is the label of its radio button.
  const choice = (name: string) => dialog.locator('.choice-card').filter({ hasText: name })
  await page.goto(site.origin + '/#/datenbank?site=' + site.fixture.a)
  await main.locator('.kt tbody tr').nth(2).waitFor()

  // 1. Three real keywords against the real server.
  await main.getByRole('button', { name: 'Exportieren', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Keyword-Datenbank exportieren' }).waitFor()
  assert.ok(await button(/^Auswahl/).isDisabled())
  assert.equal(await button(/^Alle Treffer/).getAttribute('aria-pressed'), 'true')
  await choice('Daten').click()
  await button('CSV').click()
  const [csv] = await Promise.all([page.waitForEvent('download'), button('CSV laden').click()])
  assert.match(csv.suggestedFilename(), /^garten\.example-keywords-\d{4}-\d\d-\d\d\.csv$/)
  const text = await readFile(await csv.path(), 'utf8')
  assert.ok(/["']'=1\+1 rosen/.test(text) || text.includes("'=1+1 rosen"), text)
  assert.equal(checks.length, 1)
  assert.equal(checks[0]?.kind === 'keywords' && checks[0].ids?.length, 3)
  await dialog.waitFor({ state: 'hidden' })

  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)

  // 2. A longer database with market values and positions.
  let all = rows(620)
  let allowed = true
  let hold: Promise<void> | undefined
  await context.route('**/api/v1/workspaces/*/keywords/search', async (route) => {
    const response = await route.fetch().catch(() => undefined)
    if (!response) return
    const { page: number, size = 20 } = Filter.parse(route.request().postDataJSON())
    if (size === 100) await hold
    const real = Library.parse(await response.json())
    await route.fulfill({
      response,
      json: {
        ...real,
        total: all.length,
        page: number,
        items: all.slice((number - 1) * size, number * size),
      },
    })
  })
  await context.route('**/api/v1/workspaces/*/domain-profile/export', (route) =>
    route.fulfill({ headers: { 'X-Crawl-Release': release }, json: { allowed } }),
  )
  await page.goto(page.url())
  await main.getByRole('checkbox', { name: 'Seite auswählen' }).waitFor()
  await page.waitForLoadState('networkidle')
  const boxes = main.locator('.kt tbody input[type=checkbox]')
  await boxes.nth(0).check()
  await boxes.nth(1).check()

  // The bar of ticked rows opens the same dialog with the selection.
  const bar = page.getByRole('region', { name: 'Auswahl' })
  await bar.getByText('2 ausgewählt').first().waitFor()
  await bar.locator('.floating-selection-more > button').click()
  await bar.getByRole('menuitem', { name: 'Auswahl exportieren' }).click()
  assert.match((await button(/^Auswahl/).innerText()).replace(/\s+/g, ' '), /^Auswahl 2$/)
  assert.equal(await button(/^Auswahl/).getAttribute('aria-pressed'), 'true')
  await choice('Daten').click()
  await button('Kopieren').first().click()
  await dialog.locator('.ex-foot-row').getByRole('button', { name: 'Kopieren' }).click()
  await dialog.getByText('2 Zeilen kopiert').waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied.split('\n').length, 3)
  assert.ok(copied.includes('gartenhaus kaufen 0'))
  await shoot(page, 'dialog-kopiert', [1440])
  await dialog.locator('.ex-foot-row').getByRole('button', { name: 'Schließen' }).click()

  await main.getByRole('button', { name: 'Exportieren', exact: true }).click()
  await shoot(page, 'dialog-pdf', [1440, 768, 375])
  await choice('Daten').click()
  await shoot(page, 'dialog-daten', [1440, 375])

  // A refused right stops every output: no file, no clipboard, no print window.
  allowed = false
  let downloads = 0
  page.on('download', () => downloads++)
  await page.evaluate(() => navigator.clipboard.writeText('unverändert'))
  for (const [format, action] of [
    ['Excel', 'Excel laden'],
    ['CSV', 'CSV laden'],
    ['Kopieren', 'Kopieren'],
  ] as const) {
    await dialog.locator('.ex-group').getByRole('button', { name: format, exact: true }).click()
    await dialog.locator('.ex-foot-row').getByRole('button', { name: action, exact: true }).click()
    await dialog.getByRole('alert').waitFor()
  }
  for (const card of ['Kunden-PDF', 'Zusammenfassung']) {
    await choice(card).click()
    assert.equal(await dialog.getByRole('alert').count(), 0)
    await button('PDF erstellen').click()
    await dialog.getByRole('alert').waitFor()
  }
  assert.equal(downloads, 0)
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'unverändert')
  assert.equal(await page.locator('html[data-printed], body > .ex-doc').count(), 0)
  allowed = true

  // Cancelling while the rows load keeps the dialog and writes nothing.
  const gate = Promise.withResolvers<undefined>()
  hold = gate.promise
  await choice('Daten').click()
  await button('Excel').click()
  const before = checks.length
  await button('Excel laden').click()
  await dialog.getByRole('button', { name: 'Wird erstellt' }).waitFor()
  await button('Abbrechen').click()
  hold = undefined
  gate.resolve(undefined)
  await button('Excel laden').waitFor()
  assert.equal(checks.length, before)

  // Excel with all 620 rows, checked once.
  const [file] = await Promise.all([page.waitForEvent('download'), button('Excel laden').click()])
  assert.match(file.suggestedFilename(), /-keywords-[\d-]+\.xlsx$/)
  await file.saveAs(shots + 'keywords.xlsx')
  const last = checks.at(-1)
  assert.equal(checks.length, before + 1)
  assert.equal(last?.kind === 'keywords' && last.ids?.length, 620)
  await dialog.waitFor({ state: 'hidden' })

  // 3. Print: the title names the file, paper shows the document alone.
  for (const [card, suffix, limit] of [
    ['Kunden-PDF', 'kunde', 'Erste 100'],
    ['Kunden-PDF', 'kunde', 'Alle'],
    ['Zusammenfassung', 'zusammenfassung', null],
  ] as const) {
    const title = await page.title()
    await main.getByRole('button', { name: 'Exportieren', exact: true }).click()
    await choice(card).click()
    if (limit)
      await dialog.locator('.ex-group').getByRole('button', { name: limit, exact: true }).click()
    await button('PDF erstellen').click()
    await page.locator('html[data-printed]').waitFor()
    assert.equal(await page.locator('body > .ex-doc.ex-style-2').count(), 1)
    assert.match(await page.title(), new RegExp('^garten\\.example-keywords-' + suffix + '-[\\d-]+$'))
    await page.emulateMedia({ media: 'print' })
    const sheets = await inspect(page)
    const label = suffix + (limit === 'Alle' ? '-alle' : '')
    assert.deepEqual(
      sheets.filter((s) => s.height !== 1122 || s.over || s.cut.length || s.broken.length),
      [],
      label,
    )
    const listed = await page.locator('body > .ex-doc .ex2-group tbody tr').count()
    assert.equal(listed, limit === 'Erste 100' ? 100 : limit ? 620 : 0)
    if (suffix === 'zusammenfassung') assert.equal(sheets.length, 1)
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
    await writeFile(shots + 'keywords-' + label + '.pdf', pdf)
    // As many paper pages as sheets: no blank page and no app behind it.
    assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, sheets.length, label)
    await page.emulateMedia({ media: null })
    await page.evaluate(() => {
      delete document.documentElement.dataset.printed
      window.dispatchEvent(new Event('afterprint'))
    })
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await page.title(), title)
    assert.equal(await page.locator('body > .ex-doc').count(), 0)
  }

  // 4. Without a choice the document is a presentation. A saved style prints from then on.
  // Without a single position the columns of the market take the place of position and page.
  all = bought(60)
  const library = page.url()
  for (const [name, look] of [
    ['Präsentation', 2],
    ['Bericht', 3],
    ['Arbeitsliste', 1],
  ] as const) {
    if (look !== 2) {
      await page.goto(site.origin + '/o/studio-nord/settings/exports')
      await page.getByRole('radio', { name: new RegExp('^' + name) }).check({ force: true })
      await page.getByRole('button', { name: 'Speichern', exact: true }).click()
      await page.getByText('Änderungen gespeichert.').waitFor()
    }
    await page.goto('about:blank')
    await page.goto(library)
    await main.getByRole('button', { name: 'Exportieren', exact: true }).click()
    await choice('Kunden-PDF').click()
    await button('PDF erstellen').click()
    await page.locator('html[data-printed]').waitFor()
    assert.equal(await page.locator('body > .ex-doc.ex-style-' + look).count(), 1, name)
    await page.emulateMedia({ media: 'print' })
    if (pictures) await page.screenshot({ path: shots + 'markt-' + look + '.png', fullPage: true })
    // The report keeps the heads of later groups for screen readers alone, and explanations are
    // sentences. The columns of the first table stand for all others.
    const sheets = await inspect(page)
    assert.deepEqual(
      sheets.filter((s) => s.height !== 1122 || s.over),
      [],
      name,
    )
    const heads = await page.locator('body > .ex-doc .ex-table').nth(1).locator('th').allInnerTexts()
    for (const sheet of look === 3 ? [] : sheets)
      assert.deepEqual([sheet.cut, sheet.broken.filter((text) => !text?.endsWith('.'))], [[], []], name)
    assert.ok(!heads.some((head) => /Position|Seite/.test(head)), name)
    for (const head of ['Suchvolumen', 'Schwierigkeit', 'Zum Vormonat', 'Verlauf'])
      assert.ok(
        heads.some((shown) => shown.startsWith(head)),
        name + ' ' + head,
      )
    assert.ok((await page.locator('body > .ex-doc td .chart-line').count()) > 50)
    if (pictures)
      await writeFile(
        shots + 'keywords-markt-' + look + '.pdf',
        await page.pdf({ preferCSSPageSize: true, printBackground: true }),
      )
    await page.emulateMedia({ media: null })
    await page.evaluate(() => {
      delete document.documentElement.dataset.printed
      window.dispatchEvent(new Event('afterprint'))
    })
    await dialog.waitFor({ state: 'hidden' })
  }
  p.clean()
})
