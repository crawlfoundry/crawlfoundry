import assert from 'node:assert/strict'
import { test } from 'node:test'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { serveBundle } from './bundle.ts'

await test('keywords, search results and tracking use the selected site and revocable access', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    await serveBundle(context, t.origin)
    const page = await context.newPage()
    const errors: string[] = []
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.origin !== t.origin || url.search.includes('Rosen')) errors.push('Unexpected request')
    })
    // Navigation entries are links, actions are buttons.
    const click = (name: string) =>
      page
        .getByRole('button', { name, exact: true })
        .or(page.getByRole('link', { name, exact: true }))
        .first()
        .click()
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
    await click('Keyword-Datenbank')
    await click('Keywords hinzufügen')
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'metrics.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'keyword;volume;date;difficulty;intent;trend\nRosen schneiden;0;2024-02-01;18;informational;2024-01=30 2024-02=0\n',
      ),
    })
    await dialog.getByRole('switch', { name: 'Positionen beobachten' }).click()
    await accept('1 Keyword speichern')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('cell', { name: '0', exact: true }).first().waitFor()
    await screens('kw-database')
    await click('Rosen schneiden')
    // Own measurements sit behind the edit icon of the keyword page.
    await click('Eigene Messung eintragen')
    await accept('Suchergebnisse eintragen')
    await dialog
      .getByRole('textbox', { name: /Eine URL je Zeile/ })
      .fill('https://nachbar.example/rosen\nhttps://garten.example/rosen/')
    await accept('Weiter')
    await accept('Vorschau')
    await accept('Speichern')
    await dialog.waitFor({ state: 'hidden' })
    // The results show each address without its scheme.
    await page.getByText('garten.example/rosen/', { exact: true }).waitFor()
    await screens('kw-detail')
    assert.ok(!page.url().includes('Rosen'))
    await click('Rankings')
    // Rankings show a ranking URL as a link with its path, the full address in the title.
    await page.locator('a.url-link[title="https://garten.example/rosen/"]').first().waitFor()
    await screens('kw-ranks')
    const saved = page.url()
    // The global tool entry lists the websites, the research itself belongs to one.
    await page.goto(t.origin + '/#/tools?tool=keywords')
    const sites = page.locator('.kd-sites .btn.row')
    await sites.first().waitFor()
    assert.ok((await sites.count()) >= 2)
    await sites.filter({ hasNotText: 'garten.example' }).first().click()
    await page.getByRole('heading', { name: 'Keyword-Recherche' }).waitFor()
    await click('Einstellungen')
    await click('Module')
    await page.getByRole('switch', { name: 'Keywords und Rankings' }).click()
    await page.getByText(/^Keywords und Rankings ist aus/).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Keyword-Datenbank', exact: true }).count(), 0)
    await page.goto(saved)
    await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
    assert.ok(!/Rosen schneiden/.test(await page.locator('body').innerText()))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
