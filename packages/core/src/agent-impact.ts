import type { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChangeImpact,
  ImpactMeasurement,
  ImpactView,
  TaskImpact,
  impactDays,
  impactOnce,
  type ImpactConnection,
} from '@crawlfoundry/contracts/agents'
import { searchSummary, type Window } from '@crawlfoundry/contracts/analytics'
import { searchCoverage } from '@crawlfoundry/contracts/content-signals'
import {
  dailyReadings,
  shiftDay,
  windowEnding,
  type GoogleReport,
} from '@crawlfoundry/contracts/monitoring'
import { intervals } from '@crawlfoundry/contracts/periods'
import { ImpactQuery, WorkImpact, type ImpactSum } from '@crawlfoundry/contracts/task-work'
import {
  agents,
  google,
  impact,
  sources,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// What the agents' work brought (ADR 0012, round 4 "Impact"). The search tiles
// reuse the stored Search Console snapshot: the last 28 delivered days against
// the 28 days before. Click rate is a share (0..1), the page shows its change in
// percentage points. A lower position is better. Measurements of single tasks
// come from data.impact_list. "By agent" counts only finished 28-day windows.

const day = 86_400_000
const span = impactDays
const iso = (at: number) => new Date(at).toISOString().slice(0, 10)
type Summary = ReturnType<typeof searchSummary>
type Measured = z.infer<typeof agents.ImpactRecord>
type Finished = Measured & {
  before: NonNullable<Measured['before']>
  after: NonNullable<Measured['after']>
}
// Interim values are not a result.
const finished = (r: Measured): r is Finished =>
  r.state === 'done' && r.before !== null && r.after !== null

export function searchImpact(report: GoogleReport | null, now: number) {
  const end = report ? Date.parse(report.current.availableTo ?? report.current.period.to) : now - day
  const { current: period, previous } = windowEnding(end, span)
  if (!report || period.to < report.current.period.from || period.to > report.current.period.to)
    return { period, search: null }

  const windows = [report.current]
  if (report.previous && report.previous.period.to < report.current.period.from)
    windows.push(report.previous)
  const observed = windows.flatMap(({ days, period, availableFrom, availableTo }) =>
    days.filter(
      ({ date }) =>
        date >= period.from &&
        date <= period.to &&
        (!availableFrom || date >= availableFrom) &&
        (!availableTo || date <= availableTo),
    ),
  )
  // A direct total is evidence only for the exact delivered range. Otherwise
  // all 28 distinct days are required. Preserve every available chart point.
  const windowData = (range: Window) => {
    const rows = dailyReadings(observed, range.from, span)
    const days = rows.map((row) => row && searchSummary([row]))
    const exact = windows.find(
      (source) =>
        source.period.from <= range.from &&
        source.period.to >= range.to &&
        (source.availableFrom ?? source.period.from) === range.from &&
        (source.availableTo ?? source.period.to) === range.to,
    )
    const allowed = range.from >= report.current.period.from || searchCoverage(report, 'previous')
    let total: Summary | undefined
    if (allowed && exact && report.totals === 'direct') total = searchSummary([exact.values])
    else if (allowed && searchCoverage(report, 'date') && rows.every((row) => row !== undefined))
      total = searchSummary(rows)
    return { days, total }
  }
  const current = windowData(period)
  if (!current.total && !current.days.some(Boolean)) return { period, search: null }
  const prior = windowData(previous)
  function kpi(pick: (s: Summary) => number | null) {
    const read = (row: Summary | undefined) => (row ? pick(row) : null)
    return {
      current: read(current.total),
      previous: read(prior.total),
      series: current.days.map((row, i) => ({
        day: shiftDay(period.from, i),
        current: read(row),
        previous: read(prior.days[i]),
      })),
    }
  }
  return {
    period,
    search: {
      clicks: kpi((s) => s.clicks),
      impressions: kpi((s) => s.impressions),
      ctr: kpi((s) => (s.ctr === null ? null : s.ctr / 100)),
      position: kpi((s) => s.position),
    },
  }
}

const month = (at: number) => iso(at).slice(0, 7)
function months(now: number, count: number) {
  const today = new Date(now)
  return Array.from({ length: count }, (_, i) =>
    month(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (count - 1 - i), 1)),
  )
}
const gained = (list: readonly Finished[]) =>
  list.reduce((n, r) => n + r.after.clicks - r.before.clicks, 0)
const sum = <T>(list: readonly T[], pick: (r: T) => number) => list.reduce((n, r) => n + pick(r), 0)

export function impactView(
  workspaceId: WorkspaceId,
  all: readonly Measured[],
  // The latest runs. A run that cost nothing shows only here.
  runs: readonly { packageId: PackageId | null }[],
  connection: ImpactConnection,
  report: GoogleReport | null,
  now: number,
): ImpactView {
  // A change that was taken back is not live.
  const records = all.filter((r) => r.state !== 'ended')
  // The customer role receives every charge as null.
  const costs = records.every((r) => r.chargedCents !== null)
  const done = records.filter(finished)
  const counted = impactOnce(done)
  const ran = new Set(runs.map((run) => run.packageId))
  // Tasks people finished on their own cost nothing and are no work of an agent.
  // Without cost access the charge is null and leaves this open.
  const worked = (r: Measured) => r.chargedCents !== 0 || ran.has(r.packageId)
  const fixes = records.filter(worked)
  const [previousMonth, currentMonth] = months(now, 2)
  const byAgent = new Map<string, { current: Finished[]; previous: Finished[] }>()
  for (const r of done) {
    if (r.agentId === null || !worked(r)) continue
    const entry = byAgent.get(r.agentId) ?? { current: [], previous: [] }
    if (month(r.dueAt) === currentMonth) entry.current.push(r)
    else if (month(r.dueAt) === previousMonth) entry.previous.push(r)
    else continue
    byAgent.set(r.agentId, entry)
  }
  return ImpactView.parse({
    workspaceId,
    connection,
    ...searchImpact(report, now),
    fixes: {
      live: records.length,
      measuring: records.filter((r) => r.state === 'measuring').length,
    },
    months: months(now, 6).map((key) => {
      const list = counted.filter((r) => month(r.liveAt) === key)
      return {
        month: key,
        live: records.filter((r) => month(r.liveAt) === key).length,
        clicks: list.length ? gained(list) : null,
      }
    }),
    measurements: all.slice(0, 200).map((r) => ImpactMeasurement.strip().parse(r)),
    byAgent: [...byAgent].map(([agentId, { current, previous }]) => {
      const clicks = impactOnce(current)
      const before = sum(clicks, (r) => r.before.clicks)
      return {
        agentId,
        live: current.length,
        previousLive: previous.length,
        clicksChange: before > 0 ? (100 * gained(clicks)) / before : null,
        cents: costs ? sum(current, (r) => r.chargedCents ?? 0) : null,
      }
    }),
    terms: done
      .flatMap((r) => (r.terms ?? []).map((t) => ({ ...t, packageId: r.packageId })))
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 100),
    costPerFixCents:
      costs && fixes.length ? Math.round(sum(fixes, (r) => r.chargedCents ?? 0) / fixes.length) : null,
  })
}

// Whether the background reading (impact.sql) can reach Search Console.
async function connection(tx: Tx, s: Scope): Promise<[ImpactConnection, GoogleReport | null]> {
  // Without the Search module or a connected property the tiles stay empty.
  const source = await sources.status(tx, s, 'googleSearch')
  const report = source?.snapshot?.kind === 'search' ? source.snapshot : null
  if (source?.provider !== 'gsc') return ['missing', report]
  const bound = !source.restored && (await google.source(tx, s, 'gsc', source.id))
  return [bound ? 'ready' : 'failed', report]
}
export function agentImpact(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), ImpactView, async (tx, s) => {
    const records = await agents.impact(tx, s)
    const { runs } = await agents.runs(tx, s, 200)
    return impactView(s.site, records, runs, ...(await connection(tx, s)), Date.now())
  })
}
// The same measurements over a free period. The course of the whole website in
// Google search comes from the search reports, not from here.
function impactSum(records: readonly Measured[], counted: ReadonlySet<Measured>): ImpactSum {
  const results = records.filter(finished).filter((r) => counted.has(r))
  const costs = records.every((r) => r.chargedCents !== null)
  const cents = costs ? sum(records, (r) => r.chargedCents ?? 0) : null
  // Work people did on their own costs nothing here and lowers no average.
  const paid = records.filter((r) => r.chargedCents).length
  return {
    live: records.length,
    measuring: records.filter((r) => r.state === 'measuring').length,
    measured: records.filter(finished).length,
    counted: results.length,
    clicksBefore: results.length ? sum(results, (r) => r.before.clicks) : null,
    clicksAfter: results.length ? sum(results, (r) => r.after.clicks) : null,
    cents,
    centsPerChange: cents !== null && paid ? Math.round(cents / paid) : null,
  }
}
export function impactReport(all: readonly Measured[], query: z.output<typeof ImpactQuery>) {
  const { period, compare, interval, agent, limit } = query
  // A change that was taken back is not live.
  const records = all.filter((r) => r.state !== 'ended' && (!agent || r.agentId === agent))
  const counted = new Set<Measured>(impactOnce(records.filter(finished)))
  const within = ({ from, to }: Window) =>
    records.filter((r) => iso(r.liveAt) >= from && iso(r.liveAt) <= to)
  const total = (window: Window) => impactSum(within(window), counted)
  const items = within(period)
  const start = Number(query.cursor ?? 0)
  const next = start + limit
  return {
    current: total(period),
    compare: compare && total(compare),
    series: interval ? intervals(period, interval).map((part) => ({ ...part, sum: total(part) })) : null,
    agents: [...Map.groupBy(items, (r) => r.agentId)].map(([agentId, own]) => ({
      agentId,
      sum: impactSum(own, counted),
    })),
    items: items.slice(start, next),
    total: items.length,
    nextCursor: next < items.length ? String(next) : null,
  }
}
export function workImpact(db: Database, actor: Principal, site: WorkspaceId, raw: ImpactQuery) {
  const query = ImpactQuery.parse(raw)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), WorkImpact, async (tx, s) => {
    const [state] = await connection(tx, s)
    const records = await agents.impact(tx, s)
    return { workspaceId: s.site, connection: state, ...impactReport(records, query) }
  })
}
async function view(tx: Tx, s: Scope, id: PackageId): Promise<TaskImpact> {
  const found = await impact.task(tx, s, id)
  if (!found) throw new Fault('not_found')
  const [state] = await connection(tx, s)
  return { ...found, connection: state }
}
// What one task brought, and the pages a person can confirm.
export function taskImpact(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  const id = PackageId.parse(task)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskImpact, (tx, s) =>
    view(tx, s, id),
  )
}
export function changeTaskImpact(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: ChangeImpact,
) {
  const id = PackageId.parse(task)
  const input = ChangeImpact.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const outcome = await impact.change(tx, s, id, input)
    if (outcome === 'invalid') throw new Fault('invalid_request')
    if (outcome === 'conflict' || outcome === 'not_found') throw new Fault(outcome)
    return TaskImpact.parse(await view(tx, s, id))
  })
}
