import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { MarketLink, MarketLinks } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'
import { switchLanguage } from './language.ts'

await test('domain link imports stay separate, preserve provenance and return to the same market', async () => {
  await using p = await product()
  const { site, page, visible, click, dialog, accept, screens } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now()
  const date = (ago: number) => new Date(now - ago * 86400000).toISOString().slice(0, 10)
  const domain = 'shop.example'
  const base: MarketLink = {
    from: 'https://redaktion.example/garten',
    to: 'https://shop.example/rosen/',
    follow: true,
    anchor: 'Blumen',
    first: null,
    lost: null,
  }
  const old = 'https://journal.example/archiv'
  const added = 'https://magazin.example/ausgabe'
  const current: MarketLinks = {
    kind: 'marketLinks',
    domain,
    source: 'Linkarchiv',
    sourceVersion: 'v2',
    origin: 'snapshot',
    date: date(1),
    partial: false,
    market: { market: 'DE', language: 'de', device: 'mobile', location: 'Berlin', engine: 'google' },
    links: [
      { ...base, status: 200, authority: { name: 'Resonanz', value: 0, max: 100 } },
      {
        ...base,
        from: added,
        status: 404,
        platform: 'Magazin',
        authority: { name: 'Resonanz', value: 80, max: 100 },
        first: date(7),
      },
      { ...base, from: 'https://garten.wordpress.com/buch', follow: null },
    ],
  }
  async function save(title: string, body: unknown) {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  await save('Eigener Bestand', {
    kind: 'links',
    domain: 'garten.example',
    date: date(1),
    partial: false,
    links: [{ ...base, from: 'https://klar.example/website', to: 'https://garten.example/' }],
  })
  const early = await save('Früherer Bestand', {
    ...current,
    date: date(10),
    links: [base, { ...base, from: old }],
  })
  const partial = await save('Teilstichprobe', {
    ...current,
    date: date(3),
    partial: true,
    total: 91,
    links: [base],
  })
  const version = await save('Andere Version', {
    ...current,
    date: date(2),
    sourceVersion: 'v3',
    links: [base],
  })
  const other = await save('Anderer Ort', {
    ...current,
    market: { ...current.market, location: 'Hamburg' },
  })
  const path = site.origin + '/#/backlinks?site=' + site.fixture.a + '&ansicht=bestand'
  await page.goto(path)
  await visible('Eigener Bestand')
  const entry = page.getByRole('searchbox', { name: 'Domain oder URL' })
  await entry.fill(domain)
  await entry.press('Enter')
  await visible('Linkbestand für shop.example auswählen')
  assert.equal(await page.getByText('Eigener Bestand').count(), 0)
  await page.getByRole('button', { name: /^Markt auswählen/ }).click()
  await dialog.getByRole('combobox', { name: 'Gerät' }).selectOption('mobile')
  await dialog.getByRole('textbox', { name: /Ort oder Region/ }).fill('Berlin')
  await accept('Markt übernehmen')
  const picker = page.getByRole('combobox', { name: 'Link-Messstand' })
  await picker.waitFor()
  assert.equal(await picker.inputValue(), '')
  assert.equal(await picker.locator('option[value="' + other + '"]').count(), 0)
  await click('Linkdaten importieren')
  await dialog.getByRole('textbox', { name: /Daten einfügen/ }).fill(JSON.stringify(current))
  await accept('Import prüfen')
  await accept('Messstand speichern')
  await visible('3 von 3 Links')
  const id = await picker.inputValue()
  assert.ok(id)
  const opened = page.url()
  // The readable address names the import by its number.
  assert.match(new URL(opened).pathname, /\/backlinks\/analyses\/\d+$/)
  assert.ok(opened.includes('kwLocation=Berlin'))
  await visible('2 von 3 aktiven Links mit Autoritätswert')
  await visible('2 von 3 aktiven Links mit HTTP-Ergebnis')
  await visible('Linkarchiv · v2 · Einzelmessung')
  await click('Nur im früheren Stand · 1')
  await visible(old)
  await click('Nur im früheren Stand · 1')
  await click('Nur im neueren Stand · 2')
  await page.locator('.bl-changes').getByRole('button', { name: added, exact: true }).waitFor()
  await click('Nur im neueren Stand · 2')
  await page.keyboard.press('Control+Home')
  await screens('backlinks-market')
  const period = periodPicker(page)
  await period.choose(7)
  await page.getByText(/Für einen Vergleich fehlt/).waitFor()
  await visible('3 von 3 Links')
  assert.equal(await page.locator('.bl-changes').count(), 0)
  assert.equal(await page.locator('.bl-table').getByText('Neu', { exact: true }).count(), 0)
  await period.choose(30)
  await page.locator('.bl-table').getByText('Neu', { exact: true }).waitFor()
  await visible('Nur im früheren Stand · 1')
  await page.getByRole('button', { name: /Resonanz.*0–80/ }).click()
  await visible('2 von 3 Links')
  await page.getByRole('button', { name: /Links zu 404 oder 410.*1$/ }).click()
  await visible('1 von 3 Links')
  await click(added)
  await dialog.getByText('HTTP 404', { exact: true }).waitFor()
  await dialog.getByText('Resonanz · 80 / 100', { exact: true }).waitFor()
  await dialog.getByText(/Oberes Drittel der Skala/).waitFor()
  assert.equal(await dialog.getByRole('link', { name: added }).getAttribute('href'), added)
  await page.keyboard.press('Escape')
  const download = page.waitForEvent('download')
  await click('CSV exportieren')
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.equal(csv.trim().split('\n').length, 2)
  for (const field of [
    added,
    '404',
    'Resonanz',
    '80',
    '100',
    'Magazin',
    'Linkarchiv',
    'v2',
    'Berlin',
    'mobile',
    date(1),
  ])
    assert.ok(csv.includes(field), field)
  await click('Filter löschen')
  await click('Plattformen')
  await visible('Nicht zugeordnet')
  await visible('Magazin')
  await picker.selectOption(partial)
  await page.getByText(/1 von 91 Datensätzen/).waitFor()
  assert.equal(await page.locator('.bl-changes').count(), 0)
  await picker.selectOption(version)
  await page.getByText(/Für einen Vergleich fehlt/).waitFor()
  assert.equal(await page.locator('.bl-changes').count(), 0)
  await picker.selectOption(early)
  await visible('2 von 2 Links')
  await picker.selectOption(id)
  await visible('3 von 3 Links')
  // The domain overview reads the newest stand. Back in Backlinks the chosen
  // link stand is still open.
  await click('Domain-Übersicht · shop.example')
  await page.getByRole('heading', { name: 'Domain-Übersicht shop.example', exact: true }).waitFor()
  await page.goBack()
  await visible('2 von 3 aktiven Links mit Autoritätswert')
  assert.equal(await picker.inputValue(), id)
  await page.goto(opened.replace('kwLocation=Berlin', 'kwLocation=Hamburg'))
  await page
    .getByRole('status')
    .getByText(/Der Messstand ist für diese Domain/)
    .waitFor()
  assert.equal(await page.locator('.bl-table').count(), 0)
  await page.goto(opened)
  await visible('3 von 3 Links')
  await switchLanguage(page, 'EN')
  await visible('2 of 3 active links have authority scores')
  await visible('2 of 3 active links have an HTTP result')
  await screens('backlinks-market-en')
  await click('Website links')
  await visible('Eigener Bestand')
  assert.doesNotMatch(page.url(), /linkDoc|\/analyses\//)
  await click('Domain imports')
  await visible('Choose a link inventory for garten.example')
  const longDomain = 'abcdefgh'.repeat(7) + '.example'
  await page.setViewportSize({ width: 375, height: 900 })
  await page.goto(path + '&ansicht=links&term=' + longDomain + '&kwLocation=' + 'L'.repeat(63))
  await visible('Choose a link inventory for ' + longDomain)
  await verifyLayout(page, 'long imported domain and location')
  p.clean()
})
