import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { serveBundle } from './bundle.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('5,000 keywords from a tool export import in one go, stop, continue and never double', async () => {
  await using t = await local({ web: true, worker: false })
  const db = new Client({ connectionString: t.urls.migrate })
  await db.connect()
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    await serveBundle(context, t.origin)
    const page = await context.newPage()
    const errors: string[] = []
    page.setDefaultTimeout(20000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== t.origin) errors.push('Unexpected request')
    })
    const click = (name: string) =>
      page
        .getByRole('button', { name, exact: true })
        .or(page.getByRole('link', { name, exact: true }))
        .first()
        .click()
    const dialog = page.getByRole('dialog')
    const accept = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const column = (name: string) =>
      dialog
        .locator('label.select')
        .filter({ has: page.getByText(name, { exact: true }) })
        .locator('select')
    const shot = async (name: string) => {
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, name + ' ' + width)
        await page.screenshot({
          path: '.agent-work/staging/keywords-shots/' + name + '-' + width + '.png',
        })
      }
      await accessibility(page)
      await page.setViewportSize({ width: 1440, height: 940 })
    }
    const saved = async () => {
      const { rows } = await db.query<{ n: number }>(
        "select count(*)::int n from data.keyword where phrase like 'importbegriff %'",
      )
      return rows[0]?.n
    }
    const choose = async () => {
      await click('Keywords hinzufügen')
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'export.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          [
            'Nr;Keyword;KD;Volume;Notiz',
            ...Array.from({ length: 5000 }, (_, i) => `${i};importbegriff ${i};${i % 100};${i};x`),
            '',
            '5001;importbegriff kaputt;leicht;5;x',
            ';;;;',
            '5002;Importbegriff 7;5;5;x',
            '5003;;5;5;x',
          ].join('\r\n'),
        ),
      })
    }
    await page.goto(t.origin)
    await click('Demo öffnen')
    await click('Keyword-Datenbank')
    await choose()
    const preview = dialog.getByRole('button', { name: 'Vorschau', exact: true })
    // The metrics have no date yet.
    assert.ok(await preview.isDisabled())
    await dialog.getByLabel('Stand der Kennzahlen').fill('2026-01-31')
    assert.equal(await column('Suchvolumen').inputValue(), '3')
    await dialog.getByText('Zeile 5003 · Schwierigkeit nicht lesbar: leicht').waitFor()
    await shot('import-columns')
    // Without that column the row is fine.
    await column('Schwierigkeit').selectOption('')
    await dialog.getByText('Eine Zeile wird nicht importiert').waitFor()
    await dialog.getByText('Zeile 5006 · Keyword fehlt').waitFor()
    await column('Schwierigkeit').selectOption('2')
    await dialog.getByText('2 Zeilen werden nicht importiert').waitFor()
    await dialog.getByText('Eine doppelte Zeile, die erste zählt').waitFor()
    await accept('Vorschau')
    await dialog.getByText('5.000 Keywords').waitFor()
    await dialog.getByText('5.000 neu · 0 schon in der Datenbank').waitFor({ timeout: 60000 })
    await shot('import-preview')

    // Hold the third request, stop, then let it finish.
    let requests = 0
    let release: (() => void) | undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    let lost = false
    await page.route('**/keywords/import', async (route) => {
      requests++
      if (requests === 3) await held
      if (requests === 5 && !lost) {
        // The server saves the request, the answer never arrives.
        lost = true
        await route.fetch()
        return route.abort('connectionreset')
      }
      return route.fallback()
    })
    await accept('Auswahl speichern')
    await dialog.getByText('400 von 5.000 Keywords verarbeitet').waitFor()
    await accept('Anhalten')
    release?.()
    await dialog.getByText('600 von 5.000 Keywords verarbeitet').waitFor()
    await dialog.getByRole('button', { name: 'Fortsetzen', exact: true }).waitFor()
    assert.equal(await saved(), 600)
    await shot('import-stopped')
    await accept('Fortsetzen')
    await dialog.getByText('800 von 5.000 Keywords verarbeitet').waitFor()
    await dialog.getByRole('alert').first().waitFor()
    assert.equal(await saved(), 1000)
    let reloads = 0
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/v1/dashboard') reloads++
    })
    const started = performance.now()
    await accept('Fortsetzen')
    await dialog.waitFor({ state: 'hidden', timeout: 120000 })
    const ms = Math.round(performance.now() - started)
    console.log('4,200 keywords in ' + ms + ' ms, ' + reloads + ' reloads behind the dialog')
    // Each of the 21 requests changes the website. The page behind follows every 5 s, not every time.
    assert.ok(reloads <= 3 + Math.floor(ms / 5000), reloads + ' reloads in ' + ms + ' ms')
    assert.equal(await saved(), 5000)
    assert.equal(requests, 26)

    // The same file again finds everything and adds nothing.
    await choose()
    await dialog.getByLabel('Stand der Kennzahlen').fill('2026-01-31')
    await accept('Vorschau')
    await dialog.getByText('0 neu · 5.000 schon in der Datenbank').waitFor({ timeout: 60000 })
    await accept('Auswahl speichern')
    await dialog.waitFor({ state: 'hidden', timeout: 120000 })
    await page.getByText('Alle Begriffe sind bereits gespeichert.').waitFor()
    assert.equal(await saved(), 5000)
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int n from data.keyword_reading r join data.keyword k on k.id=r.keyword_id where k.phrase like 'importbegriff %'",
    )
    assert.equal(rows[0]?.n, 5000)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await db.end()
  }
})

await test('a keyword with other metrics for the same day stays out and is named', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    await serveBundle(context, t.origin)
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const dialog = page.getByRole('dialog')
    const accept = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const load = async (...rows: string[]) => {
      await page.getByRole('button', { name: 'Keywords hinzufügen', exact: true }).first().click()
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'metrics.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(['keyword,volume,date', ...rows].join('\n')),
      })
      await accept('Vorschau')
      await accept('Auswahl speichern')
    }
    await page.goto(t.origin)
    await page.getByRole('button', { name: 'Demo öffnen', exact: true }).click()
    await page.getByRole('link', { name: 'Keyword-Datenbank', exact: true }).first().click()
    await load('rosen,10,2026-01-31')
    await dialog.waitFor({ state: 'hidden' })
    await load('rosen,20,2026-01-31', 'tulpen,5,2026-01-31')
    await dialog
      .getByText('rosen · Für dieses Datum sind andere oder neuere Kennzahlen gespeichert.')
      .waitFor()
    await dialog.getByText('2 von 2 Keywords verarbeitet').waitFor()
    await page.screenshot({ path: '.agent-work/staging/keywords-shots/import-left.png' })
    await accessibility(page)
    await accept('Fertig')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('Ein Keyword wurde gespeichert.').waitFor()
  } finally {
    await browser.close()
  }
})
