import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { backlinkReport, filterDomains } from '@crawlfoundry/contracts/backlink-check'
import { BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { dayMs, readView, type Read } from '../../packages/core/src/backlinks-analysis.ts'
import { readTable } from '../../packages/core/src/backlinks.ts'

const workspaceId = WorkspaceId.parse('10000000-0000-4000-8000-000000000001')
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const domain = 'garten.example'
const now = '2026-12-24'
const earlier = '2026-11-09'
const day = (from: string, days: number) =>
  new Date(Date.parse(from) + days * dayMs).toISOString().slice(0, 10)

const saved = <T>(date: string, report: T) => ({ date, partial: false, total: undefined, report })
const totals = (date: string, domains: number) =>
  saved(date, {
    type: 'linkTotals' as const,
    rows: [{ links: domains * 4, rank: 412, domains, nofollow: 40, broken: 4, spam: 18, ips: domains }],
  })
const referrers = (date: string, ranks: Record<string, number>) =>
  saved(date, {
    type: 'referrers' as const,
    rows: Object.entries(ranks).map(([name, rank]) => ({
      domain: name + '.example',
      links: 3,
      rank,
      first: '2025-01-01',
    })),
  })
const anchors = (date: string) =>
  saved(date, { type: 'anchors' as const, rows: [{ anchor: 'Rosen', links: 9, domains: 3 }] })

const before = { a: 710, b: 600, c: 590, d: 450, e: 120, weg: 800, mittel: 450 }
const today = { a: 710, b: 600, c: 590, d: 450, e: 120 }
// Fast growth up to the earlier check, slow growth since then.
const course = saved(now, {
  type: 'linkDays' as const,
  rows: Array.from({ length: 120 }, (_, i) => {
    const date = day(now, i - 120)
    return { date, links: 400, domains: date < earlier ? 100 + i : 176, rank: 400 }
  }),
})
const empty: Read['data'] = {
  reports: {
    linkTotals: [],
    anchors: [],
    referrers: [],
    linkPages: [],
    linkHistory: [],
    linkDays: [],
    linkChanges: [],
  },
  links: [],
  lost: [],
  selected: [],
}
const data = (reports: Partial<Read['data']['reports']> = {}): Read['data'] => ({
  ...empty,
  reports: {
    ...empty.reports,
    linkTotals: [totals(now, 176), totals(earlier, 170)],
    referrers: [referrers(now, today), referrers(earlier, before)],
    anchors: [anchors(now), anchors(earlier)],
    linkDays: [course],
    ...reports,
  },
})
const read = (at: string, from = data()): Read => ({
  domain,
  own: true,
  at,
  window: windowEnding(Date.parse(at) - dayMs, 30),
  data: from,
})
const view = (at: string, from?: Read['data']) => readView(read(at, from), market, workspaceId)
const table = (filter: string, from?: Read['data']) =>
  readTable({
    ...read(now, from),
    workspaceId,
    query: BacklinkTableQuery.parse({ domain, span: 30, table: 'domains', filter }),
  })

await test('the change of the link strength is the difference of the two checks it compares', () => {
  const [last, first] = [view(now).score, view(earlier).score]
  assert.ok(last && first)
  assert.equal(last.total, 63)
  assert.notEqual(last.parts.momentum, first.parts.momentum)
  assert.equal(last.change, last.total - first.total)
})

await test('checks with different known figures show no change', () => {
  for (const partial of [
    { referrers: [referrers(now, today)] },
    { anchors: [anchors(now)] },
    { linkDays: [saved(now, { ...course.report, rows: course.report.rows.slice(-30) })] },
  ]) {
    const { score } = view(now, data(partial))
    assert.equal(score?.total, 63)
    assert.equal(score?.change, null)
  }
})

await test('strong means an authority of 60 or more in the card, its list and the lost domains', () => {
  const { authority, steps } = view(now)
  // The card counts the four bars from 60 on as strong.
  const counted = authority?.buckets.slice(6).reduce((sum, count) => sum + count, 0)
  const strong = table('strong')
  assert.ok(strong.table === 'domains')
  // The lost domain with an authority of 80 is not part of the card.
  assert.deepEqual(
    strong.rows.map((row) => row.domain),
    ['a.example', 'b.example'],
  )
  assert.equal(counted, 2)
  assert.equal(strong.counts.strong, counted)
  assert.deepEqual(
    steps.find((step) => step.id === 'lost'),
    { id: 'lost', count: 2, detail: 1 },
  )
})

await test('the free check lists strong domains from 60 and rates them as before', () => {
  const report = backlinkReport({
    domain,
    date: now,
    totals: { links: 9, rank: 312, domains: 5 },
    referrers: { total: 5, rows: referrers(now, today).report.rows },
  })
  assert.deepEqual(
    filterDomains(report.domains, 'strong').map((row) => row.domain),
    ['a.example', 'b.example'],
  )
  assert.deepEqual([report.strength.strong, report.strength.rating], [4, 'medium'])
})
