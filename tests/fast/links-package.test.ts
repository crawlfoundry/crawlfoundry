import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MarketLinks, type MarketLink } from '@crawlfoundry/contracts/documents'
import { compareLinks, evidence, profile } from '../../apps/web/src/backlinks-analysis.ts'
import { groupLinks, linksFor, reportStart } from '../../apps/web/src/backlinks-data.ts'

const target = { host: 'shop.example', path: '' }
const link: MarketLink = {
  from: 'https://guide.example/old',
  to: 'https://shop.example/roses',
  anchor: 'Roses',
  follow: true,
  first: null,
  lost: null,
}
const previous = MarketLinks.parse({
  kind: 'marketLinks',
  domain: target.host,
  date: '2026-03-20',
  partial: false,
  market: { market: 'DE', language: 'de', device: 'mobile', engine: 'google', location: 'Berlin' },
  source: 'Index',
  sourceVersion: '1',
  origin: 'snapshot',
  links: [link, { ...link, from: 'https://archive.example/old' }],
})
const current = MarketLinks.parse({
  ...previous,
  date: '2026-03-24',
  links: [
    { ...link, from: 'https://guide.example/new', first: '2026-03-19' },
    { ...link, from: 'https://news.example/1', first: '2026-03-20' },
    { ...link, from: 'https://news.example/2', anchor: null },
    { ...link, from: 'https://archive.example/old', first: '2026-03-21', lost: '2026-03-22' },
    { ...link, from: 'https://blog.news.example/1', anchor: 'More Roses', lost: '2026-03-24' },
    { ...link, from: 'https://press.shop.example/news' },
  ],
})
const start = reportStart(current, '7', new Date('2026-03-26T23:59:59Z'))

await test('referrer changes count a domain once, preserve all observations and ignore a moved page on a retained host', () => {
  const changes = compareLinks(current, previous, target, '7', start, 'domain')?.changes
  assert.ok(changes)
  assert.deepEqual(
    groupLinks(changes.added, 'domain').map((group) => [group.key, group.active]),
    [['news.example', 2]],
  )
  assert.deepEqual(
    changes.removed.map((row) => [row.from, row.lost, row.imported?.date]),
    [['https://archive.example/old', null, previous.date]],
  )
  assert.equal(compareLinks(current, previous, target, '7', start)?.changes?.added.length, 3)
  for (const patch of [
    { partial: true },
    { delivery: 'library' as const },
    { sourceVersion: '2' },
    { date: '2026-03-19' },
    { market: { ...previous.market, device: 'desktop' as const } },
  ])
    assert.equal(
      compareLinks(current, { ...previous, ...patch }, target, '7', start, 'domain'),
      undefined,
    )
})

await test('import activity and exact evidence respect the header window, missing text, host boundaries and overlapping events', () => {
  assert.equal(start, '2026-03-20')
  const rows = linksFor(current, target, '7', start)
  const activity = profile(rows, current.domain, current.date, '7', start)
  assert.equal(activity.first, 2)
  assert.equal(activity.lost, 2)
  assert.equal(evidence(rows, current.domain, { kind: 'domain', value: 'news.example' }).length, 2)
  assert.equal(evidence(rows, current.domain, { kind: 'text', value: 'Roses' }).length, 3)
  assert.equal(
    evidence(rows, current.domain, { kind: 'text', value: null })[0]?.from,
    'https://news.example/2',
  )
  assert.equal(
    reportStart(
      { kind: 'links', domain: current.domain, date: current.date, partial: false, links: [link] },
      '7',
    ),
    '2026-03-18',
  )
})
