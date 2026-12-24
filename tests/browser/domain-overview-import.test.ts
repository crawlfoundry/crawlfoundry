import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('an imported subdomain snapshot fills the domain overview without a purchase or keyword write', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const domain = 'shop.garten.example'
  const url = 'https://' + domain + '/stauden'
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
    traffic: 512,
    rows: [
      {
        phrase: 'Stauden kaufen',
        organic: [{ position: 6, absolute: 8, url }],
        branded: true,
        traffic: 111,
        stats: {
          volume: 3600,
          difficulty: 41,
          cpc: { minor: 149, currency: 'EUR' },
          intent: 'transactional',
          competition: null,
          trend: [],
        },
      },
      { phrase: 'Stauden pflegen', organic: [{ position: 19, url }], branded: false, traffic: 0 },
      // An ad alone is no organic ranking.
      { phrase: 'Stauden Angebot', paid: [{ position: 2, url: 'https://' + domain + '/aktion' }] },
      { phrase: 'Stauden im Winter', organic: [] },
    ],
  })
  await ok(
    await owner.call('documents/save', {
      id: crypto.randomUUID(),
      title: 'Import ' + snapshot.date,
      body: snapshot,
      version: null,
      maximumCents: 0,
    }),
  )
  const writes: string[] = []
  page.on('request', (req) => {
    if (/\/keywords\/|\/documents\/(save|quote-market|buy-market)$/.test(req.url()))
      writes.push(req.url())
  })
  await page.goto(
    site.origin + '/#/domain?site=' + site.fixture.a + '&term=' + domain + '&zeit=180&doTab=rankings',
  )
  const table = page.getByRole('table', { name: 'Alle rankenden Keywords' })
  // The keyword and the label of its selection box carry the phrase.
  await table.getByText('Stauden kaufen', { exact: true }).first().waitFor()
  await table.getByText('Stauden pflegen', { exact: true }).first().waitFor()
  assert.equal(await table.getByText('Stauden Angebot', { exact: true }).count(), 0)
  assert.equal(await table.getByText('Stauden im Winter', { exact: true }).count(), 0)
  await visible('Rankingverteilung')
  await screens('domain-overview-imported')
  assert.deepEqual(writes, [])
  p.clean()
})
