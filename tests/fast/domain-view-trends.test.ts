import assert from 'node:assert/strict'
import { test } from 'node:test'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import { moduleState, pickTrend } from '../../packages/core/src/domain-profile-states.ts'
import { kpis, readDocs, trendPlaceholder, withTrends } from '../../apps/web/src/domain-view-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

const domain = 'shop.example'
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const today = '2026-12-21'
const kind = 'domainReport'
const document = (report: object) => ({
  id: 'saved',
  kind,
  body: {
    kind,
    domain,
    market,
    date: today,
    delivery: 'purchase',
    source: 'Test',
    partial: false,
    report,
  },
})
const totals = document({ type: 'totals', rows: [{ organic: { traffic: 120 } }] })
const history = document({
  type: 'history',
  rows: [
    { month: '2026-08-01', organic: { traffic: 30 } },
    { month: '2026-09-01', organic: { traffic: 40 } },
    { month: '2026-10-01', organic: { traffic: 10, keywords: 55 } },
    { month: '2026-11-01', organic: { traffic: 0 } },
  ],
})
const figures = (span: number, docs = [totals, history]) =>
  kpis(readDocs(docs, domain, market), span, periodWindow(span, Date.parse(today)).current.from)

await test('one fetch cannot erase the saved months or become a monthly reading', () => {
  const single = pickTrend(
    'traffic',
    new Map([['organic.traffic', new Map([[today, 120]])]]),
    '2026-09-22',
    today,
  )
  const [traffic, keywords] = withTrends(figures(90), new Map([['traffic', single]]))
  assert.ok(traffic)
  assert.deepEqual(traffic.series, [
    { day: '2026-09-01', value: 40 },
    { day: '2026-10-01', value: 10 },
    { day: '2026-11-01', value: 0 },
  ])
  assert.deepEqual(
    [traffic.value, traffic.delta, traffic.grain, traffic.coarse],
    [120, -40, 'month', false],
  )
  assert.deepEqual(keywords?.series, [{ day: '2026-10-01', value: 55 }])
  assert.equal(keywords?.delta, null)
  const [week] = figures(7)
  assert.equal(week?.coarse, true)
  assert.deepEqual(week?.series, traffic.series.slice(-2))
})

await test('a complete profile trend still wins, without drawing a stale failure', () => {
  const months = new Map([
    ['2026-10-01', 12],
    ['2026-11-01', 15],
  ])
  const trend = pickTrend('traffic', new Map([['history.organic.traffic', months]]), '2026-10-10', today)
  const [traffic] = withTrends(figures(90), new Map([['traffic', trend]]))
  assert.ok(traffic)
  assert.deepEqual(traffic.series, trend.points)
  assert.equal(traffic.delta, 3)
  assert.equal(
    trendPlaceholder(traffic, [{ module: 'history', state: 'failed', reason: 'unreadable' }]),
    null,
  )
})

await test('a missing curve reports only the matching history order, never a made-up month', () => {
  const [traffic] = figures(90, [totals])
  assert.ok(traffic)
  assert.deepEqual(traffic.series, [])
  const at = Date.parse(today)
  const order = {
    state: 'failed',
    failure: 'unreadable',
    charged: 0,
    createdAt: at,
    acceptedAt: at,
    sentAt: at,
    settledAt: at,
    expiresAt: at + 1000,
  }
  const status = moduleState('history', true, undefined, order, today, at)
  assert.equal(trendPlaceholder(traffic, [{ module: 'history', ...status }]), 'dvReasonUnreadable')
  assert.equal(
    trendPlaceholder(traffic, [{ module: 'history', state: 'running', reason: null }]),
    'dvRunningShort',
  )
  assert.equal(
    trendPlaceholder(traffic, [{ module: 'linkHistory', state: 'failed', reason: 'unreadable' }]),
    'dvNoData',
  )
  const [, keywords] = figures(90)
  assert.ok(keywords)
  const newer = { day: today, fetchedAt: at + 1, partial: false, rows: 1, total: 1 }
  const recovered = moduleState('history', true, newer, order, today, at + 2)
  assert.equal(recovered.state, 'ready')
  assert.equal(trendPlaceholder(keywords, [{ module: 'history', ...recovered }]), 'dvNoSeries')
})

await test('a failed delivery and a zero platform debit do not rule out an external invoice', () => {
  for (const locale of ['de', 'en'] as const) {
    const t = translator(locale)
    assert.match(t('dvNoPlatformCharge'), /separat/)
    assert.match(t('dvReasonUnreadable'), /Kosten|cost/)
    for (const reason of [
      'dvReasonRejected',
      'dvReasonUnreadable',
      'dvReasonOversized',
      'dvReasonLate',
      'dvReasonStalled',
      'dvReasonUnknown',
    ] as const)
      assert.doesNotMatch(t(reason), /nichts .*berechnet|nothing .*charged/i)
  }
})

await test('daily link counts do not remove monthly authority when daily ranks are absent', () => {
  const link = (report: object) => ({
    id: 'saved',
    kind: 'linkReport',
    body: { ...document(report).body, kind: 'linkReport' },
  })
  const docs = readDocs(
    [
      link({
        type: 'linkDays',
        rows: [
          { date: '2026-12-19', links: 17 },
          { date: '2026-12-20', links: 19 },
        ],
      }),
      link({
        type: 'linkHistory',
        rows: [
          { date: '2026-10-31', rank: 250, links: 10 },
          { date: '2026-11-30', rank: 0, links: 15 },
        ],
      }),
    ],
    domain,
    market,
  )
  const [, , , authority, domains, links] = kpis(docs, 90, '2026-09-22')
  assert.deepEqual([authority?.grain, authority?.delta, authority?.series.length], ['month', -25, 2])
  assert.deepEqual([links?.grain, links?.delta, links?.series.length], ['day', 2, 2])
  assert.ok(domains)
  assert.equal(
    trendPlaceholder(domains, [{ module: 'linkHistory', state: 'cancelled', reason: null }]),
    'cancelled',
  )
})
