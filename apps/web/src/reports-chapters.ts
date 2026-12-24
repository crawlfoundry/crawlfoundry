import type { Window } from '@crawlfoundry/contracts/analytics'
import type { Report, ReportChapter, ReportChart, ReportTable } from '@crawlfoundry/contracts/documents'
import type {
  GoogleReport,
  Ranked,
  SearchResult,
  TrafficReport,
} from '@crawlfoundry/contracts/monitoring'
import { linksFor } from './backlinks-data.ts'
import { undecided } from './keyword-library-data.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { translator, type Label, type Locale } from './messages.ts'
import {
  reportParts,
  reportPeriod,
  reportSections,
  reportWindow,
  type Part,
  type Readings,
} from './reports-data.ts'
import { iso, samePeriod } from './reports-period.ts'
import { serpLabel } from './rankings-serp-types.ts'
import { strongestOrigin } from './visibility-data.ts'

type Section = Report['sections'][number]
type Site = Parameters<typeof reportParts>[0]
export type Depth = NonNullable<Report['depth']>
export type Theme = NonNullable<Report['theme']>
export type SourceKey =
  'googleSearch' | 'rankings' | 'visitors' | 'audit' | 'domains' | 'visibility' | 'local' | 'work'

// The eight sources of the reports page, in the order of the data board and the modal.
export const sourceOrder: SourceKey[] = [
  'googleSearch',
  'rankings',
  'visitors',
  'audit',
  'domains',
  'visibility',
  'local',
  'work',
]
export const chapterSource = {
  summary: null,
  rankShare: 'rankings',
  movers: 'rankings',
  newLost: 'rankings',
  nearFirst: 'rankings',
  cannibal: 'rankings',
  serpFeatures: 'rankings',
  search: 'googleSearch',
  searchPages: 'googleSearch',
  visitors: 'visitors',
  health: 'audit',
  vitals: 'visitors',
  rivals: 'domains',
  links: 'domains',
  ai: 'visibility',
  local: 'local',
  work: 'work',
} as const satisfies Record<ReportChapter, SourceKey | null>
// "Changes" keeps the chapters that compare with the previous period.
const inChanges = new Set<ReportChapter>([
  'summary',
  'rankShare',
  'movers',
  'newLost',
  'search',
  'visitors',
  'health',
  'rivals',
  'links',
  'ai',
  'local',
  'work',
])
// Chapters that show no table in "Changes".
const figuresOnly = new Set<ReportChapter>(['search', 'visitors', 'ai', 'local'])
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
} as const satisfies Record<ReportChapter, Label>
export const sourceLabels = {
  googleSearch: 'rsSrcSearch',
  rankings: 'rsSrcRankings',
  visitors: 'rsSrcVisitors',
  audit: 'rsSrcAudit',
  domains: 'rsSrcDomains',
  visibility: 'rsSrcAi',
  local: 'rsSrcLocal',
  work: 'rsSrcWork',
} as const satisfies Record<SourceKey, Label>

export type Chapter = {
  chapter: ReportChapter
  source: SourceKey | null
  period: Window
  section: Section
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
} as const satisfies Record<Part['key'], ReportChapter>

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + '…' : text)
// Up to 24 points: longer daily series are summed (or averaged) into equal buckets.
function buckets(days: { date: string; value: number | null }[], average: boolean) {
  const size = Math.max(1, Math.ceil(days.length / 24))
  const labels: string[] = []
  const values: (number | null)[] = []
  for (let i = 0; i < days.length; i += size) {
    const slice = days.slice(i, i + size)
    const known = slice.map((d) => d.value).filter((v): v is number => v !== null)
    labels.push(slice[0]?.date ?? '')
    values.push(
      known.length
        ? average
          ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 10) / 10
          : known.reduce((a, b) => a + b, 0)
        : null,
    )
  }
  return { labels, values }
}
function areaChart(name: string, days: { date: string; value: number | null }[], average = false) {
  if (days.filter((d) => d.value !== null).length < 2) return undefined
  const { labels, values } = buckets(days, average)
  return { kind: 'area', labels, series: [{ name, values }] } satisfies ReportChart
}
function table(
  columns: string[],
  numeric: number[],
  rows: string[][],
  limit: number,
): ReportTable | undefined {
  if (!rows.length) return undefined
  return {
    columns: columns.map((c) => cut(c, 60)),
    numeric,
    rows: rows.slice(0, limit).map((row) => row.map((cell) => cut(cell || '–', 300))),
  }
}
const signed = (value: number, locale: Locale, digits = 0) =>
  value.toLocaleString(locale, { signDisplay: 'exceptZero', maximumFractionDigits: digits })
const percentChange = (now: number, before: number, locale: Locale) =>
  before > 0
    ? signed(((now - before) / before) * 100, locale) + (locale === 'de' ? '\u00a0%' : '%')
    : '–'

function searchRows(rows: SearchResult[] | undefined, locale: Locale, path = false) {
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
        row.previous ? percentChange(row.clicks, row.previous.clicks, locale) : '–',
      ]
    })
}
function rankedRows(rows: Ranked[] | undefined, locale: Locale) {
  return (rows ?? []).map((row) => [
    row.name,
    row.value.toLocaleString(locale),
    row.share === null ? '–' : row.share.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' %',
    row.before === null ? '–' : percentChange(row.value, row.before, locale),
  ])
}

const pathOf = (url: string | null | undefined) => (url ? (URL.parse(url)?.pathname ?? url) : '–')
// Six monthly columns of the position groups from the stored day sums (last day of
// each month slice), drawn with the position ladder of the rankings distribution.
function withDistribution(chapter: Chapter, data: Readings, language: Locale): Chapter {
  const points = data.rankDepth?.timeline?.points ?? []
  if (points.length < 2) return chapter
  const t = translator(language)
  const size = Math.ceil(points.length / 6)
  const months = Array.from({ length: Math.ceil(points.length / size) }, (_, i) =>
    points.slice(i * size, (i + 1) * size).at(-1),
  ).flatMap((p) => (p ? [p] : []))
  const group = (pick: (g: (typeof months)[number]['groups']) => number, name: Label) => ({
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
function rankDepthChapters(base: Chapter, data: Readings, language: Locale, limit: number): Chapter[] {
  const t = translator(language)
  const depth = data.rankDepth
  const result: Chapter[] = []
  const meta = { source: base.section.source, date: base.section.date, part: 'rankings' as const }
  const movers = depth?.movers
  if (movers) {
    const fresh = movers.lists.start.new ?? []
    const lost = movers.lists.start.lost ?? []
    const rows = table(
      [t('rsKeyword'), t('rsNow'), t('rsState'), t('rsPage')],
      [1],
      [
        ...fresh.map((r) => [r.phrase, String(r.position ?? '–'), t('rsNew'), pathOf(r.url)]),
        ...lost.map((r) => [r.phrase, '–', t('rsLost'), pathOf(r.baseline?.url ?? r.url)]),
      ],
      limit,
    )
    if (rows)
      result.push({
        chapter: 'newLost',
        source: 'rankings',
        period: base.period,
        section: {
          ...meta,
          chapter: 'newLost',
          heading: t('rsChNewLost'),
          text: t('rsNewLostText', { fresh: movers.sinceStart.new, lost: movers.sinceStart.lost }),
          metrics: [
            { label: t('rsNew'), value: movers.sinceStart.new.toLocaleString(language) },
            { label: t('rsLost'), value: movers.sinceStart.lost.toLocaleString(language) },
          ],
          table: rows,
        },
      })
  }
  const cannibal = (depth?.cannibal?.items ?? []).filter((r) => r.urls.length >= 2)
  const pages = table(
    [t('rsKeyword'), t('rsNow'), t('rsPages')],
    [1],
    cannibal.map((r) => [
      r.phrase,
      String(r.position ?? '–'),
      r.urls
        .slice(0, 3)
        .map((u) => pathOf(u.url) + ' (' + u.position + ')')
        .join(', '),
    ]),
    limit,
  )
  if (pages && depth?.cannibal)
    result.push({
      chapter: 'cannibal',
      source: 'rankings',
      period: base.period,
      section: {
        ...meta,
        chapter: 'cannibal',
        heading: t('rsChCannibal'),
        text: t('rsCannibalText', { count: depth.cannibal.keywords }),
        table: pages,
      },
    })
  const features = (depth?.serp?.features ?? []).filter((f) => f.keywords > 0)
  const serp = table(
    [t('rsElement'), t('rsKeywords'), t('rsShare'), t('rsOwn')],
    [1, 2, 3],
    features
      .toSorted((a, b) => b.keywords - a.keywords)
      .map((f) => [
        serpLabel(f.type, t),
        f.keywords.toLocaleString(language),
        f.share.toLocaleString(language, { maximumFractionDigits: 1 }) +
          (language === 'de' ? '\u00a0%' : '%'),
        f.owners ? f.owners.own.toLocaleString(language) : '–',
      ]),
    limit,
  )
  if (serp && depth?.serp)
    result.push({
      chapter: 'serpFeatures',
      source: 'rankings',
      period: base.period,
      section: {
        ...meta,
        chapter: 'serpFeatures',
        heading: t('rsChSerp'),
        text: t('rsSerpText', { count: depth.serp.analyzed }),
        table: serp,
      },
    })
  return result
}

// Local Tracking: area measurements stored in the period. Without one the chapter is absent.
export function localChapter(
  data: Readings,
  window: Window | undefined,
  language: Locale,
): Chapter | undefined {
  if (!window) return undefined
  const t = translator(language)
  const areas = (data.local ?? []).filter((a) => {
    const day = iso(a.observedAt)
    return day >= window.from && day <= window.to
  })
  if (!areas.length) return undefined
  const ranks = areas.flatMap((a) => a.points.map((p) => p.ranks[0] ?? null))
  const found = ranks.filter((r): r is number => r !== null)
  const top3 = ranks.length ? found.filter((r) => r <= 3).length / ranks.length : 0
  const share = Math.round(top3 * 100).toLocaleString(language) + (language === 'de' ? '\u00a0%' : '%')
  const rows = table(
    [t('rsKeyword'), t('rsArea'), t('rsTop3Share'), t('rsAverageRank')],
    [2, 3],
    areas.map((a) => {
      const own = a.points.map((p) => p.ranks[0] ?? null)
      const hits = own.filter((r): r is number => r !== null)
      return [
        a.phrase,
        a.market.location,
        Math.round((hits.filter((r) => r <= 3).length / own.length) * 100) +
          (language === 'de' ? '\u00a0%' : '%'),
        hits.length
          ? (hits.reduce((x, y) => x + y, 0) / hits.length).toLocaleString(language, {
              maximumFractionDigits: 1,
            })
          : '–',
      ]
    }),
    10,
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
      text: t('rsLocalText', { areas: areas.length, share }),
      source: t('rsSrcLocal'),
      date: iso(latest.observedAt),
      metrics: [{ label: t('rsTop3Share'), value: share }],
      ...(rows && { table: rows }),
    },
  }
}

// Adds tables and charts from the same stored snapshot the figures came from. Groups
// describe the snapshot's own window only, so a narrower slice keeps figures alone.
function enrich(
  chapter: Chapter,
  data: Readings,
  site: Site,
  language: Locale,
  limit: number,
): Chapter[] {
  const t = translator(language)
  const { section } = chapter
  if (chapter.chapter === 'search') return searchChapters()
  function searchChapters(): Chapter[] {
    const snapshot = data.googleSearch?.source?.snapshot
    if (snapshot?.kind !== 'search') return [chapter]
    const report: GoogleReport = snapshot
    const native = samePeriod(chapter.period, measuredWindow(report.current))
    const chart = areaChart(
      t('rsClicks'),
      report.current.days
        .filter((d) => d.date >= chapter.period.from && d.date <= chapter.period.to)
        .map((d) => ({ date: d.date, value: d.clicks })),
    )
    const queries = native
      ? table(
          [t('rsQuery'), t('rsClicks'), t('rsImpressions'), t('rsPosition'), t('rsChange')],
          [1, 2, 3, 4],
          searchRows(report.groups.query, language),
          limit,
        )
      : undefined
    const result: Chapter[] = [
      {
        ...chapter,
        section: { ...section, ...(chart && { chart }), ...(queries && { table: queries }) },
      },
    ]
    const pages = native
      ? table(
          [t('rsPage'), t('rsClicks'), t('rsImpressions'), t('rsPosition'), t('rsChange')],
          [1, 2, 3, 4],
          searchRows(report.groups.page, language, true),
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
    const chart = areaChart(
      t('rsVisits'),
      report.current.days
        .filter((d) => d.date >= chapter.period.from && d.date <= chapter.period.to)
        .map((d) => ({ date: d.date, value: d.visits ?? d.views })),
    )
    const channels = native
      ? table(
          [t('rsChannel'), t('rsVisits'), t('rsShare'), t('rsChange')],
          [1, 2, 3],
          rankedRows(report.groups.channel ?? report.groups.referrer, language),
          limit,
        )
      : undefined
    return [
      {
        ...chapter,
        section: { ...section, ...(chart && { chart }), ...(channels && { table: channels }) },
      },
    ]
  }
  if (chapter.chapter === 'rankShare') {
    // Nobody knows the change of a keyword whose loss is not confirmed yet.
    const rows = (data.keywords?.items ?? []).filter(
      (r) => r.position?.organic && r.previous?.organic && !undecided(r.doubt),
    )
    const moved = rows
      .map((r) => ({ r, delta: (r.previous?.organic ?? 0) - (r.position?.organic ?? 0) }))
      .filter((m) => m.delta !== 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    const result: Chapter[] = [chapter]
    const movers = table(
      [t('rsKeyword'), t('rsBefore'), t('rsNow'), t('rsChange')],
      [1, 2, 3],
      moved.map(({ r, delta }) => [
        r.phrase,
        String(r.previous?.organic ?? '–'),
        String(r.position?.organic ?? '–'),
        signed(delta, language),
      ]),
      limit,
    )
    if (movers)
      result.push({
        chapter: 'movers',
        source: 'rankings',
        period: chapter.period,
        section: {
          heading: t('rsChMovers'),
          text: t('rsMoversText', {
            up: moved.filter((m) => m.delta > 0).length,
            down: moved.filter((m) => m.delta < 0).length,
          }),
          source: section.source,
          date: section.date,
          part: 'rankings',
          table: movers,
        },
      })
    const close = (data.near?.items ?? [])
      .filter((r) => (r.position?.organic ?? 0) >= 11 && (r.position?.organic ?? 0) <= 20)
      .sort((a, b) => (a.position?.organic ?? 0) - (b.position?.organic ?? 0))
    const nearTable = table(
      [t('rsKeyword'), t('rsNow'), t('rsPage')],
      [1],
      close.map((r) => [
        r.phrase,
        String(r.position?.organic ?? '–'),
        r.position?.url ? (URL.parse(r.position.url)?.pathname ?? r.position.url) : '–',
      ]),
      limit,
    )
    if (nearTable)
      result.push({
        chapter: 'nearFirst',
        source: 'rankings',
        period: chapter.period,
        section: {
          heading: t('rsChNearFirst'),
          text: t('rsNearText', { count: close.length }),
          source: section.source,
          date: section.date,
          part: 'rankings',
          table: nearTable,
        },
      })
    result[0] = withDistribution(chapter, data, language)
    return [...result, ...rankDepthChapters(chapter, data, language, limit)]
  }
  if (chapter.chapter === 'links') {
    const list = data.links?.body
    if (!list) return [chapter]
    const links = linksFor(list, { host: site.domain, path: '' }, data.span)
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
        (row) => iso(row.observedAt) >= chapter.period.from && iso(row.observedAt) <= chapter.period.to,
      ),
    )
    const models = new Map<string, { total: number; mentioned: number; cited: number }>()
    for (const row of observations) {
      const entry = models.get(row.model) ?? { total: 0, mentioned: 0, cited: 0 }
      entry.total++
      entry.mentioned += Number(row.mentioned)
      entry.cited += Number(row.cited)
      models.set(row.model, entry)
    }
    const list = [...models.entries()].sort((a, b) => b[1].total - a[1].total)
    const share = (part: number, total: number) =>
      total ? Math.round((part / total) * 100).toLocaleString(language) + ' %' : '–'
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
  site: Site,
  data: Readings,
  language: Locale,
  monitoringName: string,
  depth: Depth,
  theme: Theme,
): Chapter[] {
  const limit = depth === 'changes' ? 3 : 10
  // Measured figures follow the report period exactly. Rankings, audit and links keep the
  // dates of their own stored measurement inside it.
  const window = reportWindow(data)
  const parts = reportParts(site, data, language, monitoringName, { measure: window })
  const sections = reportSections(parts, window ?? reportPeriod(parts), language)
  const chapters = parts.flatMap((part, i) => {
    const key = partChapter[part.key]
    const section = sections[i]
    if (!section) return []
    return enrich(
      {
        chapter: key,
        source: chapterSource[key],
        period: part.period,
        section: { ...section, chapter: key },
      },
      data,
      site,
      language,
      limit,
    )
  })
  const local = localChapter(data, window, language)
  if (local) chapters.push(local)
  return chapters
    .map((c) => ({ ...c, section: { ...c.section, chapter: c.chapter } }))
    .filter((c) => (theme === 'work' ? c.chapter === 'work' : true))
    .filter((c) => depth === 'full' || inChanges.has(c.chapter))
    .map((c) => {
      if (depth === 'full' || !figuresOnly.has(c.chapter)) return c
      const { table: _drop, ...rest } = c.section
      void _drop
      return { ...c, section: rest }
    })
}

// The first chapter: one key figure of each later chapter.
export function summaryChapter(
  chapters: Chapter[],
  language: Locale,
  period?: Window,
): Chapter | undefined {
  const t = translator(language)
  const metrics = chapters
    .flatMap((c) =>
      c.section.metrics?.[0]
        ? [{ ...c.section.metrics[0], label: cut(t(chapterLabels[c.chapter]), 80) }]
        : [],
    )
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
      metrics,
    },
  }
}

export type Plan = { order: SourceKey[]; hidden: SourceKey[] }
// Applies the modal's source order and switches. The summary always leads.
export function arrange(chapters: Chapter[], plan: Plan, language: Locale, period?: Window) {
  const chosen = chapters.filter((c) => c.source && !plan.hidden.includes(c.source))
  chosen.sort(
    (a, b) =>
      plan.order.indexOf(a.source as SourceKey) - plan.order.indexOf(b.source as SourceKey) ||
      chapters.indexOf(a) - chapters.indexOf(b),
  )
  const summary = chosen.length > 1 ? summaryChapter(chosen, language, period) : undefined
  return summary ? [summary, ...chosen] : chosen
}
