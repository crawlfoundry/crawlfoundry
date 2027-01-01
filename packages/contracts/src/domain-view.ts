import { gapStats, segmentBands, sharedTop10, topThree } from './competitor-figures.ts'
import type { Window } from './analytics.ts'
import { windowDays } from './period-data.ts'
import { bestHit, DomainSnapshot, type DomainKeyword } from './market-snapshots.ts'
import { AnyLinkReportDocument, DomainReportDocument } from './market-reports.ts'
import type { DomainReport } from './domain-report.ts'
import type { LinkReport } from './link-report.ts'
import type { Intent, Market } from './keywords.ts'
import type { SerpType } from './rankings.ts'
import {
  isLinkModule,
  type ModuleReason,
  type ModuleStatus,
  type OverviewModule,
  type FigureTrend,
  type ProfileEntity,
  type TrendFigure,
  type SurfacesOpened,
} from './domain-profile.ts'
import { sameMarket } from './documents.ts'
import { inTarget, type MarketTarget } from './market-target.ts'

// Everything the domain overview shows, derived from the saved modules of the
// domain profile (docs/domain-profile.md). Pure functions, no requests.

type DomainDoc = DomainReportDocument
type LinkDoc = AnyLinkReportDocument
type Report<T extends DomainReport['type']> = Extract<DomainReport, { type: T }>
type Links<T extends LinkReport['type']> = Extract<LinkReport, { type: T }>

export type Docs = {
  ranked?: DomainSnapshot | undefined
  paid?: DomainSnapshot | undefined
  lostKeywords?: DomainDoc | undefined
  totals?: DomainDoc | undefined
  history?: DomainDoc | undefined
  pages?: DomainDoc | undefined
  rivals?: DomainDoc | undefined
  gaps: Map<string, DomainDoc>
  linkTotals?: LinkDoc | undefined
  anchors?: LinkDoc | undefined
  referrers?: LinkDoc | undefined
  linkPages?: LinkDoc | undefined
  linkHistory?: LinkDoc | undefined
  linkDays?: LinkDoc | undefined
  linkChanges?: LinkDoc | undefined
  // The saved document behind each reading. An export names it.
  ids: Map<object, string>
  // One folder or page of the domain. Keyword, page and linked page lists hold only
  // its rows, everything else stays a value of the whole domain.
  target?: DocsTarget
}
// How many rows a saved list held before the target was applied, whether it is an
// excerpt and how many rows the supplier knows.
// With a day it is the list fetched for the target itself.
export type Saved = {
  loaded: number
  partial: boolean
  total?: number | undefined
  date?: string | undefined
}
export type DocsTarget = {
  value: MarketTarget
  rankings: Saved | undefined
  pages: Saved | undefined
  links: Saved | undefined
  // The keywords fetched for the target itself. The list of the domain also feeds values
  // of the whole domain, so it stays where it is.
  keywords?: Keywords | undefined
}
export type Keywords = Pick<DomainSnapshot, 'domain' | 'date' | 'rows'>
export const emptyDocs = (): Docs => ({ gaps: new Map(), ids: new Map() })

// The newest document per module of one domain. A full list of organic
// competitors wins over a list filtered to the pool.
export function readDocs(
  documents: readonly { id: string; kind: string; body: unknown }[],
  domain: string,
  market: Market,
): Docs {
  const docs = emptyDocs()
  const newer = (held: { date: string } | undefined, next: { date: string }) =>
    !held || next.date > held.date
  for (const doc of documents) {
    if (doc.kind === 'domainSnapshot') {
      const body = DomainSnapshot.safeParse(doc.body).data
      if (!body || body.domain !== domain || !sameMarket(body.market, market)) continue
      docs.ids.set(body, doc.id)
      const paid = body.delivery === 'purchase' && body.source === 'Paid keywords'
      const key = paid ? 'paid' : 'ranked'
      if (newer(docs[key], body)) docs[key] = body
    } else if (doc.kind === 'domainReport') {
      const body = DomainReportDocument.safeParse(doc.body).data
      if (!body || body.domain !== domain || !sameMarket(body.market, market)) continue
      docs.ids.set(body, doc.id)
      const report = body.report
      if (report.type === 'gap') {
        if (newer(docs.gaps.get(report.rival), body)) docs.gaps.set(report.rival, body)
        continue
      }
      if (report.type === 'rivals') {
        const held = docs.rivals?.report as Report<'rivals'> | undefined
        const filtered = !!report.domains
        if (held && !held.domains && filtered) continue
        if (held && held.domains && !filtered) {
          docs.rivals = body
          continue
        }
      }
      if (newer(docs[report.type], body)) docs[report.type] = body
    } else if (doc.kind === 'linkReport') {
      const body = AnyLinkReportDocument.safeParse(doc.body).data
      if (!body || body.domain !== domain) continue
      const type = body.report.type
      if (
        type === 'linkTotals' ||
        type === 'anchors' ||
        type === 'referrers' ||
        type === 'linkPages' ||
        type === 'linkHistory' ||
        type === 'linkDays' ||
        type === 'linkChanges'
      )
        if (newer(docs[type], body)) docs[type] = body
    }
  }
  return docs
}

export const totalsRow = (d: Docs) => (d.totals?.report as Report<'totals'> | undefined)?.rows[0]
export const historyRows = (d: Docs) => (d.history?.report as Report<'history'> | undefined)?.rows ?? []
export const pageRows = (d: Docs) => (d.pages?.report as Report<'pages'> | undefined)?.rows ?? []
export const rivalRows = (d: Docs) => (d.rivals?.report as Report<'rivals'> | undefined)?.rows ?? []
export const linkSummary = (d: Docs) =>
  (d.linkTotals?.report as Links<'linkTotals'> | undefined)?.rows[0]
export const anchorRows = (d: Docs) => (d.anchors?.report as Links<'anchors'> | undefined)?.rows ?? []
export const referrerRows = (d: Docs) =>
  (d.referrers?.report as Links<'referrers'> | undefined)?.rows ?? []
export const linkPageRows = (d: Docs) =>
  (d.linkPages?.report as Links<'linkPages'> | undefined)?.rows ?? []
export const linkHistoryRows = (d: Docs) =>
  (d.linkHistory?.report as Links<'linkHistory'> | undefined)?.rows ?? []
export const linkDayRows = (d: Docs) => (d.linkDays?.report as Links<'linkDays'> | undefined)?.rows ?? []
export const linkChangeRows = (d: Docs) =>
  (d.linkChanges?.report as Links<'linkChanges'> | undefined)?.rows ?? []
// Daily rows of the shown period: the last span days before the newest row.
export function withinDays<T extends { date: string }>(rows: readonly T[], span: number | Window) {
  if (typeof span !== 'number') return rows.filter((r) => r.date >= span.from && r.date <= span.to)
  const last = rows.at(-1)?.date
  if (!last) return []
  const from = new Date(Date.parse(last) - (span - 1) * 86400000).toISOString().slice(0, 10)
  return rows.filter((r) => r.date >= from)
}
export const gapRows = (d: Docs) =>
  [...d.gaps.values()].flatMap((doc) => {
    const report = doc.report as Report<'gap'>
    return report.rows.map((row) => ({ ...row, rival: report.rival }))
  })

// ---------------------------------------------------------------------------
// Building blocks of the profile: what one purchase renews together.
export const blocks = {
  figures: ['totals', 'history'],
  rankings: ['ranked'],
  ads: ['paid'],
  losses: ['lostKeywords'],
  rivals: ['rivals'],
  pages: ['pages'],
  links: ['linkTotals', 'anchors', 'referrers', 'linkPages', 'linkHistory'],
  // Only fresh on the day of purchase.
  daily: ['linkDays', 'linkChanges'],
} as const satisfies Record<string, readonly OverviewModule[]>
export type Block = keyof typeof blocks
export const blockNames = Object.keys(blocks) as Block[]
export const regularBlocks = blockNames.filter(
  (block) => block !== 'ads' && block !== 'losses' && block !== 'daily',
)
export const blockOf = (module: string): Block | undefined =>
  blockNames.find((block) => (blocks[block] as readonly string[]).includes(module))

export function moduleDate(d: Docs, module: OverviewModule): string | undefined {
  if (module === 'gap') return undefined
  const doc = d[module]
  return doc?.date
}

// Keep a failure on its card when a saved report for this domain and market
// has passed validation. A status alone cannot supply the overview.
export function showOverview(modules: readonly ModuleStatus[], docs: Docs, opened?: SurfacesOpened) {
  if (opened?.domainOverview || modules.some((m) => m.origin === 'library')) return true
  return (
    modules.some((m) => m.state === 'failed') && modules.some((m) => m.day && moduleDate(docs, m.module))
  )
}

// ---------------------------------------------------------------------------
// The state a card shows, from the module states of the profile: running before
// failed before missing, ready blocks are stale while one module is no longer
// fresh. `due` lists the modules a fetch of the block buys.
export type CardStatus = {
  state: 'ready' | 'stale' | 'running' | 'failed' | 'missing'
  date: string | undefined
  due: OverviewModule[]
  since?: number | undefined
  reason?: ModuleReason | undefined
  supplier?: ModuleStatus['supplier']
}
export const lineKey = (line: { module: string; rival?: string | null | undefined }) =>
  line.module + (line.rival ? ':' + line.rival : '')
export function moduleCard(list: readonly ModuleStatus[]): CardStatus {
  let date: string | undefined
  for (const m of list) if (m.day && (!date || m.day > date)) date = m.day
  const failed = list.find((m) => m.state === 'failed')
  // A retry is limited to failed requests. Other missing modules remain
  // selectable in the dialog, and a newer failure never expires a fresh copy.
  const due = list
    .filter((m) => !m.fresh && (failed ? m.state === 'failed' : m.state !== 'running'))
    .map((m) => m.module)
  const running = list.filter((m) => m.state === 'running')
  if (running.length)
    return { state: 'running', date, due, since: Math.min(...running.map((m) => m.since ?? Date.now())) }
  if (failed)
    return {
      state: 'failed',
      date,
      due,
      since: failed.since ?? undefined,
      reason: failed.reason ?? 'unknown',
      ...(failed.supplier && { supplier: failed.supplier }),
    }
  if (!list.length || list.every((m) => m.state === 'missing')) return { state: 'missing', date, due }
  return { state: due.length ? 'stale' : 'ready', date, due }
}
export function blockCard(modules: readonly ModuleStatus[], block: Block) {
  return moduleCard(modules.filter((m) => (blocks[block] as readonly string[]).includes(m.module)))
}

// Where a part saved before the first own fetch came from: an import, another
// website of the customer, or the area that fetched it.
export type PartSource =
  'import' | 'website' | 'backlinks' | 'competitors' | 'keywordResearch' | 'earlier'
export function partSource(m: ModuleStatus, opened: SurfacesOpened): PartSource {
  if (m.origin === 'library') return 'import'
  if (m.own === false) return 'website'
  if (isLinkModule(m.module)) return opened.backlinks ? 'backlinks' : 'earlier'
  if (opened.competitors) return 'competitors'
  if (opened.keywordResearch) return 'keywordResearch'
  return 'earlier'
}
// Blocks already saved, with their newest stand and origin.
export function presentParts(modules: readonly ModuleStatus[], opened: SurfacesOpened) {
  return blockNames.flatMap((block) => {
    const ready = modules.filter(
      (m) => m.state !== 'missing' && m.day && (blocks[block] as readonly string[]).includes(m.module),
    )
    const newest = ready.sort((a, b) => (b.day ?? '').localeCompare(a.day ?? ''))[0]
    return newest?.day ? [{ block, date: newest.day, source: partSource(newest, opened) }] : []
  })
}

// ---------------------------------------------------------------------------
// Short views keep two monthly points unless dates are explicit.
export function monthsBack(span: number) {
  return Math.max(2, Math.ceil(span / 30.44) + 1)
}
export const coarse = (span: number) => span < 60
// Daily rows replace monthly ones up to this period.
export const dailyUpTo = 90
export function withinMonths<T>(rows: readonly T[], day: (r: T) => string, months: number | Window) {
  if (typeof months === 'number') return rows.slice(-months).filter((row) => !!day(row))
  const from = monthKey(months.from)
  const to = monthKey(months.to)
  const inside = (key: string) => key >= from && key <= to
  return rows.filter((row) => inside(monthKey(day(row))))
}
export const monthKey = (day: string) => day.slice(0, 7)

function calendar<T extends { month: string }>(rows: T[], limit: number) {
  const values = new Map(rows.map((row) => [row.month, row]))
  const months = [...values.keys()].sort()
  const first = months[0]
  const last = months.at(-1)
  if (!first || !last) return []
  const cursor = new Date(last)
  const result = []
  while (result.length < limit) {
    const month = cursor.toISOString().slice(0, 10)
    if (month < first) break
    result.push({ month, row: values.get(month) })
    cursor.setUTCMonth(cursor.getUTCMonth() - 1)
  }
  return result.reverse()
}

export function suppliedMonths(rows: { month: string; keywords: number; traffic: number }[]) {
  return calendar(rows, 120).map(({ month, row }) =>
    row
      ? { ...row, missing: null }
      : { month, keywords: null, traffic: null, missing: 'unavailable' as const },
  )
}

// Key figures with a monthly series and the change across the shown months.
export type Series = { day: string; value: number }[]
export type Kpi = {
  key: 'traffic' | 'keywords' | 'value' | 'authority' | 'domains' | 'links'
  value: number | null
  series: Series
  delta: number | null
  block: Block
  // Days or months: the finest series the profile holds for the period.
  grain: 'day' | 'month'
  // The period is shorter than the series: the last two values are shown.
  coarse: boolean
}
export function kpis(d: Docs, span: number, from: string): Kpi[] {
  const totals = totalsRow(d)?.organic
  const history = historyRows(d)
  const links = linkSummary(d)
  const days = span <= dailyUpTo ? linkDayRows(d) : []
  const linkHistory = linkHistoryRows(d)
  const firstMonth = monthKey(from) + '-01'
  const reading = (day: string, value: number | undefined) =>
    value === undefined ? [] : [{ day, value }]
  const make = (
    key: Kpi['key'],
    block: Block,
    value: number | null | undefined,
    months: Series,
    daily: Series = [],
  ): Kpi => {
    // Match the profile while it loads. Daily rows may contain links without
    // authority, so choose the finest series separately for each figure.
    const recentDays = daily.filter((p) => p.day >= from)
    const recentMonths = months.filter((p) => p.day >= firstMonth)
    const useDays =
      recentDays.length >= 2 ||
      (recentMonths.length < 2 && daily.length >= 2) ||
      (months.length < 2 && daily.length === 1)
    const inside = useDays ? recentDays : recentMonths
    const series = inside.length >= 2 ? inside : (useDays ? daily : months).slice(-2)
    return {
      key,
      block,
      value: value ?? series.at(-1)?.value ?? null,
      series,
      delta: series.length >= 2 ? series.at(-1)!.value - series[0]!.value : null,
      grain: useDays ? 'day' : 'month',
      coarse: inside.length < 2 && series.length >= 2,
    }
  }
  const hist = (field: 'traffic' | 'keywords' | 'trafficValueUsd') =>
    history.flatMap((row) => reading(row.month, row.organic?.[field]))
  const link = (
    key: 'authority' | 'domains' | 'links',
    pick: (r: NonNullable<typeof links>) => number | undefined,
  ) =>
    make(
      key,
      'links',
      links && pick(links),
      linkHistory.flatMap((row) => reading(monthKey(row.date) + '-01', pick(row))),
      days.flatMap((row) => reading(row.date, pick(row))),
    )
  return [
    make('traffic', 'figures', totals?.traffic ?? d.ranked?.traffic, hist('traffic')),
    make('keywords', 'figures', totals?.keywords ?? d.ranked?.total, hist('keywords')),
    make('value', 'figures', totals?.trafficValueUsd, hist('trafficValueUsd')),
    link('authority', (r) => (r.rank === undefined ? undefined : Math.round(r.rank / 10))),
    link('domains', (r) => r.domains),
    link('links', (r) => r.links),
  ]
}

// The courses the profile answers for the period replace the series cut from
// the saved documents: daily where days are stored, else months or fetches.
const kpiFigure = {
  traffic: 'traffic',
  keywords: 'keywords',
  value: 'trafficValue',
  authority: 'authority',
  domains: 'domains',
  links: 'backlinks',
} as const satisfies Record<Kpi['key'], TrendFigure>
export function withTrends(list: Kpi[], trends: ReadonlyMap<TrendFigure, FigureTrend>): Kpi[] {
  return list.map((k) => {
    const trend = trends.get(kpiFigure[k.key])
    // The profile and saved documents load independently. A lone fetch must
    // never replace a measured series or be appended as a completed month.
    if (!trend?.points.length || (trend.points.length === 1 && k.series.length > 0)) return k
    // The supplier rank runs from 0 to 1000, the authority from 0 to 100.
    const scale = (v: number) => (k.key === 'authority' ? Math.round(v / 10) : v)
    const series = trend.points.map((p) => ({ day: p.day, value: scale(p.value) }))
    return {
      ...k,
      value: k.value ?? series.at(-1)?.value ?? null,
      series,
      delta: trend.change ? scale(trend.change.to.value) - scale(trend.change.from.value) : null,
      grain: trend.granularity === 'month' ? 'month' : 'day',
      coarse: trend.coarse,
    }
  })
}

export function trendPlaceholder(
  k: Kpi,
  modules: readonly Pick<ModuleStatus, 'module' | 'state' | 'reason'>[],
) {
  if (k.series.length >= 2) return null
  const module = k.block === 'links' ? 'linkHistory' : 'history'
  const status = modules.find((m) => m.module === module)
  if (status?.state === 'running') return 'dvRunningShort'
  if (status?.state === 'cancelled') return 'cancelled'
  // The reason alone says nothing about whether the fetch was charged.
  if (status?.state === 'failed')
    return status.reason === 'unreadable' ? 'dvReasonUnreadable' : 'dvFailed'
  return k.grain === 'month' && k.series.length === 1 ? 'dvNoSeries' : 'dvNoData'
}

// Authority 0 to 100 as on the backlinks page: from 60 strong, from 30 medium.
export type Tone = 'good' | 'warn' | 'bad' | 'neutral'
export const authorityTone = (value: number | null | undefined): Tone =>
  value == null ? 'neutral' : value >= 60 ? 'good' : value >= 30 ? 'warn' : 'bad'
// Keyword difficulty: easy is good.
export const difficultyTone = (value: number | null | undefined): Tone =>
  value == null ? 'neutral' : value < 30 ? 'good' : value < 50 ? 'warn' : 'bad'
export const positionTone = (value: number | null | undefined): Tone =>
  value == null
    ? 'neutral'
    : value <= 3
      ? 'good'
      : value <= 10
        ? 'good'
        : value <= 20
          ? 'warn'
          : 'neutral'
export const spamTone = (value: number | null | undefined): Tone =>
  value == null ? 'neutral' : value >= 60 ? 'bad' : value >= 30 ? 'warn' : 'good'

// ---------------------------------------------------------------------------
// Keywords of the ranked list.
export type Ranked = {
  phrase: string
  position: number
  // Null when the path may not be shown. The host is always known.
  url: string | null
  host: string
  volume: number | null
  traffic: number | null
  difficulty: number | null
  intent: Intent | null
  cpcMinor: number | null
  currency: string | null
  change: { state: 'new' | 'up' | 'down' | 'same'; by: number | null } | null
  serpTypes: SerpType[]
  branded: boolean
  // Page rank of the own page and the average of the result page, 0 to 1000.
  pageRank: number | null
  serpRank: number | null
  pageLinks: number | null
  trend: number[]
}
type Hit = NonNullable<ReturnType<typeof bestHit>>
// A cut address is no page, so it never counts as the start page.
const addressOf = ({ url, cut }: { url: string; cut?: true | undefined }) => ({
  url: cut ? null : url,
  host: new URL(url).hostname,
})
export function namesBrand(row: Pick<DomainKeyword, 'phrase' | 'branded'>, domain: string) {
  const plain = (text: string) => text.toLowerCase().replace(/[\s.-]+/g, '')
  const brand = plain(domain.replace(/^www\./, '').split('.')[0] ?? '')
  return row.branded || (brand.length >= 3 && plain(row.phrase).includes(brand))
}
function rankedOf(row: DomainKeyword, hit: Hit, domain: string): Ranked {
  const change = hit.change
  return {
    phrase: row.phrase,
    position: hit.position,
    ...addressOf(hit),
    volume: row.stats?.volume ?? null,
    traffic: row.traffic ?? null,
    difficulty: row.stats?.difficulty ?? null,
    intent: row.stats?.intent ?? null,
    cpcMinor: row.stats?.cpc?.minor ?? null,
    currency: row.stats?.cpc?.currency ?? null,
    change: change
      ? {
          state: change.state,
          by:
            change.previous !== undefined && hit.absolute !== undefined
              ? change.previous - hit.absolute
              : null,
        }
      : null,
    serpTypes: row.serpTypes ?? row.stats?.serpTypes ?? [],
    branded: namesBrand(row, domain),
    pageRank:
      hit.authority?.name === 'Page rank' && hit.authority.max === 1000 ? hit.authority.value : null,
    serpRank: row.serpLinks?.rank ?? null,
    pageLinks: hit.links?.domains ?? null,
    trend: row.stats?.trend.map((p) => p.volume) ?? [],
  }
}
// With a target: the best hit inside it, also when another page of the domain ranks higher.
export function rankedRows(
  snapshot: Pick<DomainSnapshot, 'domain' | 'rows'> | undefined,
  target?: MarketTarget,
): Ranked[] {
  if (!snapshot) return []
  return snapshot.rows.flatMap((row: DomainKeyword) => {
    const hit = target
      ? row.organic?.find(
          (hit) => (!hit.cut || target.scope === 'host') && inTarget(hit.url, snapshot.domain, target),
        )
      : bestHit(row, snapshot.domain, 'organic')
    return hit ? [rankedOf(row, hit, snapshot.domain)] : []
  })
}

// Entries of the profile lists: the supplier row as saved, for keywords the row
// with the best own hit folded in. The profile checked each row when it saved it.
export function keywordEntity(entity: ProfileEntity, domain: string): Ranked | null {
  const value = entity.value
  if (
    typeof value.phrase !== 'string' ||
    typeof value.position !== 'number' ||
    typeof value.url !== 'string'
  )
    return null
  return rankedOf(value as DomainKeyword, value as Hit, domain)
}
export const entityRow = <T>(entity: ProfileEntity) => entity.value as T

// Bands of the organic positions, the same five as in the competitor analysis.
export const bandLabels = ['1–3', '4–10', '11–20', '21–50', '51–100'] as const
export const bandOf = (position: number) =>
  position <= 3 ? 0 : position <= 10 ? 1 : position <= 20 ? 2 : position <= 50 ? 3 : 4
export { segmentBands }
export type BandMeasure = 'keywords' | 'volume' | 'traffic'
export function bands(d: Docs, rows: Ranked[], measure: BandMeasure) {
  if (measure === 'keywords' && !d.target) {
    const fromTotals = segmentBands(totalsRow(d)?.organic)
    if (fromTotals) return fromTotals
  }
  if (!rows.length) return undefined
  const out = [0, 0, 0, 0, 0]
  for (const row of rows) {
    const add =
      measure === 'keywords' ? 1 : measure === 'volume' ? (row.volume ?? 0) : (row.traffic ?? 0)
    out[bandOf(row.position)]! += add
  }
  return out
}

export const intents = ['commercial', 'informational', 'navigational', 'transactional'] as const
export function intentSplit(rows: Ranked[]) {
  const counts = new Map<Intent, { keywords: number; traffic: number }>()
  for (const row of rows) {
    if (!row.intent) continue
    const entry = counts.get(row.intent) ?? { keywords: 0, traffic: 0 }
    entry.keywords++
    entry.traffic += row.traffic ?? 0
    counts.set(row.intent, entry)
  }
  const total = [...counts.values()].reduce((sum, e) => sum + e.keywords, 0)
  return {
    total,
    rows: intents.map((intent) => ({
      intent,
      keywords: counts.get(intent)?.keywords ?? 0,
      traffic: counts.get(intent)?.traffic ?? 0,
      share: total ? (counts.get(intent)?.keywords ?? 0) / total : 0,
    })),
  }
}

// Histogram of a value in fixed buckets: [label, upper bound inclusive].
export function buckets(values: number[], bounds: readonly number[]) {
  const out = bounds.map(() => 0)
  for (const v of values) {
    const i = bounds.findIndex((b) => v <= b)
    out[i === -1 ? bounds.length - 1 : i]!++
  }
  return out
}
export const difficultyBounds = [14, 29, 49, 69, 100] as const
export const difficultyLabels = ['0–14', '15–29', '30–49', '50–69', '70–100'] as const
export const volumeBounds = [10, 100, 1000, 10000, Infinity] as const
export const volumeLabels = ['≤ 10', '11–100', '101–1.000', '1.001–10.000', '> 10.000'] as const

export function serpCounts(rows: Ranked[]) {
  const counts = new Map<SerpType, { keywords: number; traffic: number }>()
  for (const row of rows)
    for (const type of row.serpTypes) {
      const entry = counts.get(type) ?? { keywords: 0, traffic: 0 }
      entry.keywords++
      entry.traffic += row.traffic ?? 0
      counts.set(type, entry)
    }
  return [...counts.entries()]
    .map(([type, v]) => ({ type, ...v, share: rows.length ? v.keywords / rows.length : 0 }))
    .sort((a, b) => b.keywords - a.keywords)
}

// Domain totals and the visible list have different coverage.
export function movements(d: Docs, rows: Ranked[]) {
  const o = d.target ? undefined : totalsRow(d)?.organic
  const reported = rows.some((row) => row.change)
  if (o && (!reported || [o.new, o.up, o.down, o.lost].some((v) => v != null)))
    return {
      new: o.new ?? null,
      up: o.up ?? null,
      same:
        o.keywords != null && o.new != null && o.up != null && o.down != null
          ? Math.max(0, o.keywords - o.new - o.up - o.down)
          : null,
      down: o.down ?? null,
      lost: o.lost ?? null,
    }
  if (!reported) return undefined
  const out = { new: 0, up: 0, same: 0, down: 0, lost: null }
  for (const row of rows) if (row.change) out[row.change.state]++
  return out
}

// ---------------------------------------------------------------------------
// Opportunities. Click rates by position are a coarse average of organic results,
// used only to rank opportunities against each other.
const ctr = [0.28, 0.16, 0.11, 0.08, 0.06, 0.045, 0.035, 0.028, 0.023, 0.02]
export const clickRate = (position: number) =>
  position <= 10 ? ctr[position - 1]! : position <= 20 ? 0.01 : position <= 50 ? 0.003 : 0.001
export type Zone = 'top' | 'strike' | 'page2' | 'far'
export const zoneOf = (position: number): Zone =>
  position <= 3 ? 'top' : position <= 10 ? 'strike' : position <= 20 ? 'page2' : 'far'
export type Chance = Ranked & { zone: Zone; gain: number; gap: number | null }
// Visits a month more on position 3, for keywords on positions 4 to 20.
export function chances(rows: Ranked[]): Chance[] {
  return rows
    .filter((r) => r.position >= 4 && r.position <= 20 && (r.volume ?? 0) > 0)
    .map((r) => ({
      ...r,
      zone: zoneOf(r.position),
      gain: Math.round((r.volume ?? 0) * (clickRate(3) - clickRate(r.position))),
      gap:
        r.pageRank !== null && r.serpRank !== null ? Math.round((r.serpRank - r.pageRank) / 10) : null,
    }))
    .sort((a, b) => b.gain - a.gain)
}
export function zoneTotals(rows: Ranked[]) {
  const zones: Zone[] = ['top', 'strike', 'page2', 'far']
  return zones.map((zone) => {
    const inZone = rows.filter((r) => zoneOf(r.position) === zone)
    return {
      zone,
      keywords: inZone.length,
      traffic: inZone.reduce((s, r) => s + (r.traffic ?? 0), 0),
      gain:
        zone === 'strike' || zone === 'page2'
          ? inZone.reduce(
              (s, r) => s + Math.max(0, (r.volume ?? 0) * (clickRate(3) - clickRate(r.position))),
              0,
            )
          : 0,
    }
  })
}

// Result page elements that push organic results down.
export const pushing: readonly SerpType[] = [
  'ai_overview',
  'featured_snippet',
  'people_also_ask',
  'local_pack',
  'video',
  'short_videos',
  'images',
  'top_stories',
  'shopping',
  'popular_products',
  'answer_box',
  'discussions_and_forums',
]
// Typical share of clicks an element above the organic results takes away. Coarse
// averages from public click studies, used to weigh the elements against each
// other, never as a measurement of this domain.
export const clickLoss: Partial<Record<SerpType, number>> = {
  ai_overview: 0.3,
  answer_box: 0.3,
  featured_snippet: 0.2,
  local_pack: 0.2,
  shopping: 0.15,
  popular_products: 0.1,
  top_stories: 0.08,
  people_also_ask: 0.05,
  video: 0.05,
  short_videos: 0.05,
  images: 0.04,
  discussions_and_forums: 0.04,
}
// Visits of the top 10 keywords whose result page carries such elements, and the
// visits they probably take away. Several elements on one page add up the way
// independent losses do: 1 − (1 − a)(1 − b).
export function trafficAtRisk(rows: Ranked[]) {
  const top = rows.filter((r) => r.position <= 10)
  const total = top.reduce((s, r) => s + (r.traffic ?? 0), 0)
  const loss = (r: Ranked) => 1 - r.serpTypes.reduce((keep, t) => keep * (1 - (clickLoss[t] ?? 0)), 1)
  const affected = top
    .filter((r) => r.serpTypes.some((t) => pushing.includes(t)))
    .map((r) => ({ ...r, loss: loss(r), lost: (r.traffic ?? 0) * loss(r) }))
  const exposed = affected.reduce((s, r) => s + (r.traffic ?? 0), 0)
  const lost = affected.reduce((s, r) => s + r.lost, 0)
  const byType = pushing
    .map((type) => {
      const hit = affected.filter((r) => r.serpTypes.includes(type))
      // Each page's loss is split across its elements by their weight.
      const share = (r: (typeof affected)[number]) => {
        const sum = r.serpTypes.reduce((s, t) => s + (clickLoss[t] ?? 0), 0)
        return sum ? (clickLoss[type] ?? 0) / sum : 0
      }
      return {
        type,
        keywords: hit.length,
        traffic: hit.reduce((s, r) => s + (r.traffic ?? 0), 0),
        lost: hit.reduce((s, r) => s + r.lost * share(r), 0),
        weight: clickLoss[type] ?? 0,
      }
    })
    .filter((t) => t.keywords > 0)
    .sort((a, b) => b.lost - a.lost || b.keywords - a.keywords)
  return {
    total,
    exposed,
    lost,
    // Share of the top 10 visits the elements probably take away.
    share: total ? lost / total : null,
    exposedShare: total ? exposed / total : null,
    keywords: affected.length,
    byType,
    rows: [...affected].sort((a, b) => b.lost - a.lost),
  }
}

export function brandSplit(rows: Ranked[], isBrand = (row: Ranked) => row.branded) {
  const group = (list: Ranked[]) => {
    const known = list.flatMap((row) => row.traffic ?? [])
    const traffic = list.length && !known.length ? null : known.reduce((a, b) => a + b, 0)
    return { keywords: list.length, traffic }
  }
  const brand = group(rows.filter(isBrand))
  const other = group(rows.filter((row) => !isBrand(row)))
  const { traffic } = brand
  const total = traffic !== null && other.traffic !== null ? traffic + other.traffic : null
  return { brand, other, share: total && traffic !== null ? traffic / total : null }
}

// ---------------------------------------------------------------------------
// Pages.
// A keyword of another report in the shape of the ranked ones.
const otherKeyword = (
  row: { phrase: string; stats?: DomainKeyword['stats'] },
  position: number,
  hit: Parameters<typeof addressOf>[0],
  traffic: number | null,
): Ranked => ({
  phrase: row.phrase,
  position,
  ...addressOf(hit),
  traffic,
  volume: row.stats?.volume ?? null,
  difficulty: row.stats?.difficulty ?? null,
  intent: row.stats?.intent ?? null,
  cpcMinor: row.stats?.cpc?.minor ?? null,
  currency: row.stats?.cpc?.currency ?? null,
  change: null,
  serpTypes: row.stats?.serpTypes ?? [],
  branded: false,
  pageRank: null,
  serpRank: null,
  pageLinks: null,
  trend: row.stats?.trend.map((p) => p.volume) ?? [],
})
export type GapKeyword = Ranked & { rival: string }
// Keywords only competitors rank for: by competitor, and each keyword once with
// the competitor in the best position.
export function gapKeywords(d: Docs, rivals: readonly string[]) {
  const byRival = new Map<string, GapKeyword[]>()
  const best = new Map<string, GapKeyword>()
  const figures = gapStats(
    [...d.gaps.values()].map(({ date, report }) => ({ date, report: report as Report<'gap'> })),
  )
  for (const gap of gapRows(d)) {
    if (!rivals.includes(gap.rival)) continue
    const r = { ...gap, stats: figures.get(gap.phrase.toLowerCase()) }
    const row = { ...otherKeyword(r, r.position, r, r.traffic ?? null), rival: r.rival }
    byRival.set(r.rival, [...(byRival.get(r.rival) ?? []), row])
    const held = best.get(row.phrase)
    if (!held || row.position < held.position) best.set(row.phrase, row)
  }
  return {
    byRival,
    best: [...best.values()].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)),
  }
}
// Keywords with an ad of the domain, the largest search volume first.
export const paidKeywords = (d: Docs, domain: string): Ranked[] =>
  (d.paid?.rows ?? [])
    .flatMap((row) => {
      const hit = bestHit(row, domain, 'paid')
      return hit ? [otherKeyword(row, hit.position, hit, null)] : []
    })
    .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))

export const pathOf = (url: string) => {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return url
  }
}
export const pageHost = (url: string) => new URL(url).hostname.replace(/^www\./, '')
export const pageKey = (url: string) => pageHost(url) + pathOf(url)
function strongest<T extends { url: string }>(rows: T[], value: (row: T) => number | undefined) {
  const by = new Map<string, T>()
  for (const row of rows) {
    const key = pageKey(row.url)
    const held = by.get(key)
    if (!held || (value(row) ?? -1) > (value(held) ?? -1)) by.set(key, row)
  }
  return by
}
export type PageReportRow = ReturnType<typeof pageRows>[number]
// One page of the pages report with the referring domains of the link profile.
export function pageEntry(d: Docs) {
  const linked = strongest(linkPageRows(d), (p) => p.domains)
  return (row: PageReportRow) => {
    const o = row.organic
    const path = pathOf(row.url)
    return {
      url: row.url,
      path,
      keywords: o?.keywords ?? null,
      top10: sharedTop10(o),
      traffic: o?.traffic ?? null,
      valueUsd: o?.trafficValueUsd ?? null,
      up: o?.new != null && o.up != null ? o.new + o.up : null,
      down: o?.down != null && o.lost != null ? o.down + o.lost : null,
      links: linked.get(pageKey(row.url))?.domains ?? null,
    }
  }
}
export function pageList(d: Docs, ranked: Ranked[]) {
  if (d.pages) return [...strongest(pageRows(d), (p) => p.organic?.traffic).values()].map(pageEntry(d))
  const linked = strongest(linkPageRows(d), (p) => p.domains)
  // Without the pages module the ranked keywords group by their page.
  const by = new Map<string, Ranked[]>()
  for (const row of ranked) {
    if (!row.url) continue
    const key = pageKey(row.url)
    const group = by.get(key)
    if (group) group.push(row)
    else by.set(key, [row])
  }
  return [...by.values()]
    .map((list) => ({
      url: list[0]!.url!,
      path: pathOf(list[0]!.url!),
      keywords: list.length,
      top10: list.filter((r) => r.position <= 10).length,
      traffic: list.some((r) => r.traffic !== null)
        ? list.reduce((s, r) => s + (r.traffic ?? 0), 0)
        : null,
      valueUsd: null,
      up: list.some((r) => r.change)
        ? list.filter((r) => r.change?.state === 'up' || r.change?.state === 'new').length
        : null,
      down: list.some((r) => r.change) ? list.filter((r) => r.change?.state === 'down').length : null,
      links: linked.get(pageKey(list[0]!.url!))?.domains ?? null,
    }))
    .sort((a, b) => (b.traffic ?? 0) - (a.traffic ?? 0))
}
export type PageRow = ReturnType<typeof pageList>[number]
export function depthOf(path: string) {
  const parts = path.split('?')[0]!.split('/').filter(Boolean)
  return Math.min(2, parts.length)
}
export const domainTraffic = (d: Docs) => (d.target ? undefined : totalsRow(d)?.organic?.traffic)
export function depthSplit(pages: PageRow[], traffic?: number) {
  const out = [0, 1, 2].map((depth) => ({ depth, pages: 0, traffic: 0 }))
  for (const p of pages) {
    const entry = out[depthOf(p.path)]!
    entry.pages++
    entry.traffic += p.traffic ?? 0
  }
  const rest = (traffic ?? 0) - out.reduce((sum, d) => sum + d.traffic, 0)
  return rest > 0 ? [...out, { depth: 3, pages: null, traffic: rest }] : out
}

// ---------------------------------------------------------------------------
// Links.
export function strength(rows: { rank?: number | undefined }[]) {
  const bins = Array.from({ length: 10 }, () => 0)
  let strong = 0
  let medium = 0
  let weak = 0
  for (const row of rows) {
    if (row.rank === undefined) continue
    const value = Math.round(row.rank / 10)
    bins[Math.min(9, Math.floor(value / 10))]!++
    if (value >= 60) strong++
    else if (value >= 30) medium++
    else weak++
  }
  return { bins, strong, medium, weak, known: strong + medium + weak }
}

// History: derived monthly figures.
export function historySeries(d: Docs, months: number | Window) {
  const rows = historyRows(d)
  const series =
    typeof months === 'number'
      ? calendar(rows, months)
      : calendar(
          withinMonths(rows, (row) => row.month, months),
          120,
        )
  return series.map(({ month, row }) => {
    const o = row?.organic
    const keywords = o?.keywords ?? null
    const share = (part: number | null) => (part !== null && keywords ? part / keywords : null)
    return {
      day: month,
      traffic: o?.traffic ?? null,
      keywords,
      paidTraffic: row?.paid?.traffic ?? null,
      paidKeywords: row?.paid?.keywords ?? null,
      valueUsd: o?.trafficValueUsd ?? null,
      gained: o ? (o.new ?? null) : null,
      lost: o ? (o.lost ?? null) : null,
      up: o?.up ?? null,
      down: o?.down ?? null,
      churn: keywords && o?.new != null && o.lost != null ? (o.new + o.lost) / keywords : null,
      top3: share(topThree(o)),
      top10: share(sharedTop10(o)),
      perKeyword: o?.traffic != null && keywords ? o.traffic / keywords : null,
      perVisit: o?.trafficValueUsd != null && o.traffic ? o.trafficValueUsd / o.traffic : null,
      bands: segmentBands(o) ?? null,
      strike: o ? (o.pos4_10 ?? null) : null,
      page2: o ? (o.pos11_20 ?? null) : null,
    }
  })
}
export type HistoryPoint = ReturnType<typeof historySeries>[number]
// Month on month change of a figure.
export function steps(points: HistoryPoint[], pick: (p: HistoryPoint) => number | null) {
  return points.map((p, i) => {
    const now = pick(p)
    const before = i > 0 ? pick(points[i - 1]!) : null
    return { day: p.day, value: now !== null && before !== null ? now - before : null }
  })
}
// Traffic of each calendar month this year against the same month a year before.
export function yearOverYear(d: Docs) {
  const rows = historyRows(d)
  const by = new Map(rows.map((r) => [r.month.slice(0, 7), r.organic?.traffic ?? null]))
  const last = rows.at(-1)?.month
  if (!last) return []
  const [y, m] = last.split('-').map(Number) as [number, number]
  return Array.from({ length: 6 }, (_, i) => {
    const date = new Date(Date.UTC(y, m - 1 - (5 - i), 1))
    const key = date.toISOString().slice(0, 7)
    const prior = new Date(Date.UTC(date.getUTCFullYear() - 1, date.getUTCMonth(), 1))
    return {
      day: key + '-01',
      now: by.get(key) ?? null,
      before: by.get(prior.toISOString().slice(0, 7)) ?? null,
    }
  })
}

// ---------------------------------------------------------------------------
// Moves and shares.
// Links by their anchor: naming the brand or address, empty and all others.
export function anchorKinds(rows: readonly { anchor: string | null; links: number }[], domain: string) {
  const name = domain.split('.')[0]!.toLowerCase()
  const out = { brand: 0, empty: 0, other: 0 }
  for (const r of rows) {
    const text = r.anchor?.toLowerCase()
    out[!text ? 'empty' : text.includes(name) || text.includes('http') ? 'brand' : 'other'] += r.links
  }
  return out
}
// Pages with moved keywords, the most movement first.
export const pageMoves = (pages: readonly PageRow[]) =>
  pages
    .filter((p) => (p.up ?? 0) + (p.down ?? 0) > 0)
    .sort((a, b) => (b.up ?? 0) + (b.down ?? 0) - (a.up ?? 0) - (a.down ?? 0))
// How much of the traffic the strongest pages get. Undefined without any traffic.
export function concentration(pages: readonly PageRow[], traffic?: number) {
  const sorted = pages.flatMap((p) => p.traffic ?? []).sort((a, b) => b - a)
  const total = Math.max(
    traffic ?? 0,
    sorted.reduce((s, v) => s + v, 0),
  )
  if (!sorted.length || !total) return undefined
  return { sorted, share: (n: number) => sorted.slice(0, n).reduce((s, v) => s + v, 0) / total }
}
// Chances with a known authority of the own page and the result page, the widest gap first.
export function authorityGap(rows: Ranked[]) {
  const known = chances(rows).filter((r) => r.gap !== null)
  if (!known.length) return undefined
  return {
    average: Math.round(known.reduce((s, r) => s + r.gap!, 0) / known.length),
    rows: known.sort((a, b) => b.gap! - a.gap!),
  }
}
// Gained and lost in the period: domains when the index states them, links otherwise.
export function dailyMoves(d: Docs, span: number | Window) {
  const rows = withinDays(linkChangeRows(d), span)
  const sum = (pick: (r: (typeof rows)[number]) => number | undefined) =>
    rows.reduce((s, r) => s + (pick(r) ?? 0), 0)
  const byDomain =
    rows.length === (typeof span === 'number' ? span : windowDays(span)) &&
    rows.every((r) => r.newDomains != null && r.lostDomains != null)
  return {
    rows,
    byDomain,
    gained: byDomain ? sum((r) => r.newDomains) : sum((r) => r.newLinks),
    lost: byDomain ? sum((r) => r.lostDomains) : sum((r) => r.lostLinks),
  }
}
