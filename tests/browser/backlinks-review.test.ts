import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Link, MarketLinks } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('backlink review keeps distinct pairs, source context and conflicting HTTP results through filtering and CSV', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, visible, dialog, click } = p
  const user = await featureClient(site, 'owner')
  const now = Date.now()
  const date = (ago: number) => new Date(now - ago * 86400000).toISOString().slice(0, 10)
  const link: Link = {
    from: 'https://redaktion.example/rosen',
    to: 'https://shop.example/garten/',
    anchor: 'Blumen',
    first: null,
    lost: null,
    follow: true,
  }
  const source = 'https://magazin.example/ausgabe'
  const lost = 'https://verein.example/hinweis'
  const older: MarketLinks = {
    kind: 'marketLinks',
    domain: 'shop.example',
    market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    source: 'Linkarchiv',
    sourceVersion: 'v2',
    origin: 'snapshot',
    partial: false,
    date: date(8),
    links: [link],
  }
  async function save(title: string, body: unknown) {
    const id = randomUUID()
    await ok(await user.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  await save('Vorher', older)
  const complete = await save('Vollständig', {
    ...older,
    date: date(5),
    links: [link, { ...link, from: source }, { ...link, from: source, anchor: 'Blüten', follow: false }],
  })
  const partial = await save('Ausschnitt', {
    ...older,
    date: date(1),
    partial: true,
    total: 91,
    links: [
      { ...link, status: 200 },
      { ...link, from: source, status: 404 },
      { ...link, from: source, to: link.to + 'pflege' },
      { ...link, from: lost, lost: date(2), authority: { name: 'Resonanz', value: 8, max: 10 } },
      {
        ...link,
        from: 'https://blog.example/verweis',
        lost: date(3),
        authority: { name: 'Gewicht', value: 2, max: 3 },
      },
    ],
  })
  const website = await save('Teilliste Garten', {
    kind: 'links',
    domain: 'garten.example',
    date: date(2),
    partial: true,
    links: [{ ...link, to: 'https://garten.example/' }],
  })
  const writes: string[] = []
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' &&
      /\/(save|start|refresh|run|admit|checkout|audits|orders)$/.test(new URL(request.url()).pathname)
    )
      writes.push(request.url())
  })
  const route = site.origin + '/#/backlinks?site=' + site.fixture.a
  const imported =
    route + '&ansicht=links&term=shop.example&kwMarket=DE&kwLanguage=de&kwDevice=desktop&linkDoc='
  await page.goto(imported + complete)
  await click('Nur im neueren Stand · 1')
  const change = page.locator('.bl-changes')
  await change.getByText(/2 Belege gehören zu einem URL-Paar/).waitFor()
  assert.equal(await change.getByRole('button', { name: source, exact: true }).count(), 2)
  const picker = page.getByRole('combobox', { name: 'Link-Messstand' })
  await picker.selectOption(partial)
  await visible('5 von 5 Links')
  assert.equal(await change.count(), 0)
  await page.locator('.bl-review summary').click()
  const review = page.locator('.bl-review')
  await review.getByText('Abweichende HTTP-Ergebnisse').waitFor()
  await review.getByRole('button', { name: /1 von 2 aktiven Links/ }).click()
  await visible('2 von 5 Links')
  await page.locator('.bl-focus').getByText(link.to, { exact: true }).waitFor()
  await click(source)
  await dialog.getByText('HTTP 404', { exact: true }).waitFor()
  await dialog.getByText('Abweichende HTTP-Ergebnisse').waitFor()
  assert.match(await dialog.innerText(), /5 von 91 Datensätzen/)
  assert.match(await dialog.innerText(), /Deutschland · Deutsch · Desktop/)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'conflicting backlink evidence')
  await accessibility(page)
  await dialog.getByRole('button', { name: 'Nur diese Quellseite' }).click()
  const links = page.locator('.bl-table')
  await links.getByText(link.to + 'pflege', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(await links.getByRole('button', { name: source, exact: true }).count(), 2)
  assert.ok(!page.url().includes('magazin.example'))
  await page.getByRole('button', { name: /Verlorene Links im oberen Drittel/ }).click()
  await visible('1 von 5 Links')
  await click(lost)
  await dialog.getByText('Resonanz · 8 / 10').waitFor()
  await page.keyboard.press('Escape')
  async function csv() {
    const file = page.waitForEvent('download')
    await click('CSV exportieren')
    return readFile(await (await file).path(), 'utf8')
  }
  const data = await csv()
  assert.equal(data.trim().split('\n').length, 2)
  for (const field of [lost, 'Linkarchiv', 'v2', date(1), '"true","5","91"'])
    assert.ok(data.includes(field), field)
  await page.goto(route + '&entry=' + website)
  await click(link.from)
  await dialog.getByText('Gesamtzahl unbekannt').waitFor()
  await dialog.getByText('Teilliste Garten').waitFor()
  await page.keyboard.press('Escape')
  const plain = await csv()
  for (const field of ['Teilliste Garten', date(2), '"true","1",,'])
    assert.ok(plain.includes(field), field)
  await page.goto(imported + partial)
  await visible('5 von 5 Links')
  await switchLanguage(page, 'EN')
  await page.getByRole('button', { name: /Lost links in the upper third/ }).click()
  await click(lost)
  await dialog.getByText('Germany · German · Desktop').waitFor()
  await dialog.getByRole('button', { name: 'Only this source page' }).waitFor()
  await verifyLayout(page, 'English source proof')
  assert.deepEqual(writes, [])
  p.clean()
})
