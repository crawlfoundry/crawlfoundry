import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { impactOnce } from '@crawlfoundry/contracts/agents'
import {
  ChangeReports,
  reportDays,
  worthReportingDays,
  type ChangedPage,
  type ChangeReport,
  type GoogleStep,
  type ReportStep,
} from '@crawlfoundry/contracts/change-reports'
import { IndexStatus } from '@crawlfoundry/contracts/index-monitor'
import { agents, indexPing, type Database, type Principal } from '@crawlfoundry/database'
import { liveChanges } from './index-ping.ts'
import { moduleQuery } from './modules.ts'

const day = 86_400_000
type Stored = Awaited<ReturnType<typeof indexPing.reportedPages>>['pages'][number]

// Reports and readings from before the change say nothing about it.
function pageSince(liveAt: number, { path, report, google, checkable }: Stored): ChangedPage {
  const status = google && google.checkedAt >= liveAt && IndexStatus.options[google.state - 1]
  return {
    ...{ path, checkable },
    report: report && report.at >= liveAt ? report : null,
    google: status
      ? {
          ...{ status, checkedAt: google.checkedAt, crawledAt: google.crawledAt },
          fetched: (google.crawledAt ?? 0) >= liveAt,
        }
      : null,
  }
}
const newest = (times: (number | null | undefined)[]) =>
  Math.max(...times.map((time) => time ?? 0)) || null
const sent = ({ report }: ChangedPage) => !!report && report.state !== 'failed'

function reportStep(pages: ChangedPage[], worth: boolean): ReportStep {
  if (pages.every(sent)) return 'reported'
  if (!worth) return 'late'
  return pages.some(({ report }) => report?.state === 'failed') ? 'failed' : 'open'
}
function googleStep(pages: ChangedPage[]): GoogleStep {
  // An address Google cannot be asked about does not hold up the others.
  const asked = pages.filter(({ google, checkable }) => google || checkable)
  if (!asked.some(({ google }) => google)) return 'unchecked'
  if (asked.some(({ google }) => google && google.status !== 'indexed')) return 'not_indexed'
  return asked.every(({ google }) => google?.fetched) ? 'indexed' : 'waiting'
}

// Every change that went live in the last weeks with its reports, what Google said and its clicks.
export function changeReports(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
): Promise<ChangeReports> {
  return moduleQuery('agents', db, actor, site, ChangeReports, async (tx, s) => {
    const now = Date.now()
    const live = liveChanges(s.domain, await agents.impact(tx, s), now - reportDays * day)
    const { pages, ...access } = await indexPing.reportedPages(tx, s, [
      ...new Set(live.flatMap(({ paths }) => paths)),
    ])
    const known = new Map(pages.map((page) => [page.path, page]))
    const changes = live
      .map(({ change, paths }): ChangeReport => {
        const { packageId: id, liveAt, state, days, before, after } = change
        const own = paths.flatMap((path) => {
          const page = known.get(path)
          return page ? [pageSince(liveAt, page)] : []
        })
        const worth = liveAt >= now - worthReportingDays * day
        const google = googleStep(own)
        const fetched = own.filter((page) => page.google?.fetched)
        const daily = (clicks: number | undefined, count: number) =>
          (state === 'measuring' || state === 'done') && clicks !== undefined && count > 0
            ? clicks / count
            : null
        const clicks = {
          before: daily(before?.clicks, days.before),
          after: daily(after?.clicks, days.after),
        }
        const round = (value: number | null, steps: number) =>
          value === null ? null : Math.round(value * steps) / steps
        return {
          ...{ id, liveAt, google, pages: own },
          report: reportStep(own, worth),
          reportedAt: own.every(sent) ? newest(own.map(({ report }) => report?.at)) : null,
          arrivedAt: google === 'indexed' ? newest(fetched.map((page) => page.google?.crawledAt)) : null,
          counts: {
            ...{ pages: own.length, open: worth ? own.filter((page) => !sent(page)).length : 0 },
            fetched: fetched.length,
            notIndexed: own.filter((page) => page.google && page.google.status !== 'indexed').length,
          },
          impact: {
            ...{ state, days: days.after },
            ...{ before: round(clicks.before, 10), after: round(clicks.after, 10) },
            change: round(
              clicks.before && clicks.after !== null ? clicks.after / clicks.before - 1 : null,
              1000,
            ),
          },
        }
      })
      .toSorted((a, b) => b.liveAt - a.liveAt || (a.id < b.id ? -1 : 1))
    // Pages of several changes count once.
    const paths = (part: (change: ChangeReport) => ChangedPage[]) =>
      new Set(changes.flatMap(part).map(({ path }) => path)).size
    const arrivals = changes.flatMap(({ arrivedAt, liveAt }) =>
      arrivedAt ? [Math.max(0, Math.round((arrivedAt - liveAt) / day))] : [],
    )
    const finished = live.flatMap(({ change }) =>
      change.state === 'done' && change.before && change.after
        ? [{ ...change, before: change.before, after: change.after }]
        : [],
    )
    const counted = impactOnce(finished)
    const sum = (side: 'before' | 'after') => counted.reduce((all, row) => all + row[side].clicks, 0)
    return {
      ...{ workspaceId: site, at: now, ...access, changes },
      summary: {
        ...{ changes: changes.length, pages: paths((change) => change.pages) },
        open: paths((change) => (change.counts.open ? change.pages.filter((page) => !sent(page)) : [])),
        openChanges: changes.filter((change) => change.counts.open).length,
        arrived: arrivals.length,
        arrivalDays: arrivals.length ? { from: Math.min(...arrivals), to: Math.max(...arrivals) } : null,
        unchecked: changes.filter((change) => change.google === 'unchecked').length,
        measured: counted.length,
        clicks: counted.length ? { before: sum('before'), after: sum('after') } : null,
      },
    }
  })
}
