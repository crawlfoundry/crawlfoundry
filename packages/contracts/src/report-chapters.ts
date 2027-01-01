import type { MissingReason } from './agent/common.ts'
import type { Window } from './analytics.ts'
import type { Report, ReportChapter, ReportChart, ReportTable } from './documents.ts'
import type { SerpType } from './keywords.ts'
import {
  calendarDay,
  measuredWindow,
  samePeriod,
  type GoogleReport,
  type Ranked,
  type SearchResult,
  type TrafficReport,
} from './monitoring.ts'
import type { TimelinePoint } from './rankings.ts'
import {
  measurementSource,
  reportDay,
  reportLinks,
  reportParts,
  reportPeriod,
  reportSections,
  reportWindow,
  type ReportReadings,
  type ReportSelection,
  type ReportSite,
} from './report-parts.ts'
import {
  missingSection,
  ReportPartKey,
  reportPartTypes,
  type ReportPart,
  type ReportSection,
} from './report-sections.ts'
import {
  reportText,
  serpNames,
  type ReportLabel,
  type ReportLanguage,
  type ReportTranslate,
} from './report-text.ts'
import { providerName } from './provider-names.ts'
import { strongestOrigin } from './visibility.ts'

// Chapters of a report with their tables and charts. The create dialog, scheduled editions,
// the API and agents build them here from the same stored readings.
export type ReportDepth = NonNullable<Report['depth']>
export type ReportTheme = NonNullable<Report['theme']>
export type ReportSource =
  'googleSearch' | 'rankings' | 'visitors' | 'audit' | 'domains' | 'visibility' | 'local' | 'work'

// The eight sources of the reports page, in the order of the data board and the modal.
export const reportSources: ReportSource[] = [
  'googleSearch',
  'rankings',
  'visitors',
  'audit',
  'domains',
  'visibility',
  'local',
  'work',
]
// The chapters of each source in the order the report shows them.
export const sourceChapters: Record<ReportSource, readonly ReportChapter[]> = {
  googleSearch: ['search', 'searchPages'],
  rankings: ['rankShare', 'movers', 'nearFirst', 'newLost', 'cannibal', 'serpFeatures'],
  visitors: ['visitors', 'vitals'],
  audit: ['health'],
  domains: ['rivals', 'links'],
  visibility: ['ai'],
  local: ['local'],
  work: ['work'],
}
// What a connection may be kept from, each with its chapters. Competitors and links have rights
// and agreements of their own.
export const reportGroups = [
  'googleSearch',
  'rankings',
  'visitors',
  'audit',
  'rivals',
  'links',
  'visibility',
  'local',
  'work',
] as const
export type ReportGroup = (typeof reportGroups)[number]
export const groupChapters = (group: ReportGroup): readonly ReportChapter[] =>
  group === 'rivals' || group === 'links' ? [group] : sourceChapters[group]
// The modules a chapter needs. An audit and finished tasks belong to every website.
const chapterModules: Partial<Record<ReportChapter, readonly string[]>> = {
  search: ['googleSearch'],
  searchPages: ['googleSearch'],
  rankShare: ['keywords'],
  movers: ['keywords'],
  nearFirst: ['keywords'],
  newLost: ['keywords'],
  cannibal: ['keywords'],
  serpFeatures: ['keywords'],
  visitors: ['monitoring'],
  vitals: ['monitoring'],
  rivals: ['competition', 'keywords'],
  links: ['backlinks'],
  ai: ['visibility'],
  local: ['keywords'],
}
export const chapterOn = (chapter: ReportChapter, modules: readonly string[] | undefined) =>
  (chapterModules[chapter] ?? []).every((module) => modules?.includes(module))
export const partOn = (key: ReportPartKey, modules: readonly string[] | undefined) =>
  chapterOn(partChapter[key], modules)
export const chapterSource = (chapter: ReportChapter) =>
  reportSources.find((source) => sourceChapters[source].includes(chapter)) ?? null
export const allChapters: ReportChapter[] = [
  'summary',
  ...reportSources.flatMap((source) => sourceChapters[source]),
]
// Chapters that consist of changes, those whose figures know the ones before, and those that only
// know the present, so "Changes" leaves them out.
const happened = new Set<ReportChapter>(['movers', 'newLost', 'work'])
const compared = new Set<ReportChapter>(['summary', 'search', 'visitors'])
const present = new Set<ReportChapter>(['rankShare', 'health', 'rivals', 'ai', 'local'])
const inChanges = new Set<ReportChapter>([...happened, ...compared, ...present, 'links'])
export const chapterLabels = {
  summary: 'rsChSummary',
  rankShare: 'rsChRankShare',
  movers: 'rsChMovers',
  newLost: 'rsChNewLost',
  nearFirst: 'rsChNearFirst',
  cannibal: 'rsChCannibal',
  serpFeatures: 'rsChSerp',
  search: 'rsChSearch',
  searchPages: 'rsChSearchPages',
  visitors: 'rsChVisitors',
  health: 'rsChHealth',
  vitals: 'rsChVitals',
  rivals: 'rsChRivals',
  links: 'rsChLinks',
  ai: 'rsChAi',
  local: 'rsChLocal',
  work: 'rsChWork',
} as const satisfies Record<ReportChapter, ReportLabel>
export const sourceLabels = {
  googleSearch: 'rsSrcSearch',
  rankings: 'rsSrcRankings',
  visitors: 'rsSrcVisitors',
  audit: 'rsSrcAudit',
  domains: 'rsSrcDomains',
  visibility: 'rsSrcAi',
  local: 'rsSrcLocal',
  work: 'rsSrcWork',
} as const satisfies Record<ReportSource, ReportLabel>

// The ranking part of the readings, already limited to the period of the report.
export type RankReadings = {
  // The largest changes since the start of the period, as in the rankings. Without a measurement
  // there since the one before. An unconfirmed loss is no change. now is null beyond the depth.
  moved: {
    up: number
    down: number
    since?: 'start' | 'previous'
    rows: { phrase: string; before: number | null; now: number | null; depth?: number | null }[]
  }
  near: { total: number; rows: { phrase: string; position: number; url: string | null }[] }
  // Against the same measurement. A lost keyword has no position.
  fresh: { total: number; rows: { phrase: string; position: number | null; url: string | null }[] }
  lost: { total: number; rows: { phrase: string; url: string | null }[] }
  cannibal: {
    total: number
    rows: {
      phrase: string
      position: number | null
      urls: { url: string; position: number }[]
      switches?: { from: string | null; to: string }[] | undefined
    }[]
  }
  serp: {
    analyzed: number
    features: { type: SerpType; keywords: number; share: number; own: number | null }[]
  }
  timeline: Pick<TimelinePoint, 'day' | 'groups' | 'notFound' | 'beyond'>[]
}

// What a chapter with figures still lacks: the values before, or the table behind the figures.
export const reportGaps = ['previous', 'table'] as const
export type ReportGap = (typeof reportGaps)[number]
export type BuiltChapter = {
  chapter: ReportChapter
  source: ReportSource | null
  period: Window
  section: ReportSection
  gaps?: ReportGap[]
}

const partChapter = {
  googleSearch: 'search',
  monitoring: 'visitors',
  vitals: 'vitals',
  audit: 'health',
  keywords: 'rankShare',
  competition: 'rivals',
  backlinks: 'links',
  visibility: 'ai',
  work: 'work',
} as const satisfies Record<ReportPartKey, ReportChapter>

// A chosen chapter without data keeps its place with a short note. Details such as the largest
// changes only appear with data.
const noted = new Set<ReportChapter>([...Object.values(partChapter), 'local'])
export function chapterNote(
  chapter: ReportChapter,
  site: ReportSite,
  period: Window,
  language: ReportLanguage,
): BuiltChapter[] {
  if (chapter === 'work' || !noted.has(chapter) || !chapterOn(chapter, site.modules)) return []
  const key = ReportPartKey.options.find((part) => partChapter[part] === chapter)
  const heading = reportText(language)(chapterLabels[chapter])
  return [
    {
      chapter,
      source: chapterSource(chapter),
      period,
      section: {
        ...missingSection(heading, period, language),
        chapter,
        ...(key && { part: reportPartTypes[key] }),
      },
    },
  ]
}

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + '…' : text)
// Each bucket averages the measured days only.
function buckets(days: { date: string; value: number | null }[]) {
  const size = Math.max(1, Math.ceil(days.length / 24))
  const labels: string[] = []
  const values: (number | null)[] = []
  for (let i = 0; i < days.length; i += size) {
    const slice = days.slice(i, i + size)
    const known = slice.map((d) => d.value).filter((v): v is number => v !== null)
    labels.push(slice[0]?.date ?? '')
    values.push(
      known.length ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 10) / 10 : null,
    )
  }
  return { labels, values }
}
function areaChart(name: string, days: { date: string; value: number | null }[]) {
  if (days.filter((d) => d.value !== null).length < 2) return undefined
  const { labels, values } = buckets(days)
  return { kind: 'area', labels, series: [{ name, values }] } satisfies ReportChart
}
function table(
  columns: string[],
  numeric: number[],
  rows: string[][],
  limit: number,
  // How many there are. The readings already hold only the first ones.
  total = rows.length,
): ReportTable | undefined {
  if (!rows.length) return undefined
  const shown = Math.min(rows.length, limit)
  return {
    columns: columns.map((c) => cut(c, 60)),
    numeric,
    rows: rows.slice(0, limit).map((row) => row.map((cell) => cut(cell || '–', 300))),
    ...(total > shown && { total }),
  }
}
const signed = (value: number, locale: ReportLanguage, digits = 0) =>
  value.toLocaleString(locale, { signDisplay: 'exceptZero', maximumFractionDigits: digits })
const percentChange = (now: number, before: number, locale: ReportLanguage) =>
  before > 0
    ? signed(((now - before) / before) * 100, locale) + (locale === 'de' ? '\u00a0%' : '%')
    : '–'

function searchRows(
  rows: SearchResult[] | undefined,
  locale: ReportLanguage,
  compare: boolean,
  path = false,
) {
  return (rows ?? [])
    .slice()
    .sort((a, b) => b.clicks - a.clicks)
    .map((row) => {
      const name = path ? (URL.parse(row.name)?.pathname ?? row.name) : row.name
      return [
        name,
        row.clicks.toLocaleString(locale),
        row.impressions.toLocaleString(locale),
        row.position === null ? '–' : row.position.toLocaleString(locale, { maximumFractionDigits: 1 }),
        compare && row.previous ? percentChange(row.clicks, row.previous.clicks, locale) : '–',
      ]
    })
}
const percent = (value: number, locale: ReportLanguage) =>
  value.toLocaleString(locale, { maximumFractionDigits: 1 }) + (locale === 'de' ? '\u00a0%' : '%')
function rankedRows(rows: Ranked[] | undefined, locale: ReportLanguage, compare: boolean) {
  return (rows ?? []).map((row) => [
    row.name,
    row.value.toLocaleString(locale),
    row.share === null ? '–' : percent(row.share, locale),
    compare && row.before !== null ? percentChange(row.value, row.before, locale) : '–',
  ])
}

const pathOf = (url: string | null | undefined) => (url ? (URL.parse(url)?.pathname ?? url) : '–')
// Six monthly columns of the position groups from the stored day sums (last day of
// each month slice), drawn with the position ladder of the rankings distribution.
function withDistribution(
  chapter: BuiltChapter,
  data: ReportReadings,
  language: ReportLanguage,
): BuiltChapter {
  const points = data.ranks?.timeline ?? []
  if (points.length < 2) return chapter
  const t = reportText(language)
  const size = Math.ceil(points.length / 6)
  const months = Array.from({ length: Math.ceil(points.length / size) }, (_, i) =>
    points.slice(i * size, (i + 1) * size).at(-1),
  ).flatMap((p) => (p ? [p] : []))
  const group = (pick: (g: (typeof months)[number]['groups']) => number, name: ReportLabel) => ({
    name: t(name),
    values: months.map((p) => pick(p.groups)),
  })
  const chart: ReportChart = {
    kind: 'stack',
    labels: months.map((p) => p.day),
    series: [
      group((g) => g.pos1 + g.pos2_3, 'rsGroupTop3'),
      group((g) => g.pos4_10, 'rsGroup4to10'),
      group((g) => g.pos11_20, 'rsGroup11to20'),
      group((g) => g.pos21_30 + g.pos31_40 + g.pos41_50 + g.pos51_100, 'rsGroup21to100'),
      { name: t('rsGroupNone'), values: months.map((p) => p.notFound + p.beyond) },
    ],
  }
  return chapter.section.chart ? chapter : { ...chapter, section: { ...chapter.section, chart } }
}

// New and lost keywords, own pages competing for one keyword and special result
// elements, all from the stored ranking read model of the report period.
function rankDepthChapters(
  base: BuiltChapter,
  data: ReportReadings,
  language: ReportLanguage,
  limit: number,
): BuiltChapter[] {
  const t = reportText(language)
  const { ranks } = data
  const result: BuiltChapter[] = []
  if (!ranks) return result
  const meta = { source: base.section.source, date: base.section.date, part: 'rankings' as const }
  const { fresh, lost } = ranks
  const entered = table(
    [t('rsKeyword'), t('rsNow'), t('rsState'), t('rsPage')],
    [1],
    [
      ...fresh.rows.map((r) => [r.phrase, String(r.position ?? '–'), t('rsNew'), pathOf(r.url)]),
      ...lost.rows.map((r) => [r.phrase, '–', t('rsLost'), pathOf(r.url)]),
    ],
    limit,
    fresh.total + lost.total,
  )
  if (entered)
    result.push({
      chapter: 'newLost',
      source: 'rankings',
      period: base.period,
      section: {
        ...meta,
        chapter: 'newLost',
        heading: t('rsChNewLost'),
        text: t('rsNewLostText', { fresh: fresh.total, lost: lost.total }),
        metrics: [
          { label: t('rsNew'), value: fresh.total.toLocaleString(language) },
          { label: t('rsLost'), value: lost.total.toLocaleString(language) },
        ],
        table: entered,
      },
    })
  const cannibal = ranks.cannibal.rows
  const pages = table(
    [t('rsKeyword'), t('rsNow'), t('rsPages')],
    [1],
    cannibal.map((r) => [
      r.phrase,
      String(r.position ?? '–'),
      [
        ...r.urls.slice(0, 3).map((u) => pathOf(u.url) + ' (' + u.position + ')'),
        ...(r.switches ?? []).slice(0, 3).map((w) => pathOf(w.from) + ' → ' + pathOf(w.to)),
      ].join(', '),
    ]),
    limit,
    ranks.cannibal.total,
  )
  if (pages)
    result.push({
      chapter: 'cannibal',
      source: 'rankings',
      period: base.period,
      section: {
        ...meta,
        chapter: 'cannibal',
        heading: t('rsChCannibal'),
        text: t('rsCannibalText', { count: ranks.cannibal.total }),
        table: pages,
      },
    })
  const serpName = (type: SerpType) => {
    const name = serpNames[type]
    return name ? t(name) : type
  }
  const features = ranks.serp.features.filter((f) => f.keywords > 0)
  const serp = table(
    [t('rsElement'), t('rsKeywords'), t('rsShare'), t('rsOwn')],
    [1, 2, 3],
    features
      .toSorted((a, b) => b.keywords - a.keywords)
      .map((f) => [
        serpName(f.type),
        f.keywords.toLocaleString(language),
        percent(f.share, language),
        f.own === null ? '–' : f.own.toLocaleString(language),
      ]),
    limit,
  )
  if (serp)
    result.push({
      chapter: 'serpFeatures',
      source: 'rankings',
      period: base.period,
      section: {
        ...meta,
        chapter: 'serpFeatures',
        heading: t('rsChSerp'),
        text: t('rsSerpText'),
        table: serp,
      },
    })
  return result
}

// Local Tracking: area measurements stored in the period. Without one the chapter is absent.
export function localChapter(
  data: ReportReadings,
  window: Window | undefined,
  language: ReportLanguage,
): BuiltChapter | undefined {
  if (!window) return undefined
  const t = reportText(language)
  const areas = (data.local ?? []).filter((a) => {
    const day = calendarDay(a.observedAt)
    return a.ranks.length > 0 && day >= window.from && day <= window.to
  })
  if (!areas.length) return undefined
  // The newest measurement of each keyword and area counts, as on the page of the local rankings.
  const topShare = (ranks: readonly (number | null)[]) =>
    percent(
      Math.round((ranks.filter((r) => r !== null && r <= 3).length / ranks.length) * 100),
      language,
    )
  const totals = data.localTotals
  const newest = areas.flatMap((a) => (a.newest === false ? [] : a.ranks))
  if (!(totals?.points ?? newest.length)) return undefined
  const share = totals
    ? percent(Math.round((totals.top / totals.points) * 100), language)
    : topShare(newest)
  const rows = table(
    [t('rsKeyword'), t('rsArea'), t('rsDate'), t('rsTop3Share'), t('rsAverageRank')],
    [3, 4],
    areas.map((a) => {
      const hits = a.ranks.filter((r): r is number => r !== null)
      return [
        a.phrase,
        a.place,
        reportDay(calendarDay(a.observedAt), language),
        topShare(a.ranks),
        hits.length
          ? (hits.reduce((x, y) => x + y, 0) / hits.length).toLocaleString(language, {
              maximumFractionDigits: 1,
            })
          : '–',
      ]
    }),
    10,
    totals?.total,
  )
  const latest = areas.reduce((a, b) => (b.observedAt > a.observedAt ? b : a))
  return {
    chapter: 'local',
    source: 'local',
    period: window,
    section: {
      chapter: 'local',
      part: 'rankings',
      heading: t('rsChLocal'),
      text: t('rsLocalText', { areas: totals?.total ?? areas.length, share }),
      source: t('rsSrcLocal'),
      date: calendarDay(latest.observedAt),
      metrics: [{ label: t('rsTop3Share'), value: share }],
      ...(rows && { table: rows }),
    },
  }
}

// Adds tables and charts from the same stored snapshot the figures came from. Groups
// describe the snapshot's own window only, so a narrower slice keeps figures alone.
function enrich(
  chapter: BuiltChapter,
  data: ReportReadings,
  site: ReportSite,
  language: ReportLanguage,
  limit: number,
  { days = [], viewsOnly, compareGroups = false }: ReportPart,
): BuiltChapter[] {
  const t = reportText(language)
  const { section } = chapter
  const tabled = (native: boolean): ReportGap[] => [
    ...(chapter.gaps ?? []),
    ...(native ? [] : (['table'] as const)),
  ]
  if (chapter.chapter === 'search') return searchChapters()
  function searchChapters(): BuiltChapter[] {
    const snapshot = data.googleSearch?.source?.snapshot
    if (snapshot?.kind !== 'search') return [chapter]
    const report: GoogleReport = snapshot
    const native = samePeriod(chapter.period, measuredWindow(report.current))
    const chart = areaChart(t(days.length > 24 ? 'rsDailyClicks' : 'rsClicks'), days)
    const queries = native
      ? table(
          [t('rsQuery'), t('rsClicks'), t('rsImpressions'), t('rsPosition'), t('rsChange')],
          [1, 2, 3, 4],
          searchRows(report.groups.query, language, compareGroups),
          limit,
        )
      : undefined
    const result: BuiltChapter[] = [
      {
        ...chapter,
        gaps: tabled(native),
        section: { ...section, ...(chart && { chart }), ...(queries && { table: queries }) },
      },
    ]
    const pages = native
      ? table(
          [t('rsPage'), t('rsClicks'), t('rsImpressions'), t('rsPosition'), t('rsChange')],
          [1, 2, 3, 4],
          searchRows(report.groups.page, language, compareGroups, true),
          limit,
        )
      : undefined
    if (pages)
      result.push({
        chapter: 'searchPages',
        source: 'googleSearch',
        period: chapter.period,
        section: {
          heading: t('rsChSearchPages'),
          text: t('rsSearchPagesText', { count: report.groups.page?.length ?? 0 }),
          source: section.source,
          date: section.date,
          part: 'search',
          table: pages,
        },
      })
    return result
  }
  if (chapter.chapter === 'visitors') {
    const snapshot = data.monitoring?.source?.snapshot
    if (snapshot?.kind !== 'traffic') return [chapter]
    const report: TrafficReport = snapshot
    const native = samePeriod(chapter.period, measuredWindow(report.current))
    const name = viewsOnly
      ? days.length > 24
        ? 'rsDailyViews'
        : 'rpMeasureViews'
      : days.length > 24
        ? 'rsDailyVisits'
        : 'rsVisits'
    const chart = areaChart(t(name), days)
    // The source counts people, visits or views here. The share belongs to the same total.
    const unit = {
      visitors: 'rpMeasureVisitors',
      visits: 'rpMeasureVisits',
      views: 'rpMeasureViews',
    } as const
    const channels = native
      ? table(
          [t('rsChannel'), t(unit[report.groupMetric]), t('rsShare'), t('rsChange')],
          [1, 2, 3],
          rankedRows(report.groups.channel ?? report.groups.referrer, language, compareGroups),
          limit,
        )
      : undefined
    return [
      {
        ...chapter,
        gaps: tabled(native),
        section: { ...section, ...(chart && { chart }), ...(channels && { table: channels }) },
      },
    ]
  }
  if (chapter.chapter === 'rankShare') {
    const result: BuiltChapter[] = [withDistribution(chapter, data, language)]
    const { ranks } = data
    if (!ranks) return result
    const { moved, near } = ranks
    const movers = table(
      [t('rsKeyword'), t('rsBefore'), t('rsNow'), t('rsChange')],
      [1, 2, 3],
      moved.rows.map((r) => [
        r.phrase,
        String(r.before ?? '–'),
        r.now === null ? (r.depth ? '> ' + r.depth : '–') : String(r.now),
        r.before === null || r.now === null ? '–' : signed(r.before - r.now, language),
      ]),
      limit,
      moved.up + moved.down,
    )
    if (movers)
      result.push({
        chapter: 'movers',
        source: 'rankings',
        period: chapter.period,
        section: {
          heading: t('rsChMovers'),
          text: t(moved.since === 'previous' ? 'rsMoversLast' : 'rsMoversText', {
            up: moved.up,
            down: moved.down,
          }),
          source: section.source,
          date: section.date,
          part: 'rankings',
          table: movers,
        },
      })
    const nearTable = table(
      [t('rsKeyword'), t('rsNow'), t('rsPage')],
      [1],
      near.rows.map((r) => [r.phrase, String(r.position), pathOf(r.url)]),
      limit,
      near.total,
    )
    if (nearTable)
      result.push({
        chapter: 'nearFirst',
        source: 'rankings',
        period: chapter.period,
        section: {
          heading: t('rsChNearFirst'),
          text: t('rsNearText', { count: near.total }),
          source: section.source,
          date: section.date,
          part: 'rankings',
          table: nearTable,
        },
      })
    return [...result, ...rankDepthChapters(chapter, data, language, limit)]
  }
  if (chapter.chapter === 'links') {
    const stock = data.linkStock
    if (stock) {
      const total = (stock.fresh ?? 0) + (stock.gone ?? 0)
      const rows = table(
        [t('rsDomain'), t('rsAuthority'), t('rsState'), t('rsDate')],
        [1],
        stock.rows.map((row) => [
          row.domain,
          String(row.authority ?? '–'),
          t(row.state === 'lost' ? 'rsLost' : 'rsNew'),
          reportDay(row.date, language),
        ]),
        limit,
        total,
      )
      return [{ ...chapter, section: { ...section, ...(rows && { table: rows }) } }]
    }
    const list = data.links?.body
    if (!list) return [chapter]
    const links = reportLinks(site, data)
    const fresh = links.filter((l) => l.status === 'new' || l.lost)
    const rows = table(
      [t('rsDomain'), t('rsState'), t('rsDate')],
      [],
      fresh.map((l) => [
        l.domain,
        t(l.lost ? 'rsLost' : 'rsNew'),
        (l.lost ?? l.first ?? list.date).toString(),
      ]),
      limit,
    )
    return [{ ...chapter, section: { ...section, ...(rows && { table: rows }) } }]
  }
  if (chapter.chapter === 'ai') {
    const observations = strongestOrigin(
      (data.visibility?.observations ?? []).filter(
        (row) =>
          calendarDay(row.observedAt) >= chapter.period.from &&
          calendarDay(row.observedAt) <= chapter.period.to,
      ),
    )
    const models = new Map<string, { total: number; mentioned: number; cited: number }>()
    for (const row of observations) {
      const name = row.provider ? providerName(row.provider) : row.model
      const entry = models.get(name) ?? { total: 0, mentioned: 0, cited: 0 }
      entry.total++
      entry.mentioned += Number(row.mentioned)
      entry.cited += Number(row.cited)
      models.set(name, entry)
    }
    const list = [...models.entries()].sort((a, b) => b[1].total - a[1].total)
    const share = (part: number, total: number) =>
      total ? percent(Math.round((part / total) * 100), language) : '–'
    const rows = table(
      [t('rsService'), t('rsAnswers'), t('rsMentioned'), t('rsLinked')],
      [1, 2, 3],
      list.map(([model, v]) => [
        model,
        v.total.toLocaleString(language),
        share(v.mentioned, v.total),
        share(v.cited, v.total),
      ]),
      limit,
    )
    const chart: ReportChart | undefined = list.length
      ? {
          kind: 'bars',
          labels: list.slice(0, 12).map(([model]) => cut(model, 40)),
          series: [
            {
              name: t('rsMentioned'),
              values: list
                .slice(0, 12)
                .map(([, v]) => (v.total ? Math.round((v.mentioned / v.total) * 100) : 0)),
            },
          ],
        }
      : undefined
    return [
      { ...chapter, section: { ...section, ...(rows && { table: rows }), ...(chart && { chart }) } },
    ]
  }
  return [chapter]
}

// Which chapters a selection would produce. Chapters without stored data are absent.
export function buildChapters(
  site: ReportSite,
  data: ReportReadings,
  language: ReportLanguage,
  depth: ReportDepth,
  theme: ReportTheme,
  compare?: ReportSelection['compare'],
): BuiltChapter[] {
  const fixed = { ...(data.window && { period: data.window }), ...(compare && { compare }) }
  const limit = depth === 'changes' ? 3 : 10
  const t = reportText(language)
  // Measured figures follow the report period exactly. Rankings, audit and links keep the
  // dates of their own stored measurement inside it.
  const window = reportWindow(data)
  const name = measurementSource(data.monitoring?.source?.provider, language)
  const parts = reportParts(site, data, language, name, { ...fixed, measure: window, taskDetails: true })
  const sections = reportSections(parts, window ?? reportPeriod(parts), language)
  const chapters = parts.flatMap((part, i) => {
    const key = partChapter[part.key]
    const section = sections[i]
    if (!section) return []
    return enrich(
      {
        chapter: key,
        source: chapterSource(key),
        period: part.period,
        section: { ...section, chapter: key },
        ...(part.uncompared && { gaps: ['previous'] }),
      },
      data,
      site,
      language,
      limit,
      part,
    )
  })
  const local = localChapter(data, window, language)
  if (local) chapters.push(local)
  return chapters
    .map((c) => ({ ...c, section: { ...c.section, chapter: c.chapter } }))
    .filter((c) => (theme === 'work' ? c.chapter === 'work' : true))
    .flatMap((c) => (depth === 'full' ? c : changed(c, t)))
}

const linkEvents = ['rpBlNew', 'rpBlLost', 'rpBlNewDomains', 'rpBlLostDomains'] as const
// "Changes" shows what moved: figures that differ from the ones before, and chapters that only
// exist when something happened.
function changed(chapter: BuiltChapter, t: ReportTranslate): BuiltChapter[] {
  if (happened.has(chapter.chapter)) return [chapter]
  const { table: _table, metrics = [], ...rest } = chapter.section
  void _table
  const moved =
    chapter.chapter === 'links'
      ? metrics.filter(
          ({ label, value, previous }) =>
            (previous !== undefined && previous !== value) ||
            (value !== '0' && linkEvents.some((key) => t(key) === label)),
        )
      : metrics.filter(({ value, previous }) => previous !== undefined && previous !== value)
  if (!moved.length || (chapter.chapter !== 'links' && !compared.has(chapter.chapter))) return []
  return [
    {
      ...chapter,
      ...(chapter.gaps && { gaps: chapter.gaps.filter((gap) => gap !== 'table') }),
      section:
        chapter.chapter === 'links'
          ? { ...chapter.section, metrics: moved }
          : { ...rest, metrics: moved },
    },
  ]
}

// Clicks or visits that stayed the same leave a sentence in "Changes", not an empty report.
export function quietNote(
  full: BuiltChapter | undefined,
  reason: EmptyReason,
  language: ReportLanguage,
) {
  if (!full || full.chapter === 'summary' || !compared.has(full.chapter)) return []
  const { heading, chapter, part, date, source } = full.section
  const text = reportText(language)(reason === 'nothing_found' ? 'rsUnchanged' : 'rsUncompared')
  return [{ ...full, section: { heading, chapter, ...(part && { part }), date, source, text } }]
}

// Chapters that only show a detail of the ranking figures.
const ranked = new Set<ReportChapter>(['movers', 'newLost', 'nearFirst', 'cannibal', 'serpFeatures'])
export const emptyReasons = [
  'no_right',
  'left_out',
  'not_connected',
  'not_measured',
  'no_comparison',
  'not_delivered',
  'nothing_found',
] as const satisfies readonly MissingReason[]
export type EmptyReason = (typeof emptyReasons)[number]
// Why a chapter that buildChapters left out has nothing to show.
export function emptyReason(
  chapter: ReportChapter,
  site: ReportSite,
  { googleSearch, monitoring, ranks }: ReportReadings,
  { depth, theme }: { depth: ReportDepth; theme: ReportTheme },
  // The chapter as the full report shows it, when "Changes" left it out.
  full?: BuiltChapter,
): EmptyReason {
  if (!chapterOn(chapter, site.modules)) return 'no_right'
  if (theme === 'work' && chapter !== 'work') return 'left_out'
  if (depth === 'changes' && !inChanges.has(chapter)) return 'left_out'
  if (full) {
    if (present.has(chapter)) return 'left_out'
    const before = full.section.metrics?.some((m) => m.previous !== undefined)
    return before || chapter === 'links' ? 'nothing_found' : 'no_comparison'
  }
  // One figure of each of the others needs at least two of them.
  if (chapter === 'summary') return 'left_out'
  if (chapter === 'work') return 'nothing_found'
  const source = chapterSource(chapter)
  if (source === 'googleSearch' && !googleSearch) return 'not_connected'
  if (source === 'visitors' && !monitoring) return 'not_connected'
  if (chapter === 'searchPages') return 'not_delivered'
  if (!ranked.has(chapter) || !ranks) return 'not_measured'
  if (chapter === 'serpFeatures' && !ranks.serp.analyzed) return 'not_measured'
  const paired = chapter === 'movers' || chapter === 'newLost'
  return paired && ranks.timeline.length < 2 ? 'no_comparison' : 'nothing_found'
}

// The result each chapter stands for. Others are named by their first figure.
const leading: Partial<Record<ReportChapter, ReportLabel>> = {
  rankShare: 'rpKwTopTen',
  health: 'rpHealth',
  rivals: 'rpDmAhead',
  ai: 'rpVisMentions',
}
// The first chapter: one key figure of each later chapter, named with its measure.
export function summaryChapter(
  chapters: BuiltChapter[],
  language: ReportLanguage,
  period?: Window,
): BuiltChapter | undefined {
  const t = reportText(language)
  const metrics = chapters
    .flatMap(({ chapter, section }) => {
      const lead = leading[chapter]
      const metric =
        (lead && section.metrics?.find(({ label }) => label === t(lead))) ?? section.metrics?.[0]
      if (!metric) return []
      const name = t(chapterLabels[chapter])
      const label = metric.label === name ? name : name + ' · ' + metric.label
      return [{ ...metric, label: cut(label, 80) }]
    })
    .slice(0, 8)
  const window =
    period ?? reportPeriod(chapters.map((c) => ({ key: 'audit', period: c.period, section: c.section })))
  if (!metrics.length || !window) return undefined
  const sources = new Set(chapters.map((c) => c.source)).size
  return {
    chapter: 'summary',
    source: null,
    period: window,
    section: {
      chapter: 'summary',
      heading: t('rsChSummary'),
      text: t('rsSummaryText', { chapters: chapters.length, sources }),
      source: t('rsAllSources'),
      date: window.to,
      // It names one of their figures and may stay when the chapter goes.
      ...(chapters.some(({ section }) => section.links === 'bought') && { links: 'bought' as const }),
      metrics,
    },
  }
}

// Picks the chosen chapters in their order. The summary counts what follows and needs two chapters.
export function arrange(
  chapters: BuiltChapter[],
  chosen: readonly ReportChapter[],
  language: ReportLanguage,
  period?: Window,
) {
  const picked = chosen.flatMap((key) => chapters.filter((c) => c.chapter === key))
  const summary =
    chosen.includes('summary') && picked.length > 1
      ? summaryChapter(picked, language, period)
      : undefined
  return summary ? [summary, ...picked] : picked
}
