import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MarketLinks, type MarketLink } from '@crawlfoundry/contracts/documents'
import { affectedTargets, auditCoverage, httpState } from '../../apps/web/src/backlinks-audit.ts'
import {
  authorityScales,
  compareLinks,
  evidence,
  pairCount,
  profile,
} from '../../apps/web/src/backlinks-analysis.ts'
import { groupLinks, linkFilter, linksFor } from '../../apps/web/src/backlinks-data.ts'

const target = { host: 'shop.example', path: '' }
const link: MarketLink = {
  from: 'https://redaktion.wordpress.com/tipp',
  to: 'https://shop.example/garten/',
  anchor: null,
  follow: null,
  first: null,
  lost: null,
}
const previous = MarketLinks.parse({
  kind: 'marketLinks',
  domain: target.host,
  date: '2026-03-19',
  partial: false,
  market: { market: 'DE', language: 'de', device: 'mobile', engine: 'google', location: 'Berlin' },
  source: 'Linkarchiv',
  sourceVersion: '2',
  origin: 'snapshot',
  links: [link, { ...link, from: 'https://tipps.example/alt' }],
})
const current = MarketLinks.parse({
  ...previous,
  date: '2026-03-25',
  links: [
    {
      ...link,
      anchor: 'Garten',
      follow: true,
      status: 200,
      authority: { name: 'Wert', value: 0, max: 100 },
    },
    {
      ...link,
      from: 'https://tipps.example/neu',
      status: 404,
      platform: 'Blog',
      authority: { name: 'Wert', value: 75, max: 100 },
    },
  ],
})

await test('import comparisons require matching source, version, domain, origin and market plus complete coverage', () => {
  const result = compareLinks(current, previous, target, '7')
  assert.deepEqual(
    result?.changes?.added.map((row) => row.from),
    ['https://tipps.example/neu'],
  )
  assert.deepEqual(
    result?.changes?.removed.map((row) => row.from),
    ['https://tipps.example/alt'],
  )
  assert.equal(result?.changes?.added[0]?.lost, null)
  const variants: Partial<MarketLinks>[] = [
    { domain: 'elsewhere.example' },
    { date: current.date },
    { date: '2026-03-18' },
    { origin: 'history' },
    { source: 'Anderer Index' },
    { sourceVersion: '1' },
    { sourceVersion: undefined },
    { partial: true },
    { market: { ...previous.market, device: 'desktop' } },
    { market: { ...previous.market, language: 'en' } },
    { market: { ...previous.market, market: 'AT' } },
    { market: { ...previous.market, location: null } },
    { market: { ...previous.market, location: 'München' } },
  ]
  for (const patch of variants) {
    assert.equal(
      compareLinks(current, { ...previous, ...patch }, target, '7'),
      undefined,
      JSON.stringify(patch),
    )
  }
  assert.equal(compareLinks({ ...current, partial: true }, previous, target, '7'), undefined)
  assert.equal(
    compareLinks(
      current,
      { kind: 'links', domain: previous.domain, date: previous.date, links: [link], partial: false },
      target,
      '7',
    ),
    undefined,
  )
  const empty = MarketLinks.parse({ ...current, total: 0, links: [] })
  assert.equal(compareLinks(empty, previous, target, '7')?.changes?.removed.length, 2)
})

await test('target evidence stays on each individual observation, including unknowns and conflicting URLs', () => {
  const list = MarketLinks.parse({
    ...current,
    links: [
      ...current.links,
      { ...link, from: 'https://nachrichten.example/bericht' },
      { ...link, from: 'https://news.example/bericht', status: 103 },
      { ...link, from: 'https://news.example/alt', status: 410, lost: current.date },
      { ...link, from: 'https://shop.example/intern', status: 404 },
    ],
  })
  const rows = linksFor(list, target, '30')
  assert.equal(rows.length, 5)
  assert.deepEqual(auditCoverage(rows), {
    counts: { broken: 1, error: 0, ok: 1, redirect: 0, unmeasured: 2 },
    total: 4,
    measured: 2,
  })
  assert.equal(httpState(410), 'broken')
  assert.equal(httpState(403), 'error')
  assert.equal(httpState(503), 'error')
  assert.equal(httpState(302), 'redirect')
  assert.deepEqual(
    groupLinks(rows, 'platform').map(({ key }) => key),
    ['', 'Blog'],
  )
  assert.equal(linkFilter(rows, 'all', 'any', 'blog')[0]?.imported?.status, 404)
})

await test('repair priorities count exact affected pages, keep mixed results and exclude lost or internal links', () => {
  const second = 'https://shop.example/garten'
  const rows = linksFor(
    MarketLinks.parse({
      ...current,
      partial: true,
      total: 100,
      links: [
        ...current.links,
        { ...link, from: 'https://tipps.example/neu', anchor: 'Noch ein Link', status: 410 },
        { ...link, from: 'https://andere.example/', status: 103 },
        { ...link, to: second, status: 404 },
        { ...link, from: 'https://tipps.example/neu', to: second, status: 410 },
        { ...link, from: 'https://weg.example/', to: second, status: 200, lost: current.date },
        { ...link, from: 'https://shop.example/intern', to: second, status: 404 },
      ],
    }),
    target,
    '30',
  )
  assert.deepEqual(affectedTargets(rows), [
    { url: second, affected: 2, total: 2, sources: 2, mixed: false },
    { url: link.to, affected: 2, total: 4, sources: 1, mixed: true },
  ])
  const one = evidence(rows, target.host, { kind: 'destination', value: link.to })
  assert.deepEqual(
    one.map((row) => row.imported?.status),
    [200, 404, 410, 103],
  )
  const from = evidence(rows, target.host, { kind: 'from', value: 'https://tipps.example/neu' })
  assert.equal(from.length, 3)
  assert.equal(pairCount(from), 2)
})

await test('a new source and target pair retains all its recorded texts and attributes', () => {
  const added = { ...link, from: 'https://neu.example/news' }
  const list = MarketLinks.parse({
    ...current,
    links: [...previous.links, added, { ...added, anchor: 'Blumen', follow: false }],
  })
  const changes = compareLinks(list, previous, target, '7')?.changes
  assert.ok(changes)
  assert.equal(pairCount(changes.added), 1)
  assert.deepEqual(
    changes.added.map((row) => row.anchor),
    [null, 'Blumen'],
  )
  assert.deepEqual(changes.removed, [])
})

await test('only dated losses strictly above two thirds of their own scale qualify for review', () => {
  const loss = (value: number, max: number) => ({
    ...link,
    lost: current.date,
    authority: { name: 'Wert', value, max },
  })
  const rows = linksFor(
    MarketLinks.parse({
      ...current,
      links: [
        ...current.links,
        loss(2, 3),
        loss(67, 100),
        loss(8, 10),
        loss(0, 100),
        { ...link, lost: current.date },
        { ...loss(90, 100), lost: '2026-03-10' },
      ],
    }),
    target,
    '7',
  )
  const high = evidence(rows, target.host, { kind: 'highLoss' })
  assert.deepEqual(
    high.map((row) => row.imported?.authority?.value),
    [67, 8],
  )
})

await test('authority keeps real zero scores and separate scales without substituting missing measurements', () => {
  const rows = linksFor(
    MarketLinks.parse({
      ...current,
      links: [
        ...current.links,
        { ...link, from: 'https://abc.example/', authority: { name: 'Wert', value: 1, max: 10 } },
        { ...link, from: 'https://def.example/', authority: { name: 'Vertrauen', value: 5, max: 100 } },
        { ...link, from: 'https://ghi.example/' },
        {
          ...link,
          from: 'https://jkl.example/',
          lost: current.date,
          authority: { name: 'Wert', value: 100, max: 100 },
        },
      ],
    }),
    target,
    '30',
  )
  assert.deepEqual(authorityScales(rows), [
    { name: 'Wert', max: 100, low: 0, high: 75, count: 2 },
    { name: 'Vertrauen', max: 100, low: 5, high: 5, count: 1 },
    { name: 'Wert', max: 10, low: 1, high: 1, count: 1 },
  ])
  assert.equal(linkFilter(rows, 'active', 'any', 'vertrauen').length, 1)
  const filtered = evidence(rows, target.host, { kind: 'authority', name: 'Wert', max: 100 })
  assert.deepEqual(
    linkFilter(filtered, 'active', 'any', '').map((row) => row.imported?.authority?.value),
    [0, 75],
  )
})

await test('catalog event window preserves older active links but excludes earlier first and lost events', () => {
  const list = MarketLinks.parse({
    ...current,
    links: [
      { ...link, first: '2026-03-20' },
      { ...link, from: 'https://abc.example/', lost: '2026-03-20' },
      { ...link, from: 'https://def.example/', first: '2026-03-21' },
    ],
  })
  const start = '2026-03-21'
  const rows = linksFor(list, target, '7', start)
  assert.deepEqual(
    rows.map((row) => row.status),
    ['active', 'new'],
  )
  assert.deepEqual(profile(rows, target.host, list.date, '7', start).months, [
    { month: start, first: 1, lost: 0 },
  ])
})
