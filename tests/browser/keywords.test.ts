import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { local } from '../../tools/local.ts'
import { verifyLayout, accessibility } from './checks.ts'

await test('keywords, search results and tracking use the selected site with a private input and revocable access', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const page = await context.newPage()
    const errors: string[] = []
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.origin !== t.origin || url.search.includes('Rosen')) errors.push('Unexpected request')
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    const dialog = page.getByRole('dialog')
    const accept = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const screens = async (name: string) => {
      for (const width of [1440, 1024, 768, 375]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, name + ' ' + width)
        if (width === 1440 || width === 375)
          await page.screenshot({
            path: '.agent-work/staging/browser/' + name + '-' + width + '.png',
            fullPage: true,
          })
      }
      await accessibility(page)
      await page.setViewportSize({ width: 1440, height: 940 })
    }
    await page.goto(t.origin)
    await click('Demo öffnen')
    await click('Keyword-Recherche')
    await page.getByRole('heading', { name: 'Keyword-Recherche' }).waitFor()
    await screens('kw-research')
    await page
      .getByRole('searchbox', { name: 'Suchbegriff oder Thema' })
      .fill('Wie funktioniert Rosen schneiden?')
    await click('Fragen')
    await click('Suchen')
    const question = page.getByRole('checkbox', { name: 'Wie funktioniert Rosen schneiden?' })
    await question.check()
    await click('In Datenbank speichern')
    await dialog.getByLabel('Liste (optional)').fill('Garten')
    await accept('Vorschau')
    await accept('Auswahl speichern')
    await dialog.waitFor({ state: 'hidden' })
    await click('Keyword-Datenbank')
    await page.getByRole('button', { name: 'Wie funktioniert Rosen schneiden?' }).waitFor()
    await click('Keywords hinzufügen')
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'metrics.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'keyword;volume;date;difficulty;intent;trend\nRosen schneiden;0;2024-02-01;18;informational;2024-01=30 2024-02=0\n',
      ),
    })
    await dialog.getByLabel('Position beobachten').check()
    await accept('Vorschau')
    await accept('Auswahl speichern')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('cell', { name: '0', exact: true }).first().waitFor()
    await screens('kw-database')
    await click('Rosen schneiden')
    await click('Suchergebnisse eintragen')
    await dialog
      .getByRole('textbox', { name: /Eine URL je Zeile/ })
      .fill('https://nachbar.example/rosen\nhttps://garten.example/rosen/')
    await accept('Vorschau')
    await accept('Speichern')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('https://garten.example/rosen/', { exact: true }).waitFor()
    await screens('kw-detail')
    assert.ok(!page.url().includes('Rosen'))
    await click('Rankings')
    await page.getByText('https://garten.example/rosen/', { exact: true }).waitFor()
    await screens('kw-ranks')
    const saved = page.url()
    await click('Werkzeuge')
    await page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' }).fill('Private Auswahl')
    await click('Suchen')
    await page.getByRole('checkbox', { name: 'Private Auswahl', exact: true }).check()
    await click('In Datenbank speichern')
    const target = dialog.getByRole('combobox', { name: 'Zielwebsite' })
    assert.equal(await target.inputValue(), '')
    await target.selectOption(t.fixture.b)
    await accept('Vorschau')
    await accept('Auswahl speichern')
    await dialog.waitFor({ state: 'hidden' })
    await page.waitForURL((url) => url.hash.startsWith('#/datenbank') && url.hash.includes(t.fixture.b))
    await page.getByRole('button', { name: 'Private Auswahl', exact: true }).waitFor()
    assert.ok(page.url().includes(t.fixture.b))
    await click('Einstellungen')
    await click('Module')
    await click('Deaktivieren')
    await accept('Deaktivieren')
    await page.getByRole('button', { name: 'Aktivieren', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Keyword-Datenbank', exact: true }).count(), 0)
    await page.goto(saved)
    await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
    assert.ok(!/Rosen schneiden/.test(await page.locator('body').innerText()))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
