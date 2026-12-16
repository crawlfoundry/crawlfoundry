import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('an imported subdomain keeps explicit ad coverage, authority scales and historical rank bands separate from local keywords', async () => {
  await using p = await product()
  const { site, page, click, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const domain = 'shop.garten.example'
  const url = 'https://' + domain + '/stauden'
  const authority = { name: 'Seitenwert', value: 15, max: 50 }
  const own = { position: 6, absolute: 8, url, authority }
  const competitor = {
    position: 3,
    url: 'https://wiese.example/beet',
    authority: { ...authority, value: 34 },
  }
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain,
    market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    date: day(0),
    origin: 'snapshot',
    partial: false,
    depth: 50,
    source: 'Import A',
    sourceVersion: '1',
    total: 4,
    authority: { name: 'Domainwert', value: 40, max: 70 },
    traffic: 512,
    trafficValue: { minor: 80456, currency: 'EUR' },
    rows: [
      {
        phrase: 'Stauden kaufen',
        organic: [competitor, own],
        branded: true,
        traffic: 111,
        features: { ai: 'other', snippet: 'absent', local: 'unknown' },
        stats: {
          volume: 3600,
          difficulty: 41,
          cpc: { minor: 149, currency: 'EUR' },
          intent: 'transactional',
          competition: null,
          trend: [],
        },
      },
      {
        phrase: 'Stauden pflegen',
        organic: [{ position: 19, url }],
        paid: [],
        branded: false,
        traffic: 0,
      },
      { phrase: 'Stauden Angebot', paid: [{ position: 2, url: 'https://' + domain + '/aktion' }] },
      { phrase: 'Stauden im Winter', organic: [] },
    ],
  })
  async function save(body: DomainSnapshot) {
    const id = crypto.randomUUID()
    await ok(
      await owner.call('documents/save', {
        id,
        title: 'Import ' + body.date,
        body,
        version: null,
        maximumCents: 0,
      }),
    )
    return id
  }
  const earlier = await save({
    ...snapshot,
    date: day(80),
    total: 1,
    rows: [{ phrase: 'STAUDEN kaufen', organic: [{ position: 11, url }] }],
  })
  const partial = await save({ ...snapshot, date: day(1), total: 305, partial: true })
  const current = await save(snapshot)
  const actions: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/keywords/') || req.url().endsWith('/documents/save'))
      actions.push(req.url())
  })
  const start =
    site.origin + '/#/domain?site=' + site.fixture.a + '&term=' + domain + '&zeit=180&marketDoc='
  await page.goto(start + current)
  const tabs = page.getByRole('navigation', { name: 'Domain-Übersicht' })
  const tab = (name: string) => tabs.getByRole('button', { name, exact: true }).click()
  const table = page.getByRole('table', { name: 'Rankings', exact: true })
  const picker = page.getByRole('combobox', { name: 'Domain-Messstand' })
  await visible('Domain-Autorität')
  await visible('40 / 70')
  await visible('512')
  await page
    .getByText(/804,56\s*€/)
    .first()
    .waitFor()
  await visible('Organisch · 3 von 4 Keywords geprüft')
  assert.equal(await page.getByRole('button', { name: /Position 51–100/ }).count(), 0)
  await screens('domain-overview-imported')
  await page.getByRole('button', { name: /Bezahlte Treffer.*1.*2 Keywords geprüft/ }).click()
  await table.getByText('Stauden Angebot', { exact: true }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  await click('Organisch')
  await tab('Rankings')
  await table.getByText('Stauden kaufen', { exact: true }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 3)
  await table.getByText(/\+5$/).waitFor()
  await click('Bezahlte Treffer')
  await visible('Bezahlte Treffer · 2 von 4 Keywords geprüft')
  await table.getByText('Stauden Angebot', { exact: true }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 2)
  assert.equal(await table.getByText('Stauden kaufen').count(), 0)
  assert.equal(await table.getByText('Traffic (gesch.)').count(), 0)
  await tab('Chancen')
  await click('Trefferseiten für Stauden kaufen')
  await visible('Mit Marke')
  await visible('Anderer Treffer')
  await page.getByText(/Seitenautorität.*19/).waitFor()
  await page.getByRole('link', { name: url, exact: true }).first().waitFor()
  await screens('domain-overview-imported-opportunity')
  await tab('Seiten')
  const pages = page.getByRole('table', { name: 'Rankende Zielseiten' })
  await pages.getByRole('cell', { name: /111\s*2 \/ 2/ }).waitFor()
  await pages.getByRole('button', { name: 'Keywords für ' + url, exact: true }).click()
  await pages.getByText('Stauden pflegen').waitFor()
  assert.equal(await pages.getByText('Stauden Angebot').count(), 0)
  await tab('Verlauf')
  const history = page.locator('.do-history-point')
  await history.nth(2).waitFor()
  assert.equal(await history.count(), 3)
  await page.getByText(/Monat.*ohne Messstand/).waitFor()
  await screens('domain-overview-imported-history')
  await history.last().getByRole('button', { name: '11–20 · 1' }).click()
  await table.getByText('STAUDEN kaufen', { exact: true }).waitFor()
  assert.equal(await picker.inputValue(), earlier)
  assert.equal(await page.getByRole('combobox', { name: 'Ranking-Gruppe' }).inputValue(), 'r11')
  await picker.selectOption(partial)
  await page.getByText(/4 von 305 Keywords/).waitFor()
  await table.getByText('Stauden kaufen', { exact: true }).waitFor()
  assert.equal(await table.getByText(/\+5$/).count(), 0)
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await page.getByText(/4 of 305 keywords/).waitFor()
  await screens('domain-overview-imported-en-dark')
  assert.deepEqual(actions, [])
  p.clean()
})
