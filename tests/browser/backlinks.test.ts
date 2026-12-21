import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'

await test('backlinks start with a real check and keep website history, filters, details and exports', async () => {
  await using p = await product()
  const { site, page, visible, click, dialog, screens } = p
  const stores: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/save')) stores.push(request.url())
  })
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.b + '&ansicht=bestand')
  // Nothing saved yet: the first check, never example suggestions.
  await page.locator('main .empty-state').getByRole('button', { name: 'Backlinks prüfen' }).waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(), /alpenrad|Beispiel/)
  await screens('backlinks-start')

  await page.goto(site.origin + '/#/tools?tool=links')
  await page.getByRole('searchbox', { name: 'Domain oder URL' }).waitFor()
  await screens('backlinks-tool')
  const field = page.getByRole('searchbox', { name: 'Domain oder URL' })
  await field.fill('unbekannt.example')
  await field.press('Enter')
  await visible('Kein Ergebnis für unbekannt.example')
  assert.equal(await page.getByText('radsport-verband.de', { exact: true }).count(), 0)
  // Clearing the lookup returns to the choice of a website.
  await field.fill('')
  const owner = await featureClient(site, 'owner')
  const source = 'https://rosen.example/empfehlung'
  const first = {
    from: source,
    to: 'https://garten.example/magazin/winter',
    anchor: 'Rosen',
    follow: true,
    first: '2025-03-05',
    lost: null,
  }
  const link = {
    kind: 'links',
    domain: 'garten.example',
    date: '2025-03-31',
    partial: true,
    links: [
      first,
      {
        ...first,
        from: 'https://rosen.example/fruehjahr',
        to: 'https://garten.example/',
        anchor: null,
        follow: null,
        first: null,
      },
      {
        ...first,
        from: 'https://verein.example/alt',
        anchor: 'Blumen',
        follow: false,
        lost: '2025-03-21',
      },
    ],
  }
  const save = async (title: string, body = link) => {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  const earlier = await save('Erste Auswahl', {
    ...link,
    links: Array.from({ length: 21 }, (_, i) => ({
      ...first,
      from: 'https://verein.example/artikel-' + String(21 - i),
    })),
  })
  await save('Zweite Auswahl')

  const choice = page.getByRole('combobox', { name: 'Website auswählen', exact: true })
  assert.equal(await choice.inputValue(), '')
  await choice.selectOption(site.fixture.a)
  await click('Backlinks öffnen')
  await visible('Zweite Auswahl')
  await visible('Teilauszug')
  await visible('3 von 3 Links')
  const period = periodPicker(page)
  assert.equal(await period.selected(), 30)
  assert.deepEqual(await period.options(), [
    '7 Tage',
    '1 Monat',
    '3 Monate',
    '6 Monate',
    '12 Monate',
    '16 Monate',
  ])
  // One month is 30 days up to and including the list date.
  await visible('2. März 2025 bis 31. März 2025')
  assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
  await screens('backlinks-website')
  await period.choose(7)
  await visible('25. März 2025 bis 31. März 2025')
  await visible('2 von 2 Links')
  await period.choose(30)
  await click('Verloren am 21. März 2025 · 1')
  await visible('1 von 3 Links')
  await visible('https://verein.example/alt')
  await click('Filter löschen')
  await visible('3 von 3 Links')
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.a + '&ansicht=bestand')
  await visible('Zweite Auswahl')
  await click(source)
  await dialog.getByText('https://garten.example/magazin/winter').waitFor()
  await page.evaluate(() => {
    // Keep the simulated copy entirely inside this disposable page.
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (url: string) => {
          document.documentElement.dataset.lastCopied = url
          return Promise.resolve()
        },
      },
    })
  })
  await click('Quelladresse kopieren')
  await visible('Kopiert')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.lastCopied), source)
  await click('Zieladresse kopieren')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.lastCopied), first.to)
  await page.keyboard.press('Escape')
  await click('Verweisende Domains')
  await click('rosen.example')
  await dialog.getByText(source, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await click('Linktexte')
  await visible('Ohne Linktext')
  await page.getByRole('combobox', { name: 'Linkstatus' }).selectOption('lost')
  await visible('1 von 3 Links')
  await click('Zielseiten')
  await visible(first.to)
  await page.getByRole('table').getByRole('columnheader', { name: 'Verweisende Domains' }).waitFor()
  const download = page.waitForEvent('download')
  await click('CSV exportieren')
  const csv = await (await download).createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of csv) chunks.push(Buffer.from(chunk as Uint8Array))
  const text = Buffer.concat(chunks).toString('utf8')
  assert.ok(text.includes(first.to))
  assert.equal(text.trim().split('\n').length, 2)
  await click('Filter löschen')
  await field.fill('garten.example/magazin/')
  await field.press('Enter')
  await visible('2 von 2 Links')
  await click('Gespeicherte Stände')
  await dialog.getByRole('button', { name: 'Erste Auswahl' }).click()
  await visible('Erste Auswahl')
  // A saved list of the own website is an entry of the page, named by its number.
  assert.match(new URL(page.url()).searchParams.get('entry') ?? '', /^\d+$/, earlier)
  await visible('21 von 21 Links')
  const top = page.getByRole('table').locator('tbody tr').first().getByRole('button')
  assert.equal(await top.innerText(), 'https://verein.example/artikel-21')
  await click('Quellseite')
  await visible('https://verein.example/artikel-1')
  assert.equal(await top.innerText(), 'https://verein.example/artikel-1')
  await click('Weiter')
  await visible('https://verein.example/artikel-21')
  assert.equal(await page.getByRole('table').locator('tbody tr').count(), 1)
  await page.getByRole('searchbox', { name: 'Quelle, Ziel oder Linktext suchen' }).fill('artikel-15')
  await visible('1 von 21 Links')
  await visible('https://verein.example/artikel-15')
  await click('Sprache wechseln · EN')
  await visible('Individual links')
  await screens('backlinks-english')
  await ok(
    await owner.call('settings/modules', {
      level: 'organization',
      feature: 'backlinks',
      version: 0,
      enabled: false,
    }),
  )
  await visible('This destination is unavailable')
  assert.equal(await page.getByText(source, { exact: true }).count(), 0)
  assert.deepEqual(stores, [])
  p.clean()
})
