import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

const day = 86400000
const date = (days: number) => new Date(Date.now() - days * day).toISOString().slice(0, 10)
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }

await test('domain history lists a changed keyword set apart from confirmed gains and losses', async () => {
  await using p = await product()
  const { site, page, visible, click, screens } = p
  const owner = await featureClient(site, 'owner')
  const domain = 'garten.example'
  const hit = (position: number, slug: string) => [{ position, url: 'https://' + domain + '/' + slug }]
  // Like a purchased export, each list carries only the domain's own result.
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain,
    market,
    date: date(0),
    origin: 'history',
    source: 'Datei A',
    sourceVersion: '1',
    depth: 20,
    partial: false,
    rows: [
      { phrase: 'Rosen', organic: hit(3, 'rosen') },
      { phrase: 'Hochbeet', organic: hit(7, 'beet') },
      { phrase: 'Wiese', organic: [] },
      { phrase: 'Angebot', paid: hit(1, 'ad') },
    ],
  })
  async function save(body: DomainSnapshot) {
    const id = randomUUID()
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
  const older = await save({
    ...snapshot,
    date: date(40),
    rows: [
      { phrase: 'ROSEN', organic: hit(5, 'rosen') },
      ...Array.from({ length: 25 }, (_, i) => ({
        phrase: 'Alt ' + String(i + 1).padStart(2, '0'),
        organic: hit(4, 'alt'),
      })),
    ],
  })
  const partial = await save({
    ...snapshot,
    date: date(5),
    partial: true,
    total: 30,
    rows: [{ phrase: 'Zwischenstand', organic: hit(2, 'zwischen') }],
  })
  const current = await save(snapshot)
  const reads = new Set<string>()
  const writes: string[] = []
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname
    if (path.includes('/documents/domainSnapshot/')) reads.add(path.split('/').at(-1) ?? '')
    if (/\/(keywords\/|documents\/(save|remove|take-market))/.test(path)) writes.push(path)
  })
  await page.goto(
    site.origin +
      '/#/domain?site=' +
      site.fixture.a +
      '&term=' +
      domain +
      '&zeit=180&marketDoc=' +
      current,
  )
  await page
    .getByRole('navigation', { name: 'Domain-Übersicht' })
    .getByRole('button', { name: 'Verlauf', exact: true })
    .click()
  await visible('3 von 3 Messständen der Reihe')
  await visible('Bilanz 0')
  const latest = page.locator('.do-history-point').first()
  // Confirmed movements keep their criteria. Only Rosen is paired.
  assert.equal(await latest.getByRole('button', { name: 'Neu · 0' }).isDisabled(), true)
  assert.equal(await latest.getByRole('button', { name: 'Verloren · 0' }).isDisabled(), true)
  const selection = page.locator('.do-selection')
  assert.equal(await selection.count(), 1)
  await selection.getByText('Geänderte Keyword-Auswahl · 2 nur aktuell · 25 nur vorher').click()
  await selection.getByText(/keine nachgewiesenen Rankinggewinne/).waitFor()
  const now = selection.getByRole('group', { name: /^Nur im aktuellen Stand vom .+ · 2$/ })
  assert.deepEqual(await now.getByRole('listitem').allInnerTexts(), [
    'Hochbeet · Platz 7',
    'Wiese · Kein Treffer bis Platz 20',
  ])
  const before = selection.getByRole('group', { name: /^Nur im vorherigen Stand vom .+ · 25$/ })
  assert.equal(await before.getByRole('listitem').count(), 10)
  await before.getByText('Seite 1 von 3').waitFor()
  await before.getByText('Alt 01', { exact: true }).waitFor()
  await screens('domain-keyword-set')
  await before.getByRole('button', { name: 'Weiter' }).click()
  await before.getByText('Alt 11', { exact: true }).waitFor()
  assert.equal(await before.getByText('Alt 01', { exact: true }).count(), 0)
  assert.doesNotMatch(await selection.innerText(), /Angebot|Rosen|Zwischenstand/)
  assert.deepEqual(reads, new Set([older, partial, current]))
  await click('Sprache wechseln · EN')
  await visible('Changed keyword set · 2 current only · 25 previous only')
  assert.deepEqual(writes, [])
  p.clean()
})
