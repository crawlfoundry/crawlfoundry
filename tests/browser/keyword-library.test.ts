import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import type { Page } from 'playwright'
import { ListPreviewQuery, MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyColumn, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

// Screens of the keyword database at the widths of the template, light and dark.
const shots = '.agent-work/staging/keyword-database/built/'
const longPhrase = 'gartenschere für besonders dicke äste mit ausziehbaren griffen'

async function demandFits(page: Page) {
  await verifyColumn(page, '.kl-main > .kt', '.kt-col-aiRequests')
  const table = page.locator('.kl-main > .kt')
  assert.equal(await table.locator('th.kt-col-aiRequests').innerText(), 'KI-Anfragen')
  assert.equal(await table.locator('tbody .kt-col-aiRequests').first().innerText(), '–')
  const phrase = table.getByRole('button', { name: longPhrase, exact: true })
  assert.equal(await phrase.getAttribute('title'), longPhrase + ' öffnen')
  assert.ok(
    await phrase.evaluate(
      (node) =>
        node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis',
    ),
  )
}

// A dialog keeps the page's own primary action behind it, so only the page
// itself is held to one primary action.
async function shoot(page: Page, name: string, widths = [1480, 1100, 375], modal = false) {
  await mkdir(shots, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      if (!modal) await verifyLayout(page, name + ' ' + theme + ' ' + width)
      if (name === '03-twelve') await demandFits(page)
      await page.screenshot({
        path: shots + name + '-' + theme + '-' + width + '.png',
        fullPage: width === 375,
      })
    }
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await accessibility(page)
  await page.setViewportSize({ width: 1480, height: 900 })
  // The page size follows the window: wait until the fitted page has loaded.
  await page.waitForLoadState('networkidle')
}

// The automatic page size settles after a size change: wait for a stable count.
async function settle(page: Page) {
  // The shown rows stay while the next page size loads, so the count must hold
  // for a while and agree with the pager's range.
  let last = -1
  let steady = 0
  for (let round = 0; round < 60; round++) {
    await page.waitForTimeout(150)
    const count = await page.locator('main .kt tbody tr').count()
    const range =
      (await page
        .locator('main .pager')
        .first()
        .textContent()
        .catch(() => '')) ?? ''
    const shown = /1[–-](\d+)/.exec(range)?.[1]
    steady = count === last && count > 0 && (!shown || Number(shown) === count) ? steady + 1 : 0
    if (steady >= 5) return count
    last = count
  }
  return last
}
// Rail and card end at the window edge with the pager at the foot, or, when
// the window is too low, the card ends right below its pager.
async function fitsWindow(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await page.waitForLoadState('networkidle')
  const rows = await settle(page)
  const box = await page.evaluate(() => {
    const card = document.querySelector('.kl-main')?.getBoundingClientRect()
    const pager = document.querySelector('.kl-main .pager')?.getBoundingClientRect()
    const rail = document.querySelector('.kr')?.getBoundingClientRect()
    const figures = document.querySelector('.kr-foot')?.getBoundingClientRect()
    return {
      card: card?.bottom ?? 0,
      pager: pager?.bottom ?? 0,
      rail: rail?.bottom ?? 0,
      figures: figures?.bottom ?? 0,
      scroll: window.scrollY,
    }
  })
  assert.ok(box.pager > 0, 'pager shown at ' + width + 'x' + height)
  assert.ok(box.card - box.pager < 24, 'no empty band below the pager ' + JSON.stringify(box))
  assert.ok(Math.abs(box.rail - box.card) < 2, 'rail and card end together ' + JSON.stringify(box))
  assert.ok(box.figures <= box.rail + 1, 'rail figures inside the rail ' + JSON.stringify(box))
  if (rows > 5) assert.ok(height - box.card < 72, 'card reaches the window edge ' + JSON.stringify(box))
  // One line closes the table, and a sideways scrollbar lies directly on the foot.
  const foot = await page.evaluate(() => {
    const bar = document.querySelector('.kl-foot')
    const pager = bar?.querySelector('.pager')
    if (!bar || !pager) return
    return {
      gap:
        bar.getBoundingClientRect().top -
        (document.querySelector('.kt')?.getBoundingClientRect().bottom ?? 0),
      lines:
        parseFloat(getComputedStyle(bar).borderTopWidth) +
        parseFloat(getComputedStyle(pager).borderTopWidth),
    }
  })
  assert.ok(
    foot && Math.abs(foot.gap) < 1.5 && foot.lines === 1,
    'foot of the table ' + JSON.stringify(foot),
  )
  return rows
}

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
  tracked: false,
  maximumCents: 0,
} as const
const months = (base: number, step: number) =>
  Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, '0')}-01`,
    volume: Math.max(0, Math.round(base + step * i + (i % 3) * base * 0.05)),
  }))
const figures = (i: number) => ({
  kind: 'metrics',
  source: 'manual',
  costCents: 0,
  observedAt: Date.now() - 5000,
  value: {
    volume:
      [18100, 12100, 8100, 5400, 4400, 3600, 2900, 1900, 1300, 880, 590, 320][i % 12]! + (i % 7) * 10,
    difficulty: ((i * 37) % 90) + 4,
    intent: (['informational', 'commercial', 'transactional', 'navigational'] as const)[i % 4],
    competition: (i * 13) % 100,
    cpc: { minor: 40 + ((i * 29) % 300), currency: 'EUR' },
    trend: months(400 + ((i * 97) % 900), i % 2 ? 12 : -8),
  },
})

await test('keyword database: empty, without lists and figures, 12 keywords and 1,240 keywords', async () => {
  await using p = await product()
  const { page, site, visible, click, dialog } = p
  const owner = await featureClient(site, 'owner')
  const root = site.origin + '/#/datenbank?site=' + site.fixture.a
  const main = page.getByRole('main')
  const rows = main.locator('.kt tbody tr')

  // 1. Nothing saved: the state stands alone, lists and counters follow with the first keyword.
  await page.goto(root)
  await visible('Noch keine Keywords gespeichert')
  await main.getByRole('button', { name: 'Keywords hinzufügen', exact: true }).first().waitFor()
  const rail = page.getByRole('navigation', { name: 'Listen, Tags und Status' })
  assert.equal(await rail.count(), 0)
  await shoot(page, '01-empty')

  // 2. Twelve keywords without lists or figures: "–" instead of zeroes, the
  // quick filter counts what lacks data and the price comes before any purchase.
  const phrases = [
    'hochbeet anlegen',
    longPhrase,
    'gartenteich',
    'gartenhaus metall',
    'gartenhaus ideen',
    'geräteschuppen',
    'tropfbewässerung',
    'thermokomposter',
    'schneckenzaun',
    'hochbeet bausatz',
    'hochbeet balkon',
    'rasen vertikutieren',
  ]
  const plain = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        ...market,
        source: 'manual',
        list: null,
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      }),
    ),
  )
  assert.equal(plain.ids.length, 12)
  await page.reload()
  await rows.first().waitFor()
  await rail.getByRole('button', { name: /Alle Keywords\s*12/ }).waitFor()
  assert.ok((await rows.count()) <= 12)
  assert.match(await rows.first().innerText(), /–/)
  await main
    .getByRole('radio', { name: /Ohne Daten/ })
    .or(main.getByRole('button', { name: /Ohne Daten/ }))
    .first()
    .waitFor()
  await shoot(page, '02-no-figures')

  // Selecting rows opens the bottom bar in one row with status, tags and lists.
  // The automatic page size settles after the size changes of the shots.
  await settle(page)
  await main.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  const bar = page.getByRole('region', { name: 'Auswahl' })
  // When the window holds fewer than 12 rows, the bar offers all matches.
  const every = bar.getByRole('button', { name: 'Alle 12 Treffer wählen' })
  if (await every.count()) await every.click()
  await bar
    .getByText(/^(Alle )?12 ausgewählt$/)
    .first()
    .waitFor()
  await bar.getByRole('button', { name: 'Status', exact: true }).click()
  await dialog.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'In Arbeit' })
  await dialog.getByRole('button', { name: 'Übernehmen', exact: true }).click()
  await rail.getByRole('button', { name: /In Arbeit\s*12/ }).waitFor()

  // A list with color and symbol from the rail, then a suggested smart list.
  await rail.getByRole('button', { name: 'Manuelle Liste erstellen' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Frühjahr')
  await dialog.getByRole('button', { name: 'Farbe Grün' }).click()
  await dialog.getByRole('button', { name: 'Liste erstellen', exact: true }).click()
  await rail.getByRole('button', { name: /^Frühjahr \d/ }).waitFor()
  assert.match(page.url(), /keywordlist=Fr/)
  await rail.getByRole('button', { name: /Alle Keywords/ }).click()

  // 3. Figures for eight of twelve: sparkline, delta chip, difficulty bar, matrix.
  for (const [index, id] of plain.ids.slice(0, 8).entries())
    await ok(await owner.call('keywords/readings', { id, reading: figures(index) }))
  await owner.call('keywords/tags', { name: 'Ratgeber', color: 'blue' })
  await ok(
    await owner.call('keywords/bulk', {
      selection: { kind: 'ids', ids: plain.ids.slice(0, 4) },
      change: { type: 'tag', tag: 'Ratgeber' },
    }),
  )
  await page.reload()
  await rows.first().waitFor()
  await main.locator('.kt-spark').first().waitFor()
  await main.locator('.kt-kd').first().waitFor()
  await main
    .locator('.kt-sum')
    .getByRole('img', { name: 'Nachfrage im Jahresverlauf · 8 Keywords verglichen' })
    .waitFor()
  await rail.getByRole('button', { name: /Ratgeber\s*4/ }).waitFor()
  await shoot(page, '03-twelve', [1480, 1100, 375, 390, 1280, 1440, 1920])

  // Detail: the Google view shows each hit's move and the domain's figures.
  for (const [age, order] of [
    [86400000, [2, 1, 3]],
    [1000, [1, 2, 3]],
  ] as const)
    await ok(
      await owner.call('keywords/readings', {
        id: plain.ids[0],
        reading: {
          source: 'manual',
          costCents: 0,
          kind: 'serp',
          observedAt: Date.now() - age,
          value: {
            depth: 3,
            results: order.map((slot, i) => ({
              absolute: i + 1,
              organic: i + 1,
              url: [
                'https://garten.example/hochbeet/',
                'https://nachbar.example/beet',
                'https://dritte.example/',
              ][slot - 1],
              title: null,
            })),
          },
        },
      }),
    )
  await main.getByRole('button', { name: 'hochbeet anlegen', exact: true }).click()
  await main.getByRole('columnheader', { name: 'Bewegung' }).waitFor()
  await main.getByText('▲1', { exact: true }).first().waitFor()
  assert.equal(await page.getByRole('combobox', { name: 'Zeitraum' }).count(), 0)
  await shoot(page, '09-detail', [1480, 1100, 375])
  // Every chart tells its value on hover: bars of the year and the card courses.
  const month = main.getByRole('listitem', { name: /^\S+ 20\d\d · [\d.]+ Suchen$/ }).nth(2)
  await month.hover()
  await month.locator('.tone-bar-tip').waitFor()
  await main.locator('.kp-card-chart').first().waitFor()
  const course = main.locator('.kp-card-chart input[type=range]').first()
  const box = await course.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2)
  await main.locator('.kp-card-chart .monitor-tooltip').first().waitFor()
  await page.screenshot({
    path: shots + '09-detail-hover.png',
    clip: { x: 260, y: 140, width: 1200, height: 440 },
  })
  await page.mouse.move(0, 0)
  await page
    .getByRole('radio', { name: 'Google-Ansicht' })
    .or(page.getByRole('button', { name: 'Google-Ansicht', exact: true }))
    .first()
    .click()
  await main.locator('.kp-google').getByText('▲1', { exact: true }).first().waitFor()
  await shoot(page, '10-google', [1480, 375])
  await page.setViewportSize({ width: 1568, height: 562 })
  await page.screenshot({ path: shots + '10-google-light-1568x562.png' })
  await page.setViewportSize({ width: 1480, height: 900 })
  await page.goBack()
  await rows.first().waitFor()

  // Columns and views in one dialog, saved as a view.
  await main.getByRole('button', { name: /Spalten/ }).click()
  await dialog.getByText('Spalten und Ansichten', { exact: true }).waitFor()
  await dialog.getByRole('checkbox', { name: 'CPC' }).check()
  await dialog.getByRole('button', { name: 'Reihenfolge', exact: true }).click()
  await dialog.getByRole('button', { name: /^KI-Anfragen verschieben/ }).press('ArrowUp')
  await shoot(page, '04-columns', [1480, 375], true)
  await dialog.getByRole('button', { name: 'Als neue Ansicht' }).click()
  await dialog.getByRole('textbox', { name: 'Name der Ansicht' }).fill('Mit CPC')
  await dialog.getByRole('button', { name: 'Ansicht speichern' }).click()
  await main.getByRole('columnheader', { name: /CPC/ }).waitFor()
  assert.match(page.url(), /saved=Mit/)
  const views = main.getByRole('combobox', { name: 'Ansicht', exact: true })
  await views.selectOption({ label: 'Standard' })
  await main.locator('.kt th.kt-col-volume + th.kt-col-aiRequests').waitFor()
  await views.selectOption({ label: 'Mit CPC' })
  await main.locator('.kt th.kt-col-aiRequests + th.kt-col-volume').waitFor()
  await main.getByRole('columnheader', { name: /CPC/ }).waitFor()

  // The status opens the list of the product and changes the stage in place.
  const stage = rows.nth(1).getByRole('combobox')
  assert.equal(await stage.evaluate((node) => getComputedStyle(node).appearance), 'base-select')
  await stage.selectOption({ label: 'Backlog' })
  await rail.getByRole('button', { name: /Backlog\s*1/ }).waitFor()
  await stage.selectOption({ label: 'In Arbeit' })
  await rail.getByRole('button', { name: /In Arbeit\s*12/ }).waitFor()

  // Every figure filters in its own pane, and the button counts the matches before they apply.
  const filter = main.locator('.table-filter-end').getByRole('button', { name: /Filter/ })
  const condition = (name: string) => dialog.getByRole('tab', { name: new RegExp('^' + name) })
  await filter.click()
  assert.equal(await condition('Position').getAttribute('aria-selected'), 'true')
  await dialog.getByRole('button', { name: 'Top 3' }).click()
  await dialog.getByRole('button', { name: '1 Keyword anzeigen' }).waitFor()
  await condition('Volumen').click()
  const volumeFrom = dialog.getByRole('spinbutton', { name: 'von' })
  await volumeFrom.fill('9'.repeat(23))
  assert.ok(await volumeFrom.evaluate((el) => (el as HTMLInputElement).validity.rangeOverflow))
  await volumeFrom.fill('10')
  assert.ok(await volumeFrom.evaluate((el) => (el as HTMLInputElement).validity.valid))
  await volumeFrom.fill('')
  // The bars follow the other conditions: only the ranked keyword is left.
  await dialog.locator('.filter-bars span[title="15.000–19.999: 1 Keyword"]').waitFor()
  await shoot(page, '05-filter', [1480, 375], true)
  await dialog.getByRole('button', { name: '1 Keyword anzeigen' }).click()
  await main.locator('.table-tag').getByText('Position 1–3').waitFor()
  // The label shows at once, the filtered rows follow with the next answer.
  await rows.nth(1).waitFor({ state: 'detached' })
  assert.equal(await rows.count(), 1)
  await filter.click()
  await dialog.getByRole('button', { name: 'Filter zurücksetzen' }).click()
  await condition('CPC').click()
  await dialog.getByRole('button', { name: 'ab 1 €', exact: true }).waitFor()
  await dialog.getByRole('spinbutton', { name: 'von' }).fill('0.5')
  await dialog.getByRole('spinbutton', { name: 'bis' }).fill('1.5')
  await condition('Potenzial').click()
  // The lower handle steps along the bars: 0, 10, 20 … up to 1,000.
  const handle = dialog.getByRole('slider', { name: 'Potenzial von' })
  await handle.focus()
  for (let step = 0; step < 12; step++) await handle.press('ArrowRight')
  assert.equal(await dialog.getByRole('spinbutton', { name: 'von' }).inputValue(), '1000')
  const preset = dialog.getByRole('button', { name: 'ab 1.000', exact: true })
  assert.equal(await preset.getAttribute('aria-pressed'), 'true')
  // The preset itself removes and sets the same range.
  await preset.click()
  assert.equal(await dialog.getByRole('spinbutton', { name: 'von' }).inputValue(), '')
  await preset.click()
  assert.equal(await dialog.getByRole('spinbutton', { name: 'von' }).inputValue(), '1000')
  // CPC 0.40, 0.69, 0.98, 1.27 … and 27.6 percent of 12,110, 8,120 and 5,430 searches.
  await dialog.getByRole('button', { name: '3 Keywords anzeigen' }).click()
  await main.locator('.table-tag').getByText('CPC 0,5–1,5 €', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).searchParams.has('currency'), false)
  await main.getByRole('button', { name: 'Alle Filter entfernen' }).click()
  await main.locator('.table-tag').first().waitFor({ state: 'detached' })

  // Smart list dialog with live preview.
  await rail.getByRole('button', { name: 'Smart-Liste erstellen' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Leichte Ziele')
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  await dialog.getByRole('table', { name: 'Erste Treffer' }).waitFor()
  await shoot(page, '05-smart-list', [1480, 375], true)
  const preview = page.waitForRequest('**/list-preview')
  await dialog.getByRole('combobox', { name: 'Feld', exact: true }).first().selectOption('cpc')
  const { rules } = ListPreviewQuery.parse((await preview).postDataJSON())
  assert.deepEqual(rules.conditions[0], { field: 'cpc', operator: 'gte', value: 100 })
  const currency = dialog.getByRole('combobox', { name: 'Währung' })
  assert.equal(await currency.inputValue(), '')
  await currency.selectOption('USD')
  assert.equal(await currency.inputValue(), 'USD')
  await currency.selectOption({ label: 'Alle' })
  assert.equal(await currency.inputValue(), '')
  await click('Zurück')
  await click('Abbrechen')

  // Matrix and board.
  await page
    .getByRole('tab', { name: 'Matrix' })
    .or(page.getByRole('button', { name: 'Matrix', exact: true }))
    .first()
    .click()
  await main.locator('.km-plot svg').waitFor()
  await main
    .getByRole('button', { name: /Schnelle Chancen/ })
    .first()
    .waitFor()
  const quadrant = main.locator('.km-quad:enabled').first()
  await quadrant.click()
  await page.waitForLoadState('networkidle')
  assert.equal(await quadrant.getAttribute('aria-pressed'), 'true')
  await quadrant.click()
  assert.equal(await quadrant.getAttribute('aria-pressed'), 'false')
  await shoot(page, '06-matrix')
  await page
    .getByRole('tab', { name: 'Board' })
    .or(page.getByRole('button', { name: 'Board', exact: true }))
    .first()
    .click()
  await main.locator('.kb-card').first().waitFor()
  await shoot(page, '07-board')
  // Own columns: add one at the end, rename a standard one, delete with a target.
  await main.getByRole('button', { name: 'Spalte hinzufügen' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Briefing')
  await dialog.getByRole('button', { name: 'Farbe Violett' }).click()
  await dialog.getByRole('button', { name: 'Spalte hinzufügen', exact: true }).click()
  await main.getByRole('listitem', { name: 'Briefing' }).waitFor()
  await rail.getByRole('button', { name: /^Briefing\s*0/ }).waitFor()
  await main.getByRole('button', { name: 'Spalte „In Arbeit“ bearbeiten' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Schreiben')
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await main.getByRole('listitem', { name: 'Schreiben' }).waitFor()
  await shoot(page, '07-board-edited', [1480])
  await main.getByRole('button', { name: 'Spalte „Schreiben“ bearbeiten' }).click()
  await dialog.getByRole('button', { name: 'Spalte löschen' }).click()
  await dialog
    .getByRole('combobox', { name: 'Keywords verschieben nach' })
    .selectOption({ label: 'Briefing' })
  await dialog.getByRole('button', { name: 'Löschen und verschieben' }).click()
  await rail.getByRole('button', { name: /^Briefing\s*12/ }).waitFor()
  assert.equal(await main.getByRole('listitem', { name: 'Schreiben' }).count(), 0)
  await page
    .getByRole('tab', { name: 'Tabelle' })
    .or(page.getByRole('button', { name: 'Tabelle', exact: true }))
    .first()
    .click()

  // 4. 1,240 keywords: real pages, page size Auto fits the window, all matches selectable.
  for (let start = 0; start < 1228; start += 200) {
    const count = Math.min(200, 1228 - start)
    await ok(
      await owner.call('keywords/import', {
        ...market,
        source: 'manual',
        list: null,
        entries: Array.from({ length: count }, (_, k) => {
          const i = start + k
          return {
            phrase: 'garten keyword ' + i,
            topic: ['Pflege', 'Werkzeug', 'Beete', null][i % 4],
            ...(i % 5 ? { metrics: figures(i) } : {}),
          }
        }),
      }),
    )
  }
  await page.reload()
  await rows.first().waitFor()
  await rail.getByRole('button', { name: /Alle Keywords\s*1\.240/ }).waitFor()
  const fitted = await settle(page)
  assert.ok(fitted >= 5 && fitted <= 100, 'auto page size ' + fitted)
  await shoot(page, '08-many')
  // Low and tall windows: rows fill the card, the pager stays at its foot.
  const low = await fitsWindow(page, 1568, 562)
  await page.screenshot({ path: shots + '08-many-light-1568x562.png' })
  const tall = await fitsWindow(page, 1480, 1300)
  assert.ok(tall > low, 'a taller window shows more rows ' + low + ' / ' + tall)
  await fitsWindow(page, 1480, 900)
  // Board and matrix with many keywords in a low and a normal window.
  for (const view of ['Matrix', 'Board'] as const) {
    await page
      .getByRole('tab', { name: view })
      .or(page.getByRole('button', { name: view, exact: true }))
      .first()
      .click()
    await main
      .locator(view === 'Matrix' ? '.km-plot svg' : '.kb-card')
      .first()
      .waitFor()
    if (view === 'Matrix') {
      await main.locator('.km-table .pager').waitFor()
      assert.equal(await main.locator('.km-table .pager select').count(), 0)
    }
    // Every board column has loaded, the backlog with its 1,228 keywords too.
    if (view === 'Board') await main.locator('.kb-column').first().locator('.kb-card').first().waitFor()
    for (const [width, height] of [
      [1568, 562],
      [1480, 900],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.waitForLoadState('networkidle')
      await verifyLayout(page, view + ' many ' + width)
      await page.screenshot({
        path: shots + '11-' + view.toLowerCase() + '-many-' + width + 'x' + height + '.png',
      })
    }
  }
  await page
    .getByRole('tab', { name: 'Tabelle' })
    .or(page.getByRole('button', { name: 'Tabelle', exact: true }))
    .first()
    .click()
  await rows.first().waitFor()
  await main.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await page.getByRole('button', { name: /Alle 1\.240 Treffer wählen/ }).click()
  const selection = page.getByRole('region', { name: 'Auswahl' })
  await selection.getByText('Alle 1.240 ausgewählt', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: 'Auswahl aufheben' }).click()
  // The check box of the sum row chooses every match across pages, unticking a
  // row keeps it out as an exception.
  const everything = main.getByRole('checkbox', { name: 'Alle 1.240 Treffer auswählen' })
  await everything.check()
  await selection.getByText('Alle 1.240 ausgewählt', { exact: true }).first().waitFor()
  await rows.first().getByRole('checkbox').uncheck()
  await selection.getByText('1.239 von 1.240 ausgewählt', { exact: true }).first().waitFor()
  assert.equal(await everything.isChecked(), false)
  await shoot(page, '13-select-all', [1480])
  await page.getByRole('button', { name: 'Auswahl aufheben' }).click()

  // Language switch keeps the state and translates the frame.
  await switchLanguage(page, 'EN')
  await page.getByRole('navigation', { name: 'Lists, tags and status' }).waitFor()
  await switchLanguage(page, 'DE')
  p.clean()
})
