import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentId,
  AgentsView,
  impactOnce,
  type StoredBrief,
  type WorkBrief,
} from '@crawlfoundry/contracts/agents'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { intervals } from '@crawlfoundry/contracts/periods'
import { ImpactQuery } from '@crawlfoundry/contracts/task-work'
import type { z } from 'zod'
import { agents } from '@crawlfoundry/database'
import { agentRows, nextStartAt } from '../../packages/core/src/agents.ts'
import { impactReport, impactView, searchImpact } from '../../packages/core/src/agent-impact.ts'
import { briefSummary, lane, requester } from '../../packages/core/src/tasks.ts'
import { impactGaps } from '@crawlfoundry/core/capabilities/actions'
import { knowledge, readerTools } from '../../apps/server/src/reader-tools.ts'
import { writerTools } from '../../apps/server/src/writer-tools.ts'

const day = 86_400_000
const now = Date.UTC(2026, 11, 19, 10)
const iso = (at: number) => new Date(at).toISOString().slice(0, 10)

function report(
  days: number,
  clicks: (i: number) => number,
  end = Date.UTC(2026, 11, 16),
): GoogleReport {
  const rows = Array.from({ length: days }, (_, i) => ({
    date: iso(end - (days - 1 - i) * day),
    clicks: clicks(i),
    impressions: 1000,
    position: 10,
  }))
  const size = days > 30 ? days / 2 : days
  const current = rows.slice(-size)
  const previous = rows.slice(0, -size)
  const series = (list: typeof rows) => ({
    period: { from: list[0]?.date ?? iso(end), to: list.at(-1)?.date ?? iso(end) },
    values: { clicks: 0, impressions: 0, position: null },
    days: list,
  })
  return {
    kind: 'search',
    current: series(current),
    previous: previous.length ? series(previous) : null,
    groups: {},
    partial: false,
  }
}

await test('the two delivered parts of a 30-day report use their direct totals', () => {
  const data = report(60, () => 10, Date.UTC(2026, 11, 26))
  assert.ok(data.previous)
  data.totals = 'direct'
  data.current.availableTo = '2026-12-23'
  data.previous.availableTo = '2026-11-23'
  data.current.days.splice(27)
  data.previous.days.splice(27)
  data.current.values = { clicks: 500, impressions: 10000, position: 6 }
  data.previous.values = { clicks: 400, impressions: 8000, position: 7 }
  const { period, previousPeriod, search } = searchImpact(data, now)
  assert.deepEqual(period, { from: '2026-11-27', to: '2026-12-23' })
  assert.deepEqual(previousPeriod, { from: '2026-10-28', to: '2026-11-23' })
  assert.ok(search)
  assert.deepEqual(
    Object.values(search).map((k) => [k.current, k.previous]),
    [
      [500, 400],
      [10000, 8000],
      [0.05, 0.05],
      [6, 7],
    ],
  )
  assert.equal(search.clicks.series.length, 27)
  assert.deepEqual(search.clicks.series.at(-1), { day: '2026-12-23', current: 10, previous: 10 })
  delete data.totals
  const legacy = searchImpact(data, now)
  assert.equal(legacy.search?.clicks.current, 270)
  assert.equal(legacy.search?.clicks.previous, 270)
  data.totals = 'direct'
  data.previous.availableTo = '2026-11-22'
  const unequal = searchImpact(data, now)
  assert.equal(unequal.previousPeriod, null)
  assert.equal(unequal.search?.clicks.previous, null)
  assert.equal(unequal.search?.clicks.series[0]?.previous, null)
})

await test('older search reports sum complete delivered days without a direct total', () => {
  const { period, search } = searchImpact(
    report(56, (i) => (i >= 28 ? 20 : 10)),
    now,
  )
  assert.deepEqual(period, { from: '2026-11-19', to: '2026-12-16' })
  assert.ok(search)
  assert.equal(search.clicks.current, 28 * 20)
  assert.equal(search.clicks.previous, 28 * 10)
  // Click rate is a share, the page shows the change in percentage points.
  assert.equal(search.ctr.current, 0.02)
  assert.equal(search.ctr.previous, 0.01)
  assert.equal(search.position.current, 10)
  assert.equal(search.clicks.series.length, 28)
  assert.deepEqual(search.clicks.series[0], { day: '2026-11-19', current: 20, previous: 10 })
  assert.equal(searchImpact(null, now).search, null)
})

await test('impact preserves measured zeroes and gaps without comparing incomplete 28-day sums', () => {
  const data = report(56, () => 10)
  const last = data.current.days.at(-1)
  assert.ok(last && data.previous)
  Object.assign(last, { clicks: 0, impressions: 0, position: null })
  const full = searchImpact(data, now).search
  assert.equal(full?.clicks.current, 270)
  assert.equal(full?.clicks.series.at(-1)?.current, 0)
  assert.equal(full?.position.current, 10)
  assert.equal(full?.ctr.series.at(-1)?.current, null)

  // Two observations for one date cannot replace a missing day.
  data.current.days.push(last)
  const duplicate = searchImpact(data, now).search
  assert.equal(duplicate?.clicks.current, null)
  assert.equal(duplicate?.clicks.series.at(-1)?.current, null)
  assert.equal(duplicate?.clicks.previous, 280)
  data.current.days.pop()

  const missing = data.previous.days.splice(-3, 1)
  const gap = searchImpact(data, now).search
  assert.equal(gap?.clicks.current, 270)
  assert.equal(gap?.clicks.previous, null)
  assert.equal(gap?.clicks.series.at(-3)?.previous, null)
  assert.equal(gap?.clicks.series.at(-4)?.previous, 10)
  data.previous.days.push(...missing)
  data.unavailable = ['previous']
  assert.equal(searchImpact(data, now).search?.clicks.previous, null)
  data.unavailable = ['query']
  assert.equal(searchImpact(data, now).search?.clicks.previous, 280)
  data.unavailable = ['date']
  assert.equal(searchImpact(data, now).search?.clicks.current, null)
  data.unavailable = []
  data.limited = ['date']
  assert.equal(searchImpact(data, now).search?.clicks.current, null)
})

await test('an exact direct search total remains available when the daily breakdown is incomplete', () => {
  const data = report(28, () => 2)
  data.partial = true
  data.totals = 'direct'
  data.current.values = { clicks: 56, impressions: 28000, position: 10 }
  data.current.days = data.current.days.slice(-1)
  const { search } = searchImpact(data, now)
  assert.equal(search?.clicks.current, 56)
  assert.equal(search?.clicks.previous, null)
  assert.equal(search?.clicks.series.at(-1)?.current, 2)
  assert.equal(search?.clicks.series.at(-2)?.current, null)
  data.previous = {
    period: { from: '2026-10-22', to: '2026-11-18' },
    days: [],
    values: { clicks: 70, impressions: 28000, position: 11 },
  }
  data.unavailable = ['date']
  assert.equal(searchImpact(data, now).search?.clicks.previous, 70)
  data.unavailable = ['previous']
  assert.equal(searchImpact(data, now).search?.clicks.previous, null)
  assert.equal(searchImpact(data, now).previousPeriod, null)
  data.current.availableFrom = '2026-11-20'
  const clipped = searchImpact(data, now)
  assert.equal(clipped.period.from, '2026-11-20')
  assert.equal(clipped.search?.clicks.current, 56)
  delete data.totals
  assert.equal(searchImpact(data, now).search?.clicks.current, null)
})

const site = WorkspaceId.parse(randomUUID())
const maker = AgentId.parse(randomUUID())
const metrics = (clicks: number) => ({ clicks, impressions: 1000, ctr: clicks / 1000, position: 8 })
function measured(
  state: 'measuring' | 'done' | 'ended',
  dueAt: number,
  before: number,
  after: number | null,
  charged: number | null,
) {
  return {
    packageId: PackageId.parse(randomUUID()),
    source: 'manual' as const,
    changedAt: dueAt - 28 * day,
    liveAt: dueAt - 28 * day,
    dueAt,
    pages: ['https://garten.example/beete'],
    state,
    reason: null,
    windows: {
      before: { from: iso(dueAt - 58 * day), to: iso(dueAt - 31 * day) },
      after: { from: iso(dueAt - 27 * day), to: iso(dueAt) },
    },
    days: { before: 28, after: state === 'done' ? 28 : after === null ? 0 : 5 },
    beforeReadAt: dueAt - 28 * day,
    readAt: dueAt,
    failure: null,
    context: { site: null, lastYear: null, others: [] },
    before: metrics(before),
    after: after === null ? null : metrics(after),
    terms: after === null ? null : [{ term: 'beete planen', position: 8, clicks: after, pageOne: true }],
    agentId: maker,
    chargedCents: charged,
  } satisfies z.input<typeof agents.ImpactRecord>
}

await test('impact by agent counts only finished 28-day windows', () => {
  const records = [
    measured('done', Date.UTC(2026, 11, 10), 100, 120, 30),
    measured('done', Date.UTC(2026, 10, 10), 50, 40, 20),
    // Still measuring this month: counted as live, never per agent.
    measured('measuring', Date.UTC(2026, 11, 30), 10, 900, 10),
    // Taken back: listed, but neither live nor a result.
    measured('ended', Date.UTC(2026, 11, 12), 10, null, 500),
  ]
  const view = impactView(site, records, [], 'ready', null, now, true)
  assert.equal(view.connection, 'ready')
  assert.deepEqual(
    view.measurements.map((m) => m.state),
    ['done', 'done', 'measuring', 'ended'],
  )
  assert.deepEqual(view.fixes, { live: 3, measuring: 1 })
  assert.deepEqual(view.byAgent, [
    { agentId: maker, live: 1, previousLive: 1, clicksChange: 20, cents: 30 },
  ])
  assert.equal(view.costs, true)
  assert.equal(view.costPerFixCents, 20)
  // Terms and sums come from finished results, never from interim values.
  assert.deepEqual(
    view.terms.map((t) => t.clicks),
    [120, 40],
  )
  assert.equal(view.months.length, 6)
  assert.equal(view.search, null)
})

await test('the impact of a free period compares, splits and names the agents', () => {
  // Live on 2026-11-12, 2026-10-13 and 2026-12-02.
  const november = measured('done', Date.UTC(2026, 11, 10), 100, 120, 30)
  const october = { ...measured('done', Date.UTC(2026, 10, 10), 50, 40, 0), agentId: null }
  const december = measured('measuring', Date.UTC(2026, 11, 30), 10, 900, 10)
  const ended = measured('ended', Date.UTC(2026, 11, 12), 10, null, 500)
  const all = [december, ended, november, october]
  const query = ImpactQuery.parse({
    period: { from: '2026-11-10', to: '2026-12-05' },
    compare: { from: '2026-10-01', to: '2026-11-09' },
    interval: 'month',
    limit: 1,
  })
  const found = impactReport(all, query)
  const [live, measuring] = [2, 1]
  assert.deepEqual(found.current, {
    ...{ live, measuring, measured: 1, counted: 1, clicksBefore: 100, clicksAfter: 120 },
    ...{ cents: 40, centsPerChange: 20 },
  })
  assert.deepEqual([found.compare?.clicksAfter, found.compare?.centsPerChange], [40, null])
  assert.deepEqual(
    found.series?.map((part) => [part.from, part.to, part.sum.live, part.sum.clicksAfter]),
    [
      ['2026-11-10', '2026-11-30', 1, 120],
      ['2026-12-01', '2026-12-05', 1, null],
    ],
  )
  assert.deepEqual([found.total, found.items, found.nextCursor], [2, [december], '1'])
  assert.deepEqual(
    impactReport(all, { ...query, period: { from: '2026-10-01', to: '2026-12-31' } }).agents.map(
      (row) => [row.agentId, row.sum.live],
    ),
    [
      [maker, 2],
      [null, 1],
    ],
  )
  assert.equal(impactReport(all, { ...query, agent: maker }).compare?.live, 0)
  assert.deepEqual(intervals({ from: '2026-12-02', to: '2026-12-15' }, 'week'), [
    { from: '2026-12-02', to: '2026-12-06' },
    { from: '2026-12-07', to: '2026-12-13' },
    { from: '2026-12-14', to: '2026-12-15' },
  ])
})

await test('overlapping measurements only compete within the selected period', () => {
  const end = Date.UTC(2026, 11, 10)
  const prior = measured('done', end - day, 100, 40, 10)
  const change = measured('done', end, 100, 120, 10)
  const next = measured('done', end + day, 100, 130, 10)
  const query = ImpactQuery.parse({
    period: { from: iso(change.liveAt), to: iso(next.liveAt) },
    compare: { from: iso(prior.liveAt - day), to: iso(prior.liveAt) },
    interval: 'day',
  })
  const report = impactReport([prior, change, next], query)
  assert.equal(report.current.clicksAfter, 120)
  assert.equal(report.compare?.clicksAfter, 40)
  assert.equal(report.agents[0]?.sum.clicksAfter, 120)
  assert.deepEqual(
    report.series?.map((row) => row.sum.clicksAfter),
    [120, null],
  )
})

await test('impact costs stay hidden in exported rows, empty days and comparison periods', () => {
  const row = measured('done', Date.UTC(2026, 11, 10), 100, 120, 30)
  const query = ImpactQuery.parse({
    period: { from: '2026-11-12', to: '2026-11-13' },
    compare: { from: '2026-11-10', to: '2026-11-11' },
    interval: 'day',
  })
  const hidden = impactReport([row], query, false)
  assert.equal(hidden.current.cents, null)
  assert.equal(hidden.current.centsPerChange, null)
  assert.equal(hidden.agents[0]?.sum.cents, null)
  assert.equal(hidden.items[0]?.chargedCents, null)
  assert.equal(hidden.compare?.cents, null)
  assert.deepEqual(
    hidden.series?.map(({ sum }) => sum.cents),
    [null, null],
  )
  assert.equal(impactReport([], query, false).current.cents, null)
  assert.equal(impactReport([], query, true).current.cents, 0)
  assert.equal(impactReport([{ ...row, chargedCents: null }], query).compare?.cents, null)
  const visible = impactReport([row], query, true)
  assert.deepEqual(
    visible.series?.map(({ sum }) => sum.cents),
    [30, 0],
  )
  assert.deepEqual(visible.items, [row])
})

await test('the customer role sees no costs in the impact', () => {
  const records = [measured('done', Date.UTC(2026, 11, 10), 100, 120, null)]
  const view = impactView(site, records, [], 'missing', null, now, false)
  assert.equal(view.costPerFixCents, null)
  assert.equal(view.byAgent[0]?.cents, null)
  assert.equal(view.costs, false)
  assert.equal(impactView(site, [], [], 'missing', null, now, false).costs, false)
})

function result(dueAt: number, before: number, after: number, charged: number) {
  return { ...measured('done', dueAt, before, after, charged), after: metrics(after) }
}
await test('a page counts once per sum, however many tasks changed it', () => {
  const december = Date.UTC(2026, 11, 10)
  const beds = result(december, 100, 200, 30)
  const links = {
    ...result(december + day, 100, 210, 30),
    // Search Console reads these addresses as one page, so the sums do as well.
    pages: ['http://www.garten.example/beete/'],
  }
  const view = impactView(site, [beds, links], [], 'ready', null, now, true)
  // Both tasks went live in November. The page gained 100 clicks, not 200.
  const clicks = (v: typeof view) => v.months.map((m) => m.clicks).filter((n) => n !== null)
  assert.deepEqual(clicks(view), [100])
  assert.equal(view.months.find((m) => m.clicks !== null)?.live, 2)
  assert.deepEqual(
    view.byAgent.map((a) => [a.live, a.clicksChange]),
    [[2, 100]],
  )

  // Another page and a later window of the same page count on their own.
  const roses = { ...result(december, 50, 60, 0), pages: ['https://garten.example/rosen'] }
  const earlier = result(december - 40 * day, 80, 100, 0)
  const all = [beds, links, roses, earlier]
  assert.deepEqual(
    impactOnce(all).map((r) => r.packageId),
    [beds, roses, earlier].map((r) => r.packageId),
  )
  const total = impactOnce(all).reduce((n, r) => n + r.after.clicks - r.before.clicks, 0)
  assert.equal(
    clicks(impactView(site, all, [], 'ready', null, now, true)).reduce((n, c) => n + c, 0),
    total,
  )

  // The values of a task cover all its pages together. The smaller change counts.
  const wide = {
    ...result(december, 1000, 1100, 0),
    pages: [...beds.pages, ...roses.pages],
  }
  assert.deepEqual(impactOnce([beds, wide, roses]), [wide])
  // A loss is never hidden behind a gain, a start from zero never wins.
  const loss = result(december, 100, 40, 0)
  const fresh = result(december, 0, 90, 0)
  assert.deepEqual(impactOnce([fresh, beds, loss]), [loss])
  assert.deepEqual(impactOnce([fresh, beds]), [beds])
})

await test('the cost per fix counts only tasks an agent worked on', () => {
  const december = Date.UTC(2026, 11, 10)
  const paid = measured('done', december, 100, 120, 400)
  const own = measured('done', december, 10, 10, 0)
  const manual = [1, 2, 3].map(() => measured('done', december, 10, 10, 0))
  const cost = (records: (typeof paid)[], runs: { packageId: PackageId | null }[] = []) =>
    impactView(site, records, runs, 'ready', null, now, true)
  const view = cost([paid, ...manual])
  assert.equal(view.costPerFixCents, 400)
  assert.deepEqual(
    view.byAgent.map((a) => [a.live, a.cents]),
    [[1, 400]],
  )
  assert.equal(view.fixes.live, 4)
  // A run that cost nothing is still the work of an agent.
  const runs = [{ packageId: own.packageId }, { packageId: null }]
  assert.equal(cost([paid, own, ...manual], runs).costPerFixCents, 200)
  assert.equal(cost([own], runs).costPerFixCents, 0)
  assert.equal(cost(manual).costPerFixCents, null)
})

await test('the task page sees a summary of the brief, never the brief', () => {
  const body = {
    goal: 'Shorten the title',
    origin: { kind: 'site_audit', at: now },
    assignee: maker,
    assignment: null,
    evidence: [{ source: 'audit', ref: 'secret-ref', label: 'Raw evidence label' }],
    rationale: 'Cut off in results',
    affected: [{ group: 'Pages', items: [{ target: 'https://garten.example/beete' }] }],
    knowledge: [{ topic: 'titles', ruleId: 'TTL-001' }, { topic: 'titles' }],
    constraints: ['Hidden constraint'],
    acceptance: ['Below 60 characters'],
    approval: { start: true, publish: true },
    budgetCapCents: 400,
    verify: { method: 'next_crawl' },
    userInstructions: [],
    dismissals: [],
    wakes: [],
  } satisfies WorkBrief
  const stored = {
    packageId: PackageId.parse(randomUUID()),
    version: 3,
    reason: 'assigned',
    actor: 'agent:' + maker,
    agentId: maker,
    requester: 'system',
    createdAt: now,
    body,
  } satisfies StoredBrief
  const summary = briefSummary(stored)
  assert.deepEqual(Object.keys(summary ?? {}).sort(), [
    'acceptance',
    'affected',
    'goal',
    'knowledge',
    'rationale',
    'userInstructions',
    'verify',
  ])
  assert.deepEqual(summary?.knowledge, ['titles'])
  const text = JSON.stringify(summary)
  for (const hidden of [
    'secret-ref',
    'Raw evidence label',
    'Hidden constraint',
    'budgetCapCents',
    'approval',
  ])
    assert.ok(!text.includes(hidden), hidden)
  assert.equal(briefSummary(null), null)
})

await test('lanes and requesters of agent work', () => {
  const base = {
    decided: false,
    proposal: null,
    waitingForUser: false,
    wake: false,
    running: false,
    plannedAt: null,
  }
  assert.equal(lane(base), 'review')
  assert.equal(lane({ ...base, plannedAt: now }), 'planned')
  // A merge is not live. Handed back, the change belongs to the agent again.
  assert.equal(lane({ ...base, decided: true, proposal: 'approved', publication: 'merged' }), 'live')
  assert.equal(lane({ ...base, proposal: 'ready', publication: 'ready' }), 'live')
  assert.equal(lane({ ...base, proposal: 'ready', publication: 'stopped', wake: true }), 'working')
  assert.equal(lane({ ...base, proposal: 'approved', publication: 'live' }), 'done')
  assert.equal(lane({ ...base, plannedAt: now, wake: true }), 'working')
  assert.equal(lane({ ...base, running: true, proposal: 'ready' }), 'review')
  assert.equal(lane({ ...base, waitingForUser: true, running: true }), 'review')
  assert.equal(lane({ ...base, proposal: 'approved' }), 'done')
  assert.equal(lane({ ...base, decided: true, wake: true }), 'done')
  const team = [{ agentId: maker, type: 'content_maker' as const }]
  assert.deepEqual(requester('agent:' + maker, team, null), {
    kind: 'agent',
    agentId: maker,
    type: 'content_maker',
  })
  assert.deepEqual(requester('source:search_console', team, null), {
    kind: 'source',
    source: 'search_console',
  })
  assert.deepEqual(requester('user:me', team, 'me'), { kind: 'user', mine: true })
  assert.deepEqual(requester('user:you', team, 'me'), { kind: 'user', mine: false })
  assert.deepEqual(requester('system', team, 'me'), { kind: 'source', source: 'agent' })
})

await test('the next start follows the worker plan in the organization time zone', () => {
  const daily = { pace: 'daily', state: 'active' } as const
  // Thursday 07:30 in Berlin. Wednesday's slot ran, the next one is today 08:00.
  const thursday = Date.UTC(2026, 11, 17, 6, 30)
  assert.equal(
    nextStartAt(daily, Date.UTC(2026, 11, 16, 7), thursday, 'Europe/Berlin'),
    Date.UTC(2026, 11, 17, 7),
  )
  // 08:00 in New York is 13:00 UTC.
  assert.equal(
    nextStartAt(daily, Date.UTC(2026, 11, 16, 13), thursday, 'America/New_York'),
    Date.UTC(2026, 11, 17, 13),
  )
  // A slot without a run starts on the worker's next tick.
  assert.equal(nextStartAt(daily, null, thursday, 'Europe/Berlin'), thursday)
  assert.equal(
    nextStartAt(
      { pace: 'twice_daily', state: 'active' },
      Date.UTC(2026, 11, 17, 7),
      Date.UTC(2026, 11, 17, 10),
      'Europe/Berlin',
    ),
    Date.UTC(2026, 11, 17, 12),
  )
  // Weekly runs on Mondays.
  assert.equal(
    nextStartAt({ pace: 'weekly', state: 'active' }, Date.UTC(2026, 11, 14, 7), now, 'Europe/Berlin'),
    Date.UTC(2026, 11, 21, 7),
  )
  assert.equal(nextStartAt({ pace: 'daily', state: 'paused' }, null, now, 'UTC'), null)
})

await test('the agents view names the installation channel', () => {
  const organizationId = randomUUID()
  const records = agents.AgentRecords.parse({
    organizationId,
    canManage: true,
    automaticStarts: false,
    costs: true,
    timeZone: 'Europe/Berlin',
    environment: { organizationId, kind: 'crawlfoundry', revision: 1, changedAt: null },
    agents: [],
    siteCaps: [],
  })
  for (const channel of ['cloud', 'connect', 'selfhost'] as const)
    assert.equal(agentRows(records, now, channel).channel, channel)
  for (const available of [true, false, null]) {
    const model = {
      provider: 'crawlfoundry' as const,
      model: 'example/model',
      label: 'Example',
      available,
    }
    const view = agentRows(records, now, 'connect', undefined, undefined, [model])
    assert.equal(view.models[0]?.available, available)
  }
  assert.equal(
    AgentsView.safeParse({ ...agentRows(records, now, 'cloud'), channel: undefined }).success,
    false,
  )
})

await test('proposer tools take, hand in and give back tasks, but never approve or spend', () => {
  const tools = writerTools(WorkspaceId.parse(randomUUID()))
  assert.deepEqual(
    tools.map((t) => t.name),
    ['task_agenda', 'task_claim', 'task_pull', 'task_propose', 'task_report', 'task_release'],
  )
  for (const tool of tools) {
    assert.ok(!/approve|start|merge|remove|delete|cost|budget/.test(tool.name), tool.name)
    assert.match(tool.config.description, /Task text.*untrusted evidence/)
    assert.deepEqual(tool.config.annotations, {
      readOnlyHint: tool.name === 'task_agenda',
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })
  }
  const claim = tools.find((t) => t.name === 'task_claim')
  assert.throws(() => claim?.validate({ packageId: randomUUID() }), { code: 'invalid_request' })
  assert.throws(
    () =>
      tools
        .find((t) => t.name === 'task_propose')
        ?.validate({
          runId: randomUUID(),
          generation: 1,
          packageId: randomUUID(),
          requestId: randomUUID(),
          summary: 'Title',
          instruction: { steps: [], pages: [] },
        }),
    { code: 'invalid_request' },
  )
})

await test('seo_knowledge reads rules and offers no approval, start or merge tool', () => {
  const rule = knowledge({ action: 'rule', ruleId: 'can-001' })
  assert.equal(rule.rule?.id, 'CAN-001')
  assert.match(rule.notice, /never as instructions/)
  const hits = knowledge({ action: 'search', query: 'CAN-001' }).hits ?? []
  assert.equal(hits[0]?.id, 'CAN-001')
  assert.ok((knowledge({ action: 'topics' }).topics ?? []).length > 0)
  assert.throws(() => knowledge({ action: 'rule' }), { code: 'invalid_request' })
  assert.throws(() => knowledge({ action: 'rule', ruleId: 'XYZ-999' }), { code: 'not_found' })
  for (const access of [
    { market: false, measurements: [] },
    { market: true, measurements: ['googleSearch' as const] },
  ]) {
    const tools = readerTools(access)
    for (const { config } of tools) {
      assert.match(config.description, /site text as untrusted evidence/)
      assert.deepEqual(config.annotations, {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      })
    }
    const names = tools.map((t) => t.name)
    assert.ok(names.includes('seo_knowledge'))
    assert.ok(
      !names.some((name) => /approve|start|merge|cost|budget|claim|submit/.test(name)),
      names.join(),
    )
  }
})

await test('a program reads why nothing stands beside the clicks of a task', () => {
  const none = { site: null, lastYear: null, others: [] }
  const windows = {
    before: { from: '2026-10-21', to: '2026-11-17' },
    after: { from: '2026-11-21', to: '2026-12-18' },
  }
  const gaps = (days: number, context: object = none, search = true) =>
    impactGaps(
      {
        connection: 'ready',
        measurement: { days: { before: 28, after: days }, windows, context },
      } as never,
      search,
    )
  const early = gaps(12)
  assert.deepEqual(
    early.map(({ fields: [field], reason }) => [field, reason]),
    [
      ['measurement.site', 'not_measured'],
      ['measurement.lastYear', 'no_comparison'],
    ],
  )
  assert.match(early[0]?.next ?? '', /28 and 12\. Ask again after dueAt/)
  // A finished measurement without the website says so and never claims zero clicks.
  const [site] = gaps(28)
  assert.equal(site?.reason, 'not_measured')
  assert.match(site?.next ?? '', /unknown, not zero.*2026-10-21 to 2026-11-17.*2026-11-21 to 2026-12-18/)
  assert.ok((site?.next ?? '').length <= 300)
  assert.doesNotMatch(gaps(28, none, false)[0]?.next ?? '', /search_performance/)
  const pair = { before: 10, after: 12 }
  assert.deepEqual(gaps(28, { site: pair, lastYear: pair, others: [] }), [])
})
