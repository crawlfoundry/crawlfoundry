import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { exampleRates } from '../keyword-orders.ts'
import { product } from './product.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
  source: 'manual',
  list: null,
  tracked: false,
  maximumCents: 0,
} as const

await test('a local batch opens saved evidence and first readings without orders or tracking', async () => {
  await using p = await product()
  const { page, site, visible, click, dialog, screens } = p
  const { owner, a } = site.fixture
  const observedAt = Date.now() - 10 * 86400000
  const {
    ids: [measured, empty],
  } = await importKeywords(site.db, owner, a, {
    ...market,
    entries: [
      {
        phrase: 'Rosen pflegen',
        topic: null,
        metrics: {
          kind: 'metrics',
          source: 'manual',
          costCents: 0,
          observedAt,
          value: { volume: 0, competition: null, cpc: null, intent: null, difficulty: null, trend: [] },
        },
      },
      { phrase: 'Tulpen pflanzen', topic: null },
    ],
  })
  assert.ok(measured && empty)
  await addReading(site.db, owner, a, {
    id: measured,
    reading: {
      kind: 'serp',
      costCents: 0,
      source: 'file',
      observedAt,
      value: {
        depth: 2,
        results: [
          { absolute: 1, organic: 1, title: 'Rosenpflege', url: 'https://baum.example/pflege/' },
          { absolute: 2, organic: 2, title: 'Rosensorten', url: 'https://rose.example/sorten/' },
        ],
      },
    },
  })
  const writes: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && path.includes('/keywords/') && !/\/(?:lookup|search)$/.test(path))
      writes.push(path)
  })
  await page.goto(site.origin + '/#/keywords?site=' + a)
  await click('Keyword-Liste prüfen')
  await visible('garten.example · Google · Deutschland · Deutsch · Desktop')
  await page
    .getByLabel('Ein Suchbegriff pro Zeile')
    .fill('rosen pflegen\nRosen   pflegen\nTulpen pflanzen')
  await click('Einmalig prüfen')
  const table = page.getByRole('table', { name: 'Einmalig prüfen' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const serp = button('Suchergebnisse für Rosen pflegen')
  await serp.waitFor()
  assert.equal(await table.locator('tbody tr').count(), 2)
  await visible('Erste Messung fehlt')
  const measuredRow = table.getByRole('row').filter({ hasText: 'Rosen pflegen' })
  assert.match(await measuredRow.innerText(), /Nicht in den ersten 2/)
  assert.match(await measuredRow.getByRole('cell').nth(1).innerText(), /^0\s+Eigene Eingabe/)
  assert.match(await measuredRow.innerText(), /Eigene CSV-Datei/)
  await visible('Öffne ein gespeichertes Keyword, um Messwerte oder Suchergebnisse einzutragen.')
  assert.equal(await button('Daten abrufen').count(), 0)
  await screens('kw-batch-saved')
  await serp.press('Enter')
  await dialog.getByText('https://baum.example/pflege/').waitFor()
  await screens('kw-batch-serp')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await serp.evaluate((node) => node === document.activeElement), true)
  const period = page.locator('#period-header select')
  await period.selectOption('7')
  await visible('Messung außerhalb des Zeitraums')
  assert.equal(await serp.count(), 0)
  assert.doesNotMatch(await measuredRow.innerText(), /Eigene Eingabe|Nicht in den ersten/)
  await period.selectOption('60')
  await serp.waitFor()
  await click('Sprache wechseln · EN')
  await visible('No initial reading')
  await click('Details for Tulpen pflanzen')
  await button('Add search results').waitFor()
  // Readable address: the keyword in the path, origin and period in the query.
  const address = new URL(page.url())
  assert.ok(address.pathname.endsWith('/keywords/k/' + empty), address.pathname)
  const params = address.searchParams
  assert.equal(params.get('origin'), 'research')
  assert.equal(params.get('period'), '60')
  assert.equal(params.get('kwDevice'), 'desktop')
  assert.doesNotMatch(page.url(), /Rosen|Tulpen/i)
  assert.deepEqual(writes, [])
  p.clean()
})

await test('a mixed batch offers a separate one-off request for saved keywords only and readers can still inspect them', async () => {
  await using p = await product({ keywordRates: exampleRates() })
  const { page, site, click, visible, dialog, context } = p
  const { owner, a } = site.fixture
  await importKeywords(site.db, owner, a, {
    ...market,
    entries: [{ phrase: 'Rosen', topic: null }],
  })
  const requests: string[] = []
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/keywords\/(?:quotes|orders|modify|import)$/.test(request.url())
    )
      requests.push(request.url())
  })
  async function check() {
    await page.goto(site.origin + '/#/keywords?site=' + a)
    await page.reload()
    await click('Keyword-Liste prüfen')
    await page.getByLabel('Ein Suchbegriff pro Zeile').fill('Rosen\nTulpen')
    await click('Einmalig prüfen')
    await visible('Noch nicht gespeichert')
  }
  await check()
  await visible('Ein neues Keyword speichern')
  await click('Daten abrufen')
  await dialog.getByText('Testabruf', { exact: true }).waitFor()
  assert.match(await dialog.innerText(), /Rosen/)
  assert.doesNotMatch(await dialog.innerText(), /Tulpen/)
  const options = dialog.getByRole('combobox', { name: 'Daten abrufen' })
  assert.equal(await options.inputValue(), 'metrics')
  assert.deepEqual(await options.locator('option').allTextContents(), ['Kenndaten', 'Suchergebnisse'])
  await options.selectOption('serp')
  await dialog.getByText('Top 10', { exact: true }).first().waitFor()
  await p.accept('Abbrechen')
  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await check()
  assert.equal(
    await page.getByRole('button', { name: /Daten abrufen|neues Keyword speichern/ }).count(),
    0,
  )
  assert.doesNotMatch(await page.getByRole('main').innerText(), /einzutragen/)
  await click('Details zu Rosen')
  await visible('Noch kein Verlauf vorhanden')
  assert.equal(
    await page.getByRole('button', { name: /Suchergebnisse eintragen|Daten abrufen/ }).count(),
    0,
  )
  assert.deepEqual(requests, [])
  p.clean()
})
