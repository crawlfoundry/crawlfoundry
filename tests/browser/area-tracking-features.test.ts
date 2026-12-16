import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { areaFixture } from '../area-fixture.ts'
import { featureClient, ok } from '../features.ts'

async function inMemoryWebAssets() {
  const root = resolve(import.meta.dirname, '../..')
  const webDir = resolve(root, 'apps/web')
  const fakeOut = resolve(webDir, 'mem-out')
  const result = await build({
    entryPoints: [resolve(webDir, 'src/main.tsx')],
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    outdir: fakeOut,
    write: false,
    loader: { '.woff2': 'file', '.woff': 'file', '.svg': 'file', '.png': 'file' },
    publicPath: '/assets/',
  })
  const assets = new Map<string, { body: Buffer; type: string }>()
  for (const file of result.outputFiles) {
    const name = file.path.slice(fakeOut.length).replaceAll('\\', '/')
    const urlPath = name.startsWith('/assets/') ? name : '/assets' + name
    const type = name.endsWith('.css')
      ? 'text/css; charset=utf-8'
      : name.endsWith('.js')
        ? 'application/javascript; charset=utf-8'
        : name.endsWith('.woff2')
          ? 'font/woff2'
          : name.endsWith('.svg')
            ? 'image/svg+xml'
            : 'application/octet-stream'
    assets.set(urlPath, { body: Buffer.from(file.contents), type })
  }
  const indexRaw = await readFile(resolve(webDir, 'index.html'), 'utf8')
  const html = indexRaw.replace(
    '<script type="module" src="/src/main.tsx"></script>',
    '<link rel="stylesheet" href="/assets/main.css" /><script type="module" src="/assets/main.js"></script>',
  )
  return { html, assets }
}

await test('local tracking supports grid setup/edit, table alternative, average rank, free competitors, 2-run comparison and CSV export', async () => {
  const web = await inMemoryWebAssets()
  await using p = await product()
  const { site, page, visible, dialog, click } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 60000

  await page.route(site.origin + '/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/' || pathname === '/index.html') {
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:",
        },
        body: web.html,
      })
      return
    }
    const asset = web.assets.get(pathname)
    if (asset) {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': asset.type },
        body: asset.body,
      })
      return
    }
    await route.continue()
  })

  // Seed 3 historical snapshots on same scope with discovered third-party domains & a gap
  const t1 = areaFixture(now - 20 * 86400000)
  const t2 = areaFixture(now - 10 * 86400000)
  const t3 = areaFixture(now - 86400000)
  // Improve point 0 on t3 vs t1, worsen point 1 on t3 vs t1, keep point 8 missing on all
  t1.points[0] = {
    ...t1.points[0]!,
    urls: [
      'https://beet.example/',
      'https://other.example/a',
      'https://shop.garten.example/blumen/',
      'https://third.example/a',
    ],
  }
  t3.points[0] = {
    ...t3.points[0]!,
    urls: ['https://shop.garten.example/blumen/', 'https://other.example/a', 'https://third.example/b'],
  }
  t3.points[1] = {
    ...t3.points[1]!,
    urls: [
      'https://other.example/x',
      'https://beet.example/',
      'https://third.example/c',
      'https://shop.garten.example/blumen/',
    ],
  }

  for (const body of [t1, t2, t3]) {
    await ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        version: null,
        maximumCents: 0,
        title: 'Mitte',
        body,
      }),
    )
  }

  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await page.reload()
  await visible('8/10')

  // Priority (2): Average position shown alongside Top 3 and Coverage, accessible table alternative, zero external tiles
  await page.getByText('Ø Position:', { exact: false }).first().waitFor()
  await click('Tabelle')
  await page.locator('.ar-layout table tbody tr').first().waitFor()
  assert.equal(await page.locator('.ar-layout table tbody tr').count(), 10)
  await verifyLayout(page, 'area-table-view')
  await accessibility(page)
  await click('Karte')
  assert.equal(await page.locator('.ar-marker').count(), 10)

  // Priority (4): Extracted competitors from stored URLs without extra purchase
  await click('third.example auf der Karte anzeigen')
  await page.locator('.ar-info').getByText('https://third.example/').first().waitFor()
  await click('garten.example auf der Karte anzeigen')

  // Priority (3): Multi-run history and comparison of ANY two chosen measurements with gap preservation
  assert.equal(await page.locator('.ar-history tbody tr').count(), 3)
  assert.equal(await page.locator('.ar-history tbody button').count(), 2)
  const baselineSelect = page.getByRole('combobox', { name: 'Basismessung', exact: true })
  const oldestValue = await baselineSelect.locator('option').last().getAttribute('value')
  assert.ok(oldestValue)
  await baselineSelect.selectOption(oldestValue)
  await page.locator('.ar-compare-details summary').click()
  await page.locator('.ar-compare-details table tbody tr').first().waitFor()
  await visible('Lücke (nicht messbar)')

  // Verify 375px mobile layout invariants match existing tests (.feature-values 1 row, .ar-domains 4 cols > 45px)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'area-mobile-view')
  const gridTops = await page
    .locator('.ar-tracking .feature-values > div')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().top))
  assert.equal(new Set(gridTops).size, 1)
  const colWidths = await page
    .locator('.ar-domains th')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width))
  assert.ok(colWidths.length === 4 && colWidths.every((n) => n > 45))
  await page.setViewportSize({ width: 1440, height: 940 })

  // Priority (6): CSV export preserves BOM, headers and empty gap on missing point 9
  const downloadPromise = page.waitForEvent('download')
  await click('CSV exportieren')
  const download = await downloadPromise
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array))
  const csv = Buffer.concat(chunks).toString('utf-8')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.ok(csv.includes('"location","phrase","domain"'))
  assert.ok(csv.includes('"https://shop.garten.example/blumen/"'))
  const lines = csv.trim().split(/\r?\n/)
  assert.equal(lines.length, 11)
  // Missing point row (row 9 -> index 9) has ",0,," meaning 0 checked, empty position gap, empty url
  assert.ok(lines[9]?.includes(',"0",,'), `Expected gap row in: ${lines[9]}`)

  // Priority (1) & (5): Create, preview pricing, save draft, edit, and delete Location + Grid schedule
  await click('Standort & Raster anlegen')
  await dialog.getByLabel('Standort').fill('Berlin Kreuzberg')
  await dialog.getByLabel('Breitengrad').fill('52.498')
  await dialog.getByLabel('Längengrad').fill('13.403')
  await dialog.getByLabel('Radius (m)').fill('2500')
  assert.equal(await dialog.locator('svg circle').count(), 11)
  await dialog.getByRole('textbox', { name: /Keywords/ }).fill('blumen\ngärtnerei')
  await dialog.getByLabel('Höchstbetrag je Termin (EUR)').fill('10.00')
  await dialog.getByLabel('Gesamthöchstbetrag (EUR)').fill('40.00')
  await dialog.getByRole('button', { name: 'Preisvorschau prüfen', exact: true }).click()
  await dialog.getByText('Tarif nicht verfügbar', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Standort speichern', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  await visible('Standorte & Zeitpläne')
  await visible('Berlin Kreuzberg')
  await page.getByText('2.500 m · 2 Keywords', { exact: false }).first().waitFor()

  // Edit saved location & grid size to 5x5
  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).first().click()
  await dialog.getByLabel('Radius (m)').fill('4000')
  await dialog.getByRole('combobox', { name: 'Rastergröße', exact: true }).selectOption('5x5')
  assert.equal(await dialog.locator('svg circle').count(), 27)
  await dialog.getByRole('button', { name: 'Standort speichern', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText('5x5 (25 Punkte) · 4.000 m · 2 Keywords', { exact: false }).first().waitFor()

  // Delete saved draft cleanly
  await page.getByRole('button', { name: 'Löschen', exact: true }).first().click()
  await page.getByText('Berlin Kreuzberg').waitFor({ state: 'hidden' })

  p.clean()
})
