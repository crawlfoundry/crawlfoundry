import type { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ImpactView, impactWindowMs, type ImpactMeasurement } from '@crawlfoundry/contracts/agents'
import { searchSummary, type Window } from '@crawlfoundry/contracts/analytics'
import { searchCoverage } from '@crawlfoundry/contracts/content-signals'
import {
  dailyReadings,
  shiftDay,
  windowEnding,
  type GoogleReport,
} from '@crawlfoundry/contracts/monitoring'
import { agents, sources, type Database, type Principal } from '@crawlfoundry/database'
import { moduleQuery } from './modules.ts'

// What the agents' work brought (ADR 0012, round 4 "Impact"). The search tiles
// reuse the stored Search Console snapshot: the last 28 delivered days against
// the 28 days before. Click rate is a share (0..1), the page shows its change in
// percentage points. A lower position is better. Measurements of single tasks
// come from data.impact_list. "By agent" counts only finished 28-day windows.

const day = 86_400_000
const span = impactWindowMs / day
const iso = (at: number) => new Date(at).toISOString().slice(0, 10)
type Summary = ReturnType<typeof searchSummary>
type Measured = z.infer<typeof agents.ImpactRecord>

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
const gained = (list: readonly Measured[]) =>
  list.reduce((n, r) => n + (r.after?.clicks ?? 0) - r.before.clicks, 0)
const sum = (list: readonly Measured[], pick: (r: Measured) => number) =>
  list.reduce((n, r) => n + pick(r), 0)

export function impactView(
  workspaceId: WorkspaceId,
  records: readonly Measured[],
  report: GoogleReport | null,
  now: number,
): ImpactView {
  // The customer role receives every charge as null.
  const costs = records.length > 0 && records.every((r) => r.chargedCents !== null)
  const done = records.filter((r) => r.state === 'done' && r.after !== null)
  const [previousMonth, currentMonth] = months(now, 2)
  const byAgent = new Map<string, { current: Measured[]; previous: Measured[] }>()
  for (const r of done) {
    if (r.agentId === null) continue
    const entry = byAgent.get(r.agentId) ?? { current: [], previous: [] }
    if (month(r.dueAt) === currentMonth) entry.current.push(r)
    else if (month(r.dueAt) === previousMonth) entry.previous.push(r)
    else continue
    byAgent.set(r.agentId, entry)
  }
  return ImpactView.parse({
    workspaceId,
    ...searchImpact(report, now),
    fixes: {
      live: records.length,
      measuring: records.filter((r) => r.state === 'measuring').length,
    },
    months: months(now, 6).map((key) => {
      const finished = done.filter((r) => month(r.liveAt) === key)
      return {
        month: key,
        live: records.filter((r) => month(r.liveAt) === key).length,
        clicks: finished.length ? gained(finished) : null,
      }
    }),
    measurements: records.slice(0, 200).map((r): ImpactMeasurement => ({
      packageId: r.packageId,
      liveAt: r.liveAt,
      dueAt: r.dueAt,
      pages: r.pages,
      state: r.state,
      before: r.before,
      after: r.after,
      terms: r.terms,
    })),
    byAgent: [...byAgent].map(([agentId, { current, previous }]) => {
      const before = sum(current, (r) => r.before.clicks)
      return {
        agentId,
        live: current.length,
        previousLive: previous.length,
        clicksChange: before > 0 ? (100 * gained(current)) / before : null,
        cents: costs ? sum(current, (r) => r.chargedCents ?? 0) : null,
      }
    }),
    terms: done
      .flatMap((r) => (r.terms ?? []).map((t) => ({ ...t, packageId: r.packageId })))
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 100),
    costPerFixCents: costs
      ? Math.round(sum(records, (r) => r.chargedCents ?? 0) / records.length)
      : null,
  })
}

export function agentImpact(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), ImpactView, async (tx, s) => {
    const records = await agents.impact(tx, s)
    // Without the Search module or a connected property the tiles stay empty.
    const source = await sources.status(tx, s, 'googleSearch')
    const report = source?.snapshot?.kind === 'search' ? source.snapshot : null
    return impactView(s.site, records, report, Date.now())
  })
}
