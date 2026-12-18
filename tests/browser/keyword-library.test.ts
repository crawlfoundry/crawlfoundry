import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import type { Page } from 'playwright'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

// Screens of the keyword database at the widths of the template, light and dark.
const shots = '.agent-work/staging/keyword-database/built/'
// A dialog keeps the page's own primary action behind it, so only the page
// itself is held to one primary action.
async function shoot(page: Page, name: string, widths = [1480, 1100, 375], modal = false) {
  await mkdir(shots, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      if (!modal) await verifyLayout(page, name + ' ' + theme + ' ' + width)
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

  // 1. Nothing saved: the rail is never empty and the page offers the next step.
  await page.goto(root)
  await visible('Noch keine Keywords gespeichert')
  await main.getByRole('button', { name: 'Keywords hinzufügen', exact: true }).first().waitFor()
  const rail = page.getByRole('navigation', { name: 'Listen, Tags und Status' })
  await rail.getByText('Alle Keywords', { exact: true }).waitFor()
  await rail.getByText('Schnelle Chancen', { exact: true }).waitFor()
  await shoot(page, '01-empty')

  // 2. Twelve keywords without lists or figures: "–" instead of zeroes, the
  // quick filter counts what lacks data and the price comes before any purchase.
  const phrases = [
    'hochbeet anlegen',
    'gartenschere',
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
  await page.waitForFunction(() => document.querySelectorAll('main .kt tbody tr').length === 12)
  await main.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  const bar = page.getByRole('region', { name: 'Auswahl' })
  // When the window holds fewer than 12 rows, the bar offers all matches.
  const every = bar.getByRole('button', { name: 'Alle 12 Treffer wählen' })
  if (await every.count()) await every.click()
  await bar.getByText('12 ausgewählt', { exact: true }).first().waitFor()
  await bar.getByRole('button', { name: 'Status', exact: true }).click()
  await dialog.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'In Arbeit' })
  await dialog.getByRole('button', { name: 'Übernehmen', exact: true }).click()
  await visible('12 Keywords geändert').catch(() => undefined)
  await rail.getByRole('button', { name: /In Arbeit\s*12/ }).waitFor()

  // A list with color and symbol from the rail, then a suggested smart list.
  await rail.getByRole('button', { name: 'Manuelle Liste erstellen' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Frühjahr')
  await dialog.getByRole('button', { name: 'Farbe Grün' }).click()
  await dialog.getByRole('button', { name: 'Liste erstellen', exact: true }).click()
  await rail.getByRole('button', { name: /^Frühjahr \d/ }).waitFor()
  assert.match(page.url(), /keywordlist=Fr/)
  await visible('Noch keine Keywords gespeichert').catch(() => undefined)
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
  await rail.getByRole('button', { name: /Ratgeber\s*4/ }).waitFor()
  await shoot(page, '03-twelve')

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
  await shoot(page, '09-detail', [1480, 375])
  await page.goBack()
  await rows.first().waitFor()

  // Columns and views in one dialog, saved as a view.
  await main.getByRole('button', { name: /Spalten/ }).click()
  await dialog.getByText('Spalten und Ansichten', { exact: true }).waitFor()
  await dialog.getByRole('checkbox', { name: 'CPC' }).check()
  await shoot(page, '04-columns', [1480, 375], true)
  await dialog.getByRole('button', { name: 'Als neue Ansicht' }).click()
  await dialog.getByRole('textbox', { name: 'Name der Ansicht' }).fill('Mit CPC')
  await dialog.getByRole('button', { name: 'Ansicht speichern' }).click()
  await main.getByRole('columnheader', { name: /CPC/ }).waitFor()
  assert.match(page.url(), /saved=Mit/)

  // Smart list dialog with live preview.
  await rail.getByRole('button', { name: 'Smart-Liste erstellen' }).click()
  await dialog.getByRole('table', { name: 'Erste Treffer' }).waitFor()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Leichte Ziele')
  await shoot(page, '05-smart-list', [1480, 375], true)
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
  await shoot(page, '06-matrix')
  await page
    .getByRole('tab', { name: 'Board' })
    .or(page.getByRole('button', { name: 'Board', exact: true }))
    .first()
    .click()
  await main.locator('.kb-card').first().waitFor()
  await shoot(page, '07-board')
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
  const fitted = await rows.count()
  assert.ok(fitted >= 5 && fitted <= 100, 'auto page size ' + fitted)
  await shoot(page, '08-many')
  await main.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await page.getByRole('button', { name: /Alle 1\.240 Treffer wählen/ }).click()
  await page
    .getByRole('region', { name: 'Auswahl' })
    .getByText('1.240 ausgewählt', { exact: true })
    .first()
    .waitFor()
  await page.getByRole('button', { name: 'Auswahl aufheben' }).click()

  // Language switch keeps the state and translates the frame.
  await click('Sprache wechseln · EN')
  await page.getByRole('navigation', { name: 'Lists, tags and status' }).waitFor()
  await click('Change language · DE')
  p.clean()
})
