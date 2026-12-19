// Every module of the domain overview ends in one clear state and every figure
// answers its finest series for a period (docs/domain-profile.md).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  moduleState,
  pickTrend,
  type MetricDays,
  type OrderState,
  type SavedCopy,
} from '../../packages/core/src/domain-profile-states.ts'

const now = Date.parse('2026-12-19T12:00:00Z')
const today = '2026-12-19'
const minute = 60000
const copy = (day: string, at: number, partial = false): SavedCopy => ({
  day,
  fetchedAt: at,
  partial,
  rows: 59,
  total: 59,
})
const order = (patch: Partial<OrderState>): OrderState => ({
  state: 'queued',
  failure: null,
  createdAt: now - minute,
  acceptedAt: now - minute,
  expiresAt: now + 10 * minute,
  sentAt: null,
  settledAt: null,
  ...patch,
})

await test('a module is missing, running, ready or failed with a reason, never open forever', () => {
  assert.equal(moduleState('anchors', true, undefined, undefined, today, now).state, 'missing')
  const running = moduleState('anchors', true, undefined, order({}), today, now)
  assert.deepEqual([running.state, running.reason], ['running', null])
  const sent = order({ state: 'checking', sentAt: now - 5 * minute })
  assert.equal(moduleState('anchors', true, undefined, sent, today, now).state, 'running')
  // An unsent order past its claim deadline and one lease fails as stalled.
  const stale = order({
    createdAt: now - 30 * minute,
    acceptedAt: now - 30 * minute,
    expiresAt: now - 2 * minute,
  })
  assert.deepEqual(
    (({ state, reason }) => [state, reason])(moduleState('anchors', true, undefined, stale, today, now)),
    ['failed', 'stalled'],
  )
  // A sent order still checked a day later fails too.
  const late = order({
    state: 'checking',
    createdAt: now - 26 * 3600000,
    acceptedAt: now - 26 * 3600000,
    sentAt: now - 25 * 3600000,
  })
  assert.equal(moduleState('anchors', true, undefined, late, today, now).reason, 'stalled')
  const unresolved = order({ state: 'unresolved', settledAt: now })
  assert.equal(moduleState('anchors', true, undefined, unresolved, today, now).reason, 'unconfirmed')
  const refused = order({ state: 'failed', failure: 'busy', settledAt: now })
  assert.deepEqual(
    (({ state, reason }) => [state, reason])(
      moduleState('linkDays', true, undefined, refused, today, now),
    ),
    ['failed', 'busy'],
  )
  const odd = order({ state: 'failed', failure: 'something else', settledAt: now })
  assert.equal(moduleState('linkDays', true, undefined, odd, today, now).reason, 'unknown')
})

await test('a partial copy is ready and an older failure does not hide it', () => {
  const partial = copy(today, now, true)
  const ready = moduleState('anchors', true, partial, undefined, today, now)
  assert.deepEqual([ready.state, ready.fresh], ['ready', true])
  const before = order({
    state: 'failed',
    failure: 'balance',
    createdAt: now - 10 * minute,
    settledAt: now - 9 * minute,
  })
  assert.equal(moduleState('anchors', true, partial, before, today, now).state, 'ready')
  // A failure after the copy names itself while the copy stays usable.
  const after = order({
    state: 'failed',
    failure: 'rates',
    createdAt: now + minute,
    settledAt: now + minute,
  })
  const failed = moduleState('anchors', true, partial, after, today, now)
  assert.deepEqual([failed.state, failed.reason, failed.fresh], ['failed', 'rates', true])
  // A complete order leaves the copy ready.
  assert.equal(
    moduleState('anchors', true, partial, order({ state: 'complete' }), today, now).state,
    'ready',
  )
})

const days = (entries: Record<string, Record<string, number>>): MetricDays => {
  const map: MetricDays = new Map()
  for (const [metric, values] of Object.entries(entries))
    map.set(metric, new Map(Object.entries(values)))
  return map
}

await test('a figure answers its finest series and marks a period shorter than every series', () => {
  const values = days({
    'linkDays.domains': { '2026-12-15': 110, '2026-12-17': 112, '2026-12-18': 114 },
    'linkHistory.domains': { '2026-10-01': 100, '2026-11-01': 105, '2026-12-01': 113 },
    'history.organic.keywords': { '2026-09-01': 70, '2026-10-01': 76, '2026-11-01': 84 },
  })
  const week = pickTrend('domains', values, '2026-12-12', '2026-12-18')
  assert.deepEqual([week.granularity, week.coarse, week.points.length], ['day', false, 3])
  assert.deepEqual(week.change && [week.change.delta, week.change.from.day], [4, '2026-12-15'])
  // Seven days without a daily series: the last two months, coarse, no stretched axis.
  const keywords = pickTrend('keywords', values, '2026-12-12', '2026-12-18')
  assert.deepEqual(
    [keywords.granularity, keywords.coarse, keywords.points.map((p) => p.day)],
    ['month', true, ['2026-10-01', '2026-11-01']],
  )
  // A longer period reads the months that overlap it.
  const quarter = pickTrend('keywords', values, '2026-09-20', '2026-12-18')
  assert.deepEqual([quarter.granularity, quarter.coarse, quarter.points.length], ['month', false, 3])
  // Sums need every part of a day and nothing known answers empty.
  const top3 = pickTrend(
    'top3',
    days({ 'organic.pos1': { [today]: 3 }, 'organic.pos2_3': { [today]: 5 } }),
    '2026-12-01',
    today,
  )
  assert.deepEqual(
    [top3.granularity, top3.points, top3.change],
    ['fetch', [{ day: today, value: 8 }], null],
  )
  assert.deepEqual(pickTrend('lostLinks', values, '2026-12-01', today).points, [])
})
