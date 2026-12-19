import {
  belongsTo,
  bestHit,
  DomainSnapshot,
  type DomainKeyword,
} from '@crawlfoundry/contracts/market-snapshots'
import { AnyLinkReportDocument, DomainReportDocument } from '@crawlfoundry/contracts/market-reports'
import type { DomainReport, DomainSegment } from '@crawlfoundry/contracts/domain-report'
import type { LinkReport } from '@crawlfoundry/contracts/link-report'
import type { Intent, Market } from '@crawlfoundry/contracts/keywords'
import type { SerpType } from '@crawlfoundry/contracts/rankings'
import { isFresh, type OverviewModule } from '@crawlfoundry/contracts/domain-profile'
import { sameMarket } from '@crawlfoundry/contracts/documents'

// Everything the domain overview shows, derived from the saved modules of the
// domain profile (docs/domain-profile.md). Pure functions, no requests.

type DomainDoc = DomainReportDocument
type LinkDoc = AnyLinkReportDocument
type Report<T extends DomainReport['type']> = Extract<DomainReport, { type: T }>
type Links<T extends LinkReport['type']> = Extract<LinkReport, { type: T }>

export type Docs = {
  ranked?: DomainSnapshot | undefined
  paid?: DomainSnapshot | undefined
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
}
export const emptyDocs = (): Docs => ({ gaps: new Map() })

// The newest document per module of one domain. A full list of organic
// competitors wins over a list filtered to the pool.
export function readDocs(
  documents: readonly { kind: string; body: unknown }[],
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
      const paid = body.delivery === 'purchase' && body.source === 'Paid keywords'
      const key = paid ? 'paid' : 'ranked'
      if (newer(docs[key], body)) docs[key] = body
    } else if (doc.kind === 'domainReport') {
      const body = DomainReportDocument.safeParse(doc.body).data
      if (!body || body.domain !== domain || !sameMarket(body.market, market)) continue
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
export function withinDays<T extends { date: string }>(rows: readonly T[], span: number) {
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
  rivals: ['rivals'],
  pages: ['pages'],
  links: ['linkTotals', 'anchors', 'referrers', 'linkPages', 'linkHistory'],
  // Daily links with gained and lost. Fresh only on the day of purchase, so
  // it is bought on request and never by the head button.
  daily: ['linkDays', 'linkChanges'],
} as const satisfies Record<string, readonly OverviewModule[]>
export type Block = keyof typeof blocks
export const blockNames = Object.keys(blocks) as Block[]
export const blockOf = (module: string): Block | undefined =>
  blockNames.find((block) => (blocks[block] as readonly string[]).includes(module))

// Whether the domain overview fetched this domain itself. Parts that came from
// Backlinks, the competitor analysis or keyword research alone keep the empty
// state. Until the profile names the origin of an observation, the ranked
// keywords stand for it: only the domain overview orders them.
export function overviewFetched(d: Docs) {
  return d.ranked !== undefined
}

// Where a block present before the first own fetch came from.
export const partSource = {
  figures: 'competitors',
  rankings: 'overview',
  rivals: 'competitors',
  pages: 'competitors',
  links: 'backlinks',
  daily: 'backlinks',
} as const satisfies Record<Block, 'competitors' | 'backlinks' | 'overview'>

// Blocks already saved from other areas, with their stand.
export function presentParts(states: Record<Block, BlockState>) {
  return blockNames.flatMap((block) => {
    const s = states[block]
    return s.state !== 'missing' && s.date ? [{ block, date: s.date, fresh: s.state === 'fresh' }] : []
  })
}

export function moduleDate(d: Docs, module: OverviewModule): string | undefined {
  if (module === 'gap') return undefined
  const doc = d[module]
  return doc?.date
}

export type BlockState = {
  state: 'fresh' | 'stale' | 'missing'
  date: string | undefined
  // Modules to buy for a current block: missing or no longer fresh.
  due: OverviewModule[]
}

// ---------------------------------------------------------------------------
// The state a card shows. Today it is derived here from the saved modules and
// the orders of this page view. Once the profile reports ready, running, failed
// and missing per module, only `cardStatus` reads that answer instead.
export type Run = {
  module: OverviewModule
  rival?: string | undefined
  at: number
  // Set once the order failed or did not arrive in time.
  reason?: 'timeout' | 'order' | undefined
}
// An order counts as running for ten minutes at most.
export const runLimit = 600000
export type CardStatus = {
  state: 'ready' | 'stale' | 'running' | 'failed' | 'missing'
  date: string | undefined
  due: OverviewModule[]
  since?: number | undefined
  reason?: Run['reason']
}
export const runKey = (run: { module: string; rival?: string | undefined }) =>
  run.module + (run.rival ? ':' + run.rival : '')
export function cardStatus(
  state: Pick<BlockState, 'state' | 'date' | 'due'>,
  runs: readonly Run[],
  now: number,
): CardStatus {
  const mine = runs.filter((r) => state.due.includes(r.module))
  const open = mine.filter((r) => !r.reason && now - r.at < runLimit)
  if (open.length) return { ...state, state: 'running', since: Math.min(...open.map((r) => r.at)) }
  const failed = mine.find((r) => r.reason || now - r.at >= runLimit)
  if (failed) return { ...state, state: 'failed', reason: failed.reason ?? 'timeout' }
  return { ...state, state: state.state === 'fresh' ? 'ready' : state.state }
}
export function blockState(d: Docs, block: Block, own: boolean, today: string): BlockState {
  let date: string | undefined
  const due: OverviewModule[] = []
  for (const module of blocks[block]) {
    const day = moduleDate(d, module)
    if (day && (!date || day > date)) date = day
    if (!day || !isFresh(module, own, day, today)) due.push(module)
  }
  return {
    state: !date ? 'missing' : due.length ? 'stale' : 'fresh',
    date,
    due,
  }
}

// ---------------------------------------------------------------------------
// Time: the period of the head as calendar months of the monthly histories.
// Shorter periods than two months keep the last two monthly points, a monthly
// series cannot be cut finer. `coarse` tells the tooltip to say so.
export function monthsBack(span: number) {
  return Math.max(2, Math.ceil(span / 30.44) + 1)
}
export const coarse = (span: number) => span < 60
// Daily rows replace monthly ones up to this period.
export const dailyUpTo = 90
export function withinMonths<T>(rows: readonly T[], day: (row: T) => string, months: number) {
  return rows.slice(-months).filter((row) => !!day(row))
}
export const monthKey = (day: string) => day.slice(0, 7)

// Key figures with a monthly series and the change across the shown months.
export type Series = { day: string; value: number | null }[]
export type Kpi = {
  key: 'traffic' | 'keywords' | 'value' | 'authority' | 'domains' | 'links'
  value: number | null
  series: Series
  delta: number | null
  block: Block
  // Days or months: the finest series the profile holds for the period.
  grain: 'day' | 'month'
}
const changeOf = (series: Series) => {
  const known = series.filter((p): p is { day: string; value: number } => p.value !== null)
  if (known.length < 2) return null
  return known.at(-1)!.value - known[0]!.value
}
export function kpis(d: Docs, span: number): Kpi[] {
  const months = monthsBack(span)
  const totals = totalsRow(d)?.organic
  const history = withinMonths(historyRows(d), (r) => r.month, months)
  const links = linkSummary(d)
  const days = span <= dailyUpTo ? withinDays(linkDayRows(d), span) : []
  const daily = days.length > 1
  const linkHistory = withinMonths(linkHistoryRows(d), (r) => r.date, months)
  const hist = (pick: (s: DomainSegment | undefined) => number | undefined): Series =>
    history.map((row) => ({ day: row.month, value: pick(row.organic) ?? null }))
  type LinkRow = { date: string; rank?: number | undefined; domains?: number | undefined; links: number }
  const linkSeries = (pick: (r: LinkRow) => number | undefined): Series =>
    daily
      ? days.map((row) => ({ day: row.date, value: pick(row) ?? null }))
      : linkHistory.map((row) => ({ day: row.date.slice(0, 8) + '01', value: pick(row) ?? null }))
  const make = (
    key: Kpi['key'],
    block: Block,
    value: number | null | undefined,
    series: Series,
  ): Kpi => ({
    key,
    block,
    value: value ?? series.at(-1)?.value ?? null,
    series,
    delta: changeOf(series),
    grain: block === 'links' && daily ? 'day' : 'month',
  })
  return [
    make(
      'traffic',
      'figures',
      totals?.traffic ?? d.ranked?.traffic,
      hist((s) => s?.traffic),
    ),
    make(
      'keywords',
      'figures',
      totals?.keywords ?? d.ranked?.total,
      hist((s) => s?.keywords),
    ),
    make(
      'value',
      'figures',
      totals?.trafficValueUsd,
      hist((s) => s?.trafficValueUsd),
    ),
    make(
      'authority',
      'links',
      links?.rank === undefined ? undefined : Math.round(links.rank / 10),
      linkSeries((r) => (r.rank === undefined ? undefined : Math.round(r.rank / 10))),
    ),
    make(
      'domains',
      'links',
      links?.domains,
      linkSeries((r) => r.domains),
    ),
    make(
      'links',
      'links',
      links?.links,
      linkSeries((r) => r.links),
    ),
  ]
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
  url: string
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
export function rankedRows(snapshot: DomainSnapshot | undefined): Ranked[] {
  if (!snapshot) return []
  return snapshot.rows.flatMap((row: DomainKeyword) => {
    const hit = bestHit(row, snapshot.domain, 'organic')
    if (!hit) return []
    const change = hit.change
    return [
      {
        phrase: row.phrase,
        position: hit.position,
        url: hit.url,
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
        branded: row.branded ?? false,
        pageRank:
          hit.authority?.name === 'Page rank' && hit.authority.max === 1000 ? hit.authority.value : null,
        serpRank: row.serpLinks?.rank ?? null,
        pageLinks: hit.links?.domains ?? null,
        trend: row.stats?.trend.map((p) => p.volume) ?? [],
      },
    ]
  })
}

// Bands of the organic positions, the same five as in the competitor analysis.
export const bandLabels = ['1–3', '4–10', '11–20', '21–50', '51–100'] as const
export const bandOf = (position: number) =>
  position <= 3 ? 0 : position <= 10 ? 1 : position <= 20 ? 2 : position <= 50 ? 3 : 4
export function segmentBands(s: DomainSegment | undefined) {
  if (!s) return undefined
  const v = (x: number | undefined) => x ?? 0
  const bands = [
    v(s.pos1) + v(s.pos2_3),
    v(s.pos4_10),
    v(s.pos11_20),
    v(s.pos21_30) + v(s.pos31_40) + v(s.pos41_50),
    v(s.pos51_100),
  ]
  return bands.some((b) => b > 0) ? bands : undefined
}
export type BandMeasure = 'keywords' | 'volume' | 'traffic'
export function bands(d: Docs, rows: Ranked[], measure: BandMeasure) {
  if (measure === 'keywords') {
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

// Movement of the ranked keywords since the supplier's previous check, with
// the lost ones of the key figures.
export function movements(d: Docs, rows: Ranked[]) {
  const out = { new: 0, up: 0, same: 0, down: 0, lost: totalsRow(d)?.organic?.lost ?? null }
  let seen = false
  for (const row of rows) {
    if (!row.change) continue
    seen = true
    out[row.change.state]++
  }
  if (!seen) {
    const o = totalsRow(d)?.organic
    if (!o) return undefined
    return { new: o.new ?? 0, up: o.up ?? 0, same: null, down: o.down ?? 0, lost: o.lost ?? null }
  }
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

export function brandSplit(rows: Ranked[]) {
  const brand = rows.filter((r) => r.branded)
  const sum = (list: Ranked[]) => list.reduce((s, r) => s + (r.traffic ?? 0), 0)
  const total = sum(rows)
  return {
    brand: { keywords: brand.length, traffic: sum(brand) },
    other: { keywords: rows.length - brand.length, traffic: total - sum(brand) },
    share: total ? sum(brand) / total : null,
  }
}

// ---------------------------------------------------------------------------
// Pages.
export const pathOf = (url: string) => {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return url
  }
}
export function pageList(d: Docs, ranked: Ranked[]) {
  const linked = new Map(linkPageRows(d).map((p) => [pathOf(p.url), p]))
  const fromReport = pageRows(d)
  if (fromReport.length)
    return fromReport.map((row) => {
      const o = row.organic
      const path = pathOf(row.url)
      return {
        url: row.url,
        path,
        keywords: o?.keywords ?? null,
        top10: o ? (o.pos1 ?? 0) + (o.pos2_3 ?? 0) + (o.pos4_10 ?? 0) : null,
        traffic: o?.traffic ?? null,
        valueUsd: o?.trafficValueUsd ?? null,
        up: o ? (o.new ?? 0) + (o.up ?? 0) : null,
        down: o ? (o.down ?? 0) + (o.lost ?? 0) : null,
        links: linked.get(path)?.domains ?? null,
      }
    })
  // Without the pages module the ranked keywords group by their page.
  const by = new Map<string, Ranked[]>()
  for (const row of ranked) by.set(row.url, [...(by.get(row.url) ?? []), row])
  return [...by.entries()]
    .map(([url, list]) => ({
      url,
      path: pathOf(url),
      keywords: list.length,
      top10: list.filter((r) => r.position <= 10).length,
      traffic: list.reduce((s, r) => s + (r.traffic ?? 0), 0),
      valueUsd: null,
      up: list.filter((r) => r.change?.state === 'up' || r.change?.state === 'new').length,
      down: list.filter((r) => r.change?.state === 'down').length,
      links: linked.get(pathOf(url))?.domains ?? null,
    }))
    .sort((a, b) => (b.traffic ?? 0) - (a.traffic ?? 0))
}
export type PageRow = ReturnType<typeof pageList>[number]
export function depthOf(path: string) {
  const parts = path.split('?')[0]!.split('/').filter(Boolean)
  return Math.min(2, parts.length)
}
export function depthSplit(pages: PageRow[]) {
  const out = [0, 1, 2].map((depth) => ({ depth, pages: 0, traffic: 0 }))
  for (const p of pages) {
    const entry = out[depthOf(p.path)]!
    entry.pages++
    entry.traffic += p.traffic ?? 0
  }
  return out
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

// ---------------------------------------------------------------------------
// History: derived monthly figures.
export function historySeries(d: Docs, months: number) {
  const rows = withinMonths(historyRows(d), (r) => r.month, months)
  return rows.map((row) => {
    const o = row.organic
    const keywords = o?.keywords ?? null
    const bandsOf = segmentBands(o)
    const top3 = bandsOf?.[0] ?? null
    const top10 = bandsOf ? bandsOf[0]! + bandsOf[1]! : null
    return {
      day: row.month,
      traffic: o?.traffic ?? null,
      keywords,
      paidTraffic: row.paid?.traffic ?? null,
      paidKeywords: row.paid?.keywords ?? null,
      valueUsd: o?.trafficValueUsd ?? null,
      gained: o ? (o.new ?? null) : null,
      lost: o ? (o.lost ?? null) : null,
      churn: o && keywords ? ((o.new ?? 0) + (o.lost ?? 0)) / keywords : null,
      top3: top3 !== null && keywords ? top3 / keywords : null,
      top10: top10 !== null && keywords ? top10 / keywords : null,
      perKeyword: o?.traffic != null && keywords ? o.traffic / keywords : null,
      perVisit: o?.trafficValueUsd != null && o.traffic ? o.trafficValueUsd / o.traffic : null,
      bands: bandsOf ?? null,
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
// The field: the domain and its organic competitors.
export type FieldEntry = {
  domain: string
  self: boolean
  keywords: number | null
  traffic: number | null
  authority: number | null
  domains: number | null
}
export function median(values: number[]) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
export function standing(field: FieldEntry[], pick: (e: FieldEntry) => number | null) {
  const known = field.filter((e) => pick(e) !== null)
  const sorted = [...known].sort((a, b) => pick(b)! - pick(a)!)
  const self = field.find((e) => e.self)
  const own = self ? pick(self) : null
  const others = known.filter((e) => !e.self).map((e) => pick(e)!)
  return {
    own,
    median: median(others),
    rank: self && own !== null ? sorted.indexOf(self) + 1 : null,
    of: sorted.length,
    leader: sorted[0] ?? null,
    values: known.map((e) => ({ domain: e.domain, self: e.self, value: pick(e)! })),
  }
}
export function sharedTop10(s: DomainSegment | undefined) {
  if (!s) return null
  return (s.pos1 ?? 0) + (s.pos2_3 ?? 0) + (s.pos4_10 ?? 0)
}

// Hosts of competitors: platforms never count.
export const sameSite = (a: string, b: string) => belongsTo(a, b) || belongsTo(b, a)

// The compared domains. The pool of the competitor analysis is the one source:
// for the own website its confirmed hosts, otherwise the strongest organic
// competitors the pool does not hide. Once the profile names the comparison
// itself, only this function reads it.
export const fieldSize = 7
export function comparedHosts(
  rivals: readonly string[],
  stateOf: (host: string) => 'confirmed' | 'suggested' | 'hidden' | undefined,
  confirmed: readonly string[],
  own: boolean,
) {
  const shown = rivals.filter((r) => stateOf(r) !== 'hidden')
  if (own && confirmed.length) {
    const first = shown.filter((r) => stateOf(r) === 'confirmed')
    const rest = confirmed.filter((h) => !first.some((r) => sameSite(r, h)))
    return [...first, ...rest].slice(0, fieldSize)
  }
  return shown.slice(0, fieldSize)
}

// ---------------------------------------------------------------------------
// Full lists: 20 rows a page, sorted by one column and filtered by text. The
// profile delivers whole modules today, so the page is cut here. Paged answers
// of the profile replace the body of `listPage` alone.
export const pageSize = 20
export type ListQuery = {
  page?: number | undefined
  sort?: string | undefined
  filter?: string | undefined
}
export function listPage<T>(
  rows: readonly T[],
  query: ListQuery,
  sorts: Record<string, (row: T) => number | string>,
  text: (row: T) => string,
  fallback: string,
) {
  const wanted = query.sort?.replace(/^-/, '')
  const column = wanted && sorts[wanted] ? wanted : fallback.replace(/^-/, '')
  const descending = wanted && sorts[wanted] ? query.sort!.startsWith('-') : fallback.startsWith('-')
  const needle = query.filter?.trim().toLowerCase()
  const kept = needle ? rows.filter((r) => text(r).toLowerCase().includes(needle)) : [...rows]
  const pick = sorts[column]
  if (pick)
    kept.sort((a, b) => {
      const x = pick(a)
      const y = pick(b)
      const order =
        typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
      return descending ? -order : order
    })
  const pages = Math.max(1, Math.ceil(kept.length / pageSize))
  const page = Math.min(pages, Math.max(1, query.page ?? 1))
  return {
    rows: kept.slice((page - 1) * pageSize, page * pageSize),
    total: kept.length,
    page,
    column,
    descending,
  }
}
