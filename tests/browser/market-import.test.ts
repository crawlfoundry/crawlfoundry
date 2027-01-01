import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'

await test('domain import is previewed, saved once and scoped to the named market and period', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept, screens } = p
  const saved: string[] = []
  const purchases: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'POST') return
    const path = new URL(req.url()).pathname
    if (path.endsWith('/documents/save')) saved.push(req.postData() ?? '')
    if (/\/keywords\/(import|orders|quote|readings)$|\/documents\/(quote-market|buy-market)$/.test(path))
      purchases.push(path)
  })
  // The direct comparison owns snapshot imports. The overview reads the saved profile.
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a + '&term=shop.example&zeit=90')
  await click('Domain-Daten importieren')
  const content = dialog.locator('textarea')
  await content.fill('keyword,position,url\nRosen,0,https://shop.example/rosen')
  await accept('Weiter')
  await dialog.getByLabel('Quelle', { exact: true }).fill('Messung West')
  await accept('Import prüfen')
  await dialog.getByText('Prüfe die Werte in Zeile 2.').waitFor()
  await accept('Zurück')
  const data =
    'keyword,position,url,absolute,volume,paid_position,paid_url\nRosen,9,https://shop.example/rosen,11,220,1,https://other.example/\nPflanzen,-,,,120,,'
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'evidence.csv', mimeType: 'text/csv', buffer: Buffer.from(data) })
  await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('Pflanzen'))
  await screens('market-preview')
  await accept('Weiter')
  await accept('Import prüfen')
  await dialog.getByText(/2 Keywords/).waitFor()
  assert.equal(saved.length, 0)
  await accept('Messstand speichern')
  await page.waitForURL(/marketDoc=/)
  await dialog.waitFor({ state: 'hidden' })
  const picker = page.getByRole('combobox', { name: 'Domain-Messstand', exact: true })
  await picker
    .locator('option:checked')
    .filter({ hasText: 'Messung West' })
    .waitFor({ state: 'attached' })
  const selected = await picker.inputValue()
  assert.ok(selected)
  assert.equal(saved.length, 1)
  assert.doesNotMatch(page.url(), /Rosen|Pflanzen|West/)
  const selectedUrl = new URL(page.url())
  assert.match(selectedUrl.pathname, /\/competitors$/)
  assert.equal(selectedUrl.searchParams.get('period'), '90')
  assert.partialDeepStrictEqual(JSON.parse(saved[0]!), {
    maximumCents: 0,
    body: {
      kind: 'domainSnapshot',
      domain: 'shop.example',
      market: { device: 'desktop' },
      source: 'Messung West',
    },
  })
  await page.goto(page.url())
  await picker
    .locator('option:checked')
    .filter({ hasText: 'Messung West' })
    .waitFor({ state: 'attached' })
  assert.equal(await picker.inputValue(), selected)
  await screens('market-saved')
  await page.goto(page.url().replace('kwDevice=desktop', 'kwDevice=mobile'))
  await page
    .getByRole('status')
    .getByText(/Der Messstand ist für diese Domain/)
    .waitFor()
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Rosen|Messung West/)
  await picker.selectOption('')
  await page.waitForURL((url) => !url.href.includes('marketDoc='))
  assert.equal(saved.length, 1)
  assert.deepEqual(purchases, [])
  p.clean()
})
