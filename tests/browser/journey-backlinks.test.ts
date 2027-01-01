import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'
import { watchJourney, windowFits } from './checks.ts'
import { tools } from './export-pages.ts'
import { product } from './product.ts'

await test('backlinks: follow a new referring site from the import to a saved mark and a filtered file', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false, marketPurchases: true })
  const { page, site, dialog, accept, visible } = p
  const clean = watchJourney(page.context())
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  await page.goto(site.origin + '/#/backlinks?site=' + ws)
  const sources = page.getByRole('region', { name: 'Aus deinen Quellen' })
  await sources.getByText('Noch keine Datei').waitFor()
  await page.getByRole('button', { name: 'Datei aus der Search Console importieren' }).first().click()
  const domain = 'rosenredaktion.example'
  await dialog
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: own.domain + '-Websites.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Website,Verweisende Seiten,Zielseiten\n' + domain + ',17,4\nverein.example,2,1',
      ),
    })
  await dialog.getByText(/2 übernommen · 0 ausgelassen/).waitFor()
  await windowFits(page, 'link report')
  await accept('Weiter')
  await dialog.getByText('+2 neue Domains').waitFor()
  await dialog.getByRole('row').filter({ hasText: domain }).getByText('17').waitFor()
  await windowFits(page, 'new sites')
  await accept('Importieren · gratis')
  await dialog.waitFor({ state: 'hidden' })
  await sources.getByText('Datei vom').waitFor()
  await page.getByRole('navigation', { name: 'Backlinks' }).getByText('Links', { exact: true }).click()
  const search = page.getByRole('searchbox', { name: 'Suchen' })
  await search.fill('rosenredaktion.invalid')
  await visible('Kein Treffer')
  await search.fill(domain)
  await page.getByRole('row').filter({ hasText: domain }).click()
  const detail = page.getByRole('region', { name: domain, exact: true })
  await detail.getByText(/Google zählt 17 Links/).waitFor()
  await detail.getByRole('button', { name: 'Merken', exact: true }).click()
  const marked = detail.getByRole('button', { name: 'Nicht mehr merken' })
  await marked.waitFor()
  await page.reload()
  await marked.waitFor()
  assert.equal(await search.inputValue(), domain)
  await detail.getByRole('button', { name: 'Schließen' }).click()
  const file = tools(page)
  await file.start()
  await windowFits(page, 'filtered domains')
  const { lines } = await file.csv()
  assert.equal(lines.length, 2)
  assert.ok(lines[1]?.includes(domain))
  assert.ok(!lines[1]?.includes('verein.example'))
  clean()
  p.clean()
})
