import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { runLevels } from '@crawlfoundry/contracts/agent/audit'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { runHealth } from '@crawlfoundry/contracts/audit-stats'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { SerpType } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  dayCoverage,
  measuredWindow,
  samePeriod,
  seriesReport,
  shiftDay,
  type ReportData,
} from '@crawlfoundry/contracts/monitoring'
import { byMove } from '@crawlfoundry/contracts/rankings'
import {
  ReportSnapshot,
  type RankReadings,
  type ReportSnapshotQuery,
} from '@crawlfoundry/contracts/shared-reports'
import { mentions } from '@crawlfoundry/contracts/visibility'
import { reportReadings, type Tx } from '@crawlfoundry/database'
import { map, sort } from './backlinks-analysis.ts'
import { serpFeatures } from './rankings-depth.ts'
import { rankState } from './rankings.ts'

type Raw = reportReadings.RawReadings
type Source = NonNullable<Raw['sources']['monitoring']>

// Days of ranking history behind the chart of positions.
const historyDays = 180

// The figures come from the days of every stored report. The tables come from the one that covers the
// period best: the exact window first, then the most days.
function sourceReading(
  workspaceId: WorkspaceId,
  feature: 'monitoring' | 'googleSearch',
  source: Source | undefined,
  window: Window,
) {
  if (!source) return undefined
  const { periods, stored, ...connection } = source
  const own = source.snapshot
  const reports: { data: ReportData; fetchedAt: number; failed: boolean; own: boolean }[] = [
    ...(own && source.fetchedAt
      ? [{ data: own, fetchedAt: source.fetchedAt, failed: false, own: true }]
      : []),
    ...periods.map((p) => ({
      data: seriesReport(p.series),
      fetchedAt: p.fetchedAt,
      failed: !!p.failure,
      own: false,
    })),
  ]
  const exact = reports.find((r) => samePeriod(measuredWindow(r.data.current), window))
  const days = (r: (typeof reports)[number]) => dayCoverage(window, r.data).available
  const best = exact ?? [...reports].sort((a, b) => days(b) - days(a))[0]
  const newest = reports
    .map((r) => measuredWindow(r.data.current).to)
    .sort()
    .at(-1)
  return {
    workspaceId,
    feature,
    stale:
      !!source.failure ||
      source.restored ||
      (!!source.fetchedAt && source.createdAt > source.fetchedAt) ||
      (!!best && (best.failed || measuredWindow(best.data.current).to < (newest ?? ''))),
    source: {
      ...connection,
      snapshot: best?.data ?? null,
      fetchedAt: best?.fetchedAt ?? source.fetchedAt,
    },
    ...(stored.length && { stored }),
    ...(best &&
      !best.own &&
      own?.kind === 'traffic' &&
      own.vitals &&
      source.fetchedAt && {
        vitals: {
          vitals: own.vitals,
          period: measuredWindow(own.current),
          fetchedAt: source.fetchedAt,
        },
      }),
  }
}

function taskState(task: Record<string, unknown>) {
  const { decision, before, after } = task as {
    decision: string | null
    before: { state: string }
    after: { state: string; outcome?: string } | null
  }
  if (before.state === 'expired' || after?.state === 'expired') return 'expired'
  if (decision === null) return 'open'
  if (decision === 'declined') return 'declined'
  return !after || after.outcome === 'baseline' ? 'waiting' : after.outcome
}

export function rankReadings(data: reportReadings.RawRanks): RankReadings {
  const rows = (...states: string[]) => data.movers.rows.filter((r) => states.includes(r.status ?? ''))
  const total = (status: string) => data.movers.counts?.[status] ?? 0
  return {
    moved: {
      up: total('up'),
      down: total('down'),
      since: data.baseline,
      rows: rows('up', 'down')
        .toSorted(byMove(({ pos, bpos, ...r }) => ({ ...r, places: [pos, bpos] })))
        .slice(0, 10)
        .map((r) => ({ phrase: r.phrase, before: r.bpos, now: r.pos, depth: r.depth })),
    },
    near: { total: data.near, rows: data.close },
    fresh: {
      total: total('new'),
      rows: rows('new').map((r) => ({ phrase: r.phrase, position: r.pos, url: r.url })),
    },
    lost: {
      total: total('lost'),
      rows: rows('lost').map((r) => ({ phrase: r.phrase, url: r.burl ?? r.url })),
    },
    cannibal: {
      total: data.cannibal.keywords,
      rows: data.cannibal.items.map((r) => ({
        phrase: r.phrase,
        position: r.pos,
        switches: r.switches.slice(0, 20).map(({ from, to }) => ({ from, to })),
        urls: r.urls.map(({ url, position }) => ({ url, position })),
      })),
    },
    serp: {
      analyzed: data.serp.analyzed,
      features: serpFeatures(data.serp).map((f) => ({
        type: SerpType.parse(f.type),
        keywords: f.keywords,
        share: f.share,
        own: f.owners?.own ?? null,
      })),
    },
    timeline: data.timeline.map((point) => {
      const { groups, notFound, beyond } = rankState(point, false)
      return { day: point.day, groups, notFound, beyond }
    }),
  }
}

// The link database as the backlinks page reads it: its newest lists of the period against the ones
// before. What was withheld or is missing leaves no figures.
function linkStock(raw: Raw, { from }: Window): ReportSnapshot['readings']['linkStock'] {
  const domain = marketDomain(raw.domain)
  const data = sort(raw.linkLists?.documents ?? [], domain)
  const [list, listBefore] = data.reports.referrers
  const [totals, totalsBefore] = data.reports.linkTotals
  const date = list?.date ?? totals?.date
  if (!date) return undefined
  const [sum, sumBefore] = [totals?.report.rows[0], totalsBefore?.report.rows[0]]
  const whole = (saved: typeof list | undefined) =>
    saved && !saved.partial ? saved.report.rows.length : null
  const { rows, lost } = map({ at: date, data, window: { current: { from } } })
  const strongest = <T extends { authority: number | null; domain: string }>(all: readonly T[]) =>
    all
      .toSorted((a, b) => (b.authority ?? -1) - (a.authority ?? -1) || (a.domain < b.domain ? -1 : 1))
      .slice(0, 10)
  const fresh = rows.filter((row) => row.state === 'new')
  return {
    workspaceId: raw.workspaceId,
    date,
    since: (list ? listBefore : totalsBefore)?.date ?? null,
    partial: list?.partial ?? false,
    domains: {
      now: sum?.domains ?? whole(list),
      before: sumBefore ? (sumBefore.domains ?? null) : sum ? null : whole(listBefore),
    },
    links: { now: sum?.links ?? null, before: sumBefore?.links ?? null },
    fresh: list ? fresh.length : null,
    gone: lost && lost.length,
    rows: [
      ...strongest(lost ?? []).map(({ domain, authority }) => ({
        ...{ domain, authority, state: 'lost' as const, date },
      })),
      ...strongest(fresh).map(({ domain, authority, first }) => ({
        ...{ domain, authority, state: 'new' as const, date: first ?? date },
      })),
    ],
  }
}

// Stored rows become the readings every report is built from. Nothing is fetched or bought.
export async function assemble(tx: Tx, raw: Raw, window: Window, readAt: number) {
  const { workspaceId, domain, modules } = raw
  const ranks = raw.keywords?.measured
    ? rankReadings(
        await reportReadings.ranks(tx, raw, window, {
          from: shiftDay(window.to, 1 - historyDays),
          to: window.to,
        }),
      )
    : undefined
  const monitoring = sourceReading(workspaceId, 'monitoring', raw.sources.monitoring, window)
  const googleSearch = sourceReading(workspaceId, 'googleSearch', raw.sources.googleSearch, window)
  const { origin = null, stats, ...audit } = raw.audit ?? {}
  const bought = linkStock(raw, window)
  // The newer of both. A list somebody imported is their own and needs no agreement.
  const links = raw.links && (!bought || raw.links.date > bought.date) ? raw.links : undefined
  const held = raw.linkLists?.held && !bought && !links
  return ReportSnapshot.parse({
    ...((raw.withheld || held) && {
      withheld: { ...raw.withheld, ...(held && { links: 'not_shared' }) },
    }),
    site: {
      workspaceId,
      domain,
      modules,
      origin,
      latest: raw.audit && {
        ...audit,
        ...{ workspaceId, domain, health: runHealth(stats) },
        levels: runLevels({ ...raw.audit, stats: stats ?? null }),
      },
    },
    readings: {
      window,
      readAt,
      ...(monitoring && { monitoring }),
      ...(googleSearch && { googleSearch }),
      ...(raw.keywords && {
        keywords: {
          workspaceId,
          tracked: raw.keywords.tracked,
          withSerp: raw.keywords.measured,
          topTen: raw.keywords.top,
          unconfirmed: raw.keywords.unconfirmed,
          ...(raw.keywords.from !== null &&
            raw.keywords.to !== null && {
              positionPeriod: { from: raw.keywords.from, to: raw.keywords.to },
            }),
        },
      }),
      ...(ranks && { ranks }),
      ...(raw.rival && {
        rival: {
          id: raw.rival.id,
          domain: raw.rival.domain,
          market: raw.rival.market,
          language: raw.rival.language,
          results: {
            total: raw.rival.total,
            rows: raw.rival.rows.map((r) => ({
              latest: { observedAt: r.observedAt, ranks: [r.own, r.other] },
            })),
          },
        },
      }),
      ...(links ? { links: { workspaceId, body: links } } : bought && { linkStock: bought }),
      ...(raw.visibility && {
        visibility: {
          workspaceId,
          // An answer that is not counted yet is counted here by the same rules.
          observations: raw.visibility.answers.map(
            ({ response, citations, brand, mentioned, cited, ...answer }) => ({
              ...answer,
              mentioned: mentioned ?? (!!brand && mentions(response ?? '', brand)),
              cited:
                cited ??
                (citations ?? []).some((url) => {
                  const host = URL.parse(url)?.hostname
                  return !!host && belongsTo(host, domain)
                }),
            }),
          ),
        },
      }),
      local: Array.isArray(raw.areas) ? [] : raw.areas.rows,
      ...(!Array.isArray(raw.areas) && {
        localTotals: { total: raw.areas.total, points: raw.areas.points, top: raw.areas.top },
      }),
      impact: { workspaceId, measurements: raw.impact },
      steps: { workspaceId, items: raw.work.map((task) => task['entry']) },
      work: raw.work.flatMap(({ entry, ...task }) => {
        void entry
        return task['before'] ? [{ ...task, workspaceId, state: taskState(task) }] : []
      }),
    },
  })
}

export async function readSnapshot(
  tx: Tx,
  s: Parameters<typeof reportReadings.read>[1],
  { period, rival }: ReportSnapshotQuery,
) {
  return assemble(tx, await reportReadings.read(tx, s, period, rival), period, Date.now())
}
