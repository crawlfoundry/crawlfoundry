import { z } from 'zod'
import { AuditId, PackageId, Site, WorkspaceId } from './access.ts'
import { Window } from './analytics.ts'
import { ReportImpact, ReportTaskEntry } from './report-sections.ts'
import { AuditSummary } from './audit.ts'
import {
  DocumentId,
  DocumentTitle,
  LinkList,
  plainText,
  Report,
  type ReportBrand,
  ReportChapter,
  ReportComparison,
} from './documents.ts'
import { SerpType } from './keywords.ts'
import { comparedWindow } from './measured-calendar.ts'
import { ReportData, StoredSeries, Vitals, type Baseline } from './monitoring.ts'
import { TimelinePoint } from './rankings.ts'
import { Connection } from './sources.ts'
import { AnswerOrigin, VisibilityProvider } from './visibility.ts'
import {
  allChapters,
  arrange,
  buildChapters,
  chapterNote,
  chapterOn,
  chapterSource,
  emptyReason,
  emptyReasons,
  groupChapters,
  quietNote,
  reportGaps,
  reportGroups,
  reportSources,
  sourceChapters,
  type BuiltChapter,
  type EmptyReason,
  type ReportGap,
  type ReportSource,
} from './report-chapters.ts'
import {
  periodLabel,
  reportPeriod,
  reportWindow,
  type ReportReadings,
  type ReportSite,
} from './report-parts.ts'
import { reportText, type ReportLabel, type ReportLanguage } from './report-text.ts'

// What a report shows. The period and every figure come from the server, the writer chooses
// chapters, their order and the words around them.
export const reportChapters = z
  .array(ReportChapter)
  .min(1)
  .max(ReportChapter.options.length)
  .refine((list) => new Set(list).size === list.length)
export const ReportSettings = z.strictObject({
  language: z.enum(['de', 'en']),
  theme: z.enum(['seo', 'work']),
  depth: z.enum(['changes', 'full']),
  layout: z.enum(['letter', 'ledger', 'cards']),
  chapters: reportChapters,
  compare: ReportComparison,
})
export type ReportSettings = z.infer<typeof ReportSettings>
export const defaultReportSettings = (language: ReportLanguage): ReportSettings => ({
  language,
  theme: 'seo',
  depth: 'full',
  layout: 'cards',
  chapters: allChapters,
  compare: 'previous',
})
export const ReportText = z.strictObject({
  chapter: ReportChapter,
  heading: DocumentTitle.optional(),
  text: plainText(10000).optional(),
  next: plainText(600).optional(),
})
export type ReportText = z.infer<typeof ReportText>
const words = {
  title: DocumentTitle.optional(),
  intro: plainText(2000).optional(),
  texts: z
    .array(ReportText)
    .max(ReportChapter.options.length)
    .refine((list) => new Set(list.map((t) => t.chapter)).size === list.length)
    .optional(),
}
export const ReportDraft = z.strictObject({
  period: Window,
  settings: ReportSettings,
  // The competitor of the comparison. Without one the report takes the one changed last.
  rival: DocumentId.optional(),
  ...words,
})
export type ReportDraft = z.infer<typeof ReportDraft>

// The stored readings of one period, as the server hands them to the create dialog.
const count = z.int().nonnegative()
const time = z.int().positive()
const phrase = z.string().min(1).max(1024)
const url = z.string().max(4096)
const position = z.int().positive().nullable()
const proof = { evidenceId: z.uuid(), checkedAt: time, outcome: z.string() }
const expired = z.object({ state: z.literal('expired') })
const AuditProof = z.discriminatedUnion('state', [
  expired,
  z.object({
    state: z.literal('retained'),
    ...proof,
    auditId: z.uuid(),
    snapshot: z.object({ domain: z.string(), source: AuditSummary.shape.source }).nullable(),
  }),
])
const SearchProof = z.discriminatedUnion('state', [
  expired,
  z.object({
    state: z.literal('retained'),
    ...proof,
    snapshot: z.object({
      url: z.string(),
      query: z.string().nullable(),
      criterion: z.string(),
      span: z.number(),
    }),
  }),
])
const task = {
  packageId: PackageId,
  number: ReportTaskEntry.shape.number.optional(),
  workspaceId: WorkspaceId,
  decision: z.enum(['applied', 'declined']).nullable(),
  decidedAt: time.nullable(),
  state: z.string(),
}
const Source = z.strictObject({
  workspaceId: WorkspaceId,
  feature: z.enum(['monitoring', 'googleSearch']),
  stale: z.boolean(),
  source: z.strictObject({
    provider: Connection.shape.provider,
    restored: z.boolean(),
    createdAt: time,
    fetchedAt: time.nullable(),
    receivedAt: time.nullable(),
    failure: Connection.shape.failure,
    snapshot: ReportData.nullable(),
  }),
  stored: z.array(StoredSeries).max(9).optional(),
  vitals: z.strictObject({ vitals: Vitals, period: Window, fetchedAt: time }).optional(),
})
const ranked = z.strictObject({ phrase, position, url: url.nullable() })
const list = <T extends z.ZodType>(row: T, max: number) =>
  z.strictObject({ total: count, rows: z.array(row).max(max) })
const change = z.strictObject({ now: count.nullable(), before: count.nullable() })
const LinkStock = z.strictObject({
  workspaceId: WorkspaceId,
  date: z.iso.date(),
  since: z.iso.date().nullable(),
  partial: z.boolean(),
  domains: change,
  links: change,
  fresh: count.nullable(),
  gone: count.nullable(),
  rows: z
    .array(
      z.strictObject({
        domain: z.string(),
        authority: z.int().min(0).max(100).nullable(),
        state: z.enum(['new', 'lost']),
        date: z.iso.date(),
      }),
    )
    .max(25),
})
const Ranks = z.strictObject({
  moved: z.strictObject({
    up: count,
    down: count,
    since: z.enum(['start', 'previous']),
    rows: z
      .array(z.strictObject({ phrase, before: position, now: position, depth: count.nullable() }))
      .max(25),
  }),
  near: list(ranked.extend({ position: z.int().positive() }), 25),
  fresh: list(ranked, 25),
  lost: list(ranked.omit({ position: true }), 25),
  cannibal: list(
    z.strictObject({
      phrase,
      position,
      urls: z.array(z.strictObject({ url, position: z.int().positive() })).max(20),
      switches: z
        .array(z.strictObject({ from: url.nullable(), to: url }))
        .max(20)
        .optional(),
    }),
    25,
  ),
  serp: z.strictObject({
    analyzed: count,
    features: z
      .array(
        z.strictObject({ type: SerpType, keywords: count, share: z.number(), own: count.nullable() }),
      )
      .max(SerpType.options.length),
  }),
  timeline: z
    .array(TimelinePoint.pick({ day: true, groups: true, notFound: true, beyond: true }))
    .max(550),
})
// Only for connections. no_right: the connection may not read that area. not_shared: purchased
// data that may not leave the application on this way.
export const WithheldReason = z.enum(['no_right', 'not_shared'])
export type WithheldReason = z.infer<typeof WithheldReason>
const WithheldGroups = z.partialRecord(z.enum(reportGroups), WithheldReason)
const WithheldChapters = z.array(z.strictObject({ chapter: ReportChapter, reason: WithheldReason }))
export const withheldChapters = (withheld: z.infer<typeof WithheldGroups> = {}) =>
  reportGroups.flatMap((group) => {
    const reason = withheld[group]
    return reason ? groupChapters(group).map((chapter) => ({ chapter, reason })) : []
  })
export const ReportSnapshot = z.strictObject({
  withheld: WithheldGroups.optional(),
  site: z.strictObject({
    workspaceId: WorkspaceId,
    domain: Site.shape.domain,
    modules: z.array(z.string().max(40)).max(40),
    origin: z.string().nullable(),
    latest: AuditSummary.pick({
      workspaceId: true,
      domain: true,
      source: true,
      publicHttps: true,
      renderFallback: true,
      checkedAt: true,
      pagesChecked: true,
      findingCount: true,
      warningCount: true,
      coverage: true,
      nextAction: true,
    })
      .extend({
        auditId: AuditId,
        health: z.int().min(0).max(100).nullable(),
        // Findings as the audit counts them, notices beside the warnings.
        levels: z.strictObject({ error: count, warning: count, notice: count }),
      })
      .nullable(),
  }),
  readings: z.strictObject({
    window: Window,
    readAt: time,
    monitoring: Source.optional(),
    googleSearch: Source.optional(),
    keywords: z
      .strictObject({
        workspaceId: WorkspaceId,
        tracked: count,
        withSerp: count,
        topTen: count,
        unconfirmed: count,
        positionPeriod: z.strictObject({ from: time, to: time }).optional(),
      })
      .optional(),
    ranks: Ranks.optional(),
    rival: z
      .strictObject({
        id: DocumentId.optional(),
        domain: Site.shape.domain,
        market: z.string().regex(/^[A-Z]{2}$/),
        language: z.string().min(2).max(10),
        results: z.strictObject({
          total: count,
          rows: z
            .array(
              z.strictObject({
                latest: z.strictObject({ observedAt: time, ranks: z.array(position).length(2) }),
              }),
            )
            .max(200),
        }),
      })
      .optional(),
    links: z.strictObject({ workspaceId: WorkspaceId, body: LinkList }).optional(),
    linkStock: LinkStock.optional(),
    visibility: z
      .strictObject({
        workspaceId: WorkspaceId,
        observations: z.array(
          z.strictObject({
            id: DocumentId,
            prompt: DocumentId,
            model: z.string(),
            provider: VisibilityProvider.nullable(),
            origin: AnswerOrigin,
            observedAt: time,
            mentioned: z.boolean(),
            cited: z.boolean(),
          }),
        ),
      })
      .optional(),
    localTotals: z.strictObject({ total: count, points: count, top: count }).optional(),
    local: z
      .array(
        z.strictObject({
          phrase,
          place: z.string(),
          observedAt: time,
          newest: z.boolean(),
          ranks: z.array(position),
        }),
      )
      .max(100),
    impact: z.strictObject({ workspaceId: WorkspaceId, measurements: z.array(ReportImpact) }),
    steps: z
      .strictObject({ workspaceId: WorkspaceId, items: z.array(ReportTaskEntry).max(5000) })
      .optional(),
    work: z.array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('audit'),
          ...task,
          before: AuditProof,
          after: AuditProof.nullable(),
        }),
        z.strictObject({
          kind: z.literal('search'),
          ...task,
          before: SearchProof,
          after: SearchProof.nullable(),
        }),
      ]),
    ),
  }),
})
export type ReportSnapshot = z.infer<typeof ReportSnapshot>
export const ReportSnapshotQuery = ReportDraft.pick({ period: true, rival: true })
export type ReportSnapshotQuery = z.infer<typeof ReportSnapshotQuery>

export type ComposedReport = {
  title: string
  body: Report | null
  // The days clicks and visits compare with.
  compare: Window | null
  // Every chapter with data for this scope, chosen or not.
  chapters: BuiltChapter[]
  // Chosen chapters that show nothing, each with its reason.
  missing: { chapter: ReportChapter; reason: EmptyReason }[]
  // Chapters that show figures without the values before or without their table.
  gaps: { chapter: ReportChapter; gap: ReportGap }[]
}

export type ComposeDraft = Omit<ReportDraft, 'period' | 'rival' | 'settings'> & {
  settings: Omit<ReportSettings, 'compare' | 'layout'> & {
    layout?: ReportSettings['layout'] | undefined
    // A monthly edition names the calendar month before.
    compare: Baseline
  }
  // Keep the place of a chosen chapter without data, as scheduled editions do.
  notes?: boolean
}
const comparedDays = (period: Window | undefined, compare: Baseline) =>
  typeof compare === 'object'
    ? compare
    : period && compare !== 'none'
      ? comparedWindow(period, compare)
      : null

export function reportTitle(language: ReportLanguage, theme: Report['theme'], period?: Window) {
  return (
    reportText(language)(theme === 'work' ? 'rsTitleWork' : 'rpDefault') +
    (period ? ' · ' + periodLabel(period, language) : '')
  )
}

// The one place a report is put together: create dialog, preview, API and scheduled editions.
export function composeReport(
  site: ReportSite,
  readings: ReportReadings,
  { settings, title, intro, texts, notes }: ComposeDraft,
  brand?: ReportBrand | null,
): ComposedReport {
  const { language, theme, depth, layout } = settings
  const t = reportText(language)
  const chapters = buildChapters(site, readings, language, depth, theme, settings.compare)
  const window = reportWindow(readings)
  const found = arrange(chapters, settings.chapters, language, window)
  const full =
    depth === 'changes' ? buildChapters(site, readings, language, 'full', theme, settings.compare) : []
  const hidden = (key: ReportChapter) => full.find((c) => c.chapter === key)
  const missing = settings.chapters
    .filter((key) => !found.some((c) => c.chapter === key))
    .map((chapter) => ({
      chapter,
      reason: emptyReason(chapter, site, readings, settings, hidden(chapter)),
    }))
  // An edition notes missing data, but not a chapter that "Changes" leaves out.
  const noted = new Set(
    missing.flatMap(({ chapter, reason }) =>
      depth === 'full' || !['left_out', 'nothing_found', 'no_comparison'].includes(reason)
        ? chapter
        : [],
    ),
  )
  // Editions note every quiet chapter. Other reports only when nothing moved at all.
  const quiet =
    notes || !found.length
      ? missing.flatMap((m) => quietNote(hidden(m.chapter), m.reason, language))
      : []
  const period = window ?? reportPeriod(found.length ? found : quiet)
  const chosen =
    notes && period && (found.length || quiet.length)
      ? [
          ...found.filter((c) => c.chapter === 'summary'),
          ...settings.chapters.flatMap((key) =>
            key === 'summary'
              ? []
              : noted.has(key)
                ? chapterNote(key, site, period, language)
                : [...found, ...quiet].filter((c) => c.chapter === key),
          ),
        ]
      : found.length
        ? found
        : quiet
  const defaultIntro = t('rpDefaultIntro', { domain: site.domain })
  const defaultTitle = reportTitle(language, theme, period)
  const body = Report.safeParse({
    kind: 'report',
    ...(chosen.some((c) => c.chapter === 'rivals') &&
      readings.rival?.id && { rival: readings.rival.id }),
    language,
    ...(layout && { layout }),
    theme,
    depth,
    intro: intro ?? defaultIntro,
    compare: settings.compare,
    generatedText:
      !texts?.length &&
      (intro ?? defaultIntro) === defaultIntro &&
      (title ?? defaultTitle) === defaultTitle,
    period,
    sections: chosen.map(({ chapter, section }) => {
      const own = texts?.find((text) => text.chapter === chapter)
      return {
        ...section,
        ...(own?.heading && { heading: own.heading }),
        ...(own?.text && { text: own.text }),
        ...(own?.next && { next: own.next }),
      }
    }),
    ...(brand && { brand }),
  })
  return {
    title: title ?? defaultTitle,
    body: body.success ? body.data : null,
    compare: comparedDays(period, settings.compare),
    chapters,
    missing,
    gaps: found.flatMap(({ chapter, gaps = [] }) => gaps.map((gap) => ({ chapter, gap }))),
  }
}

// What brings data for a source. A report never buys anything itself.
export const reportSteps = {
  googleSearch: { code: 'connect_search', label: 'rsNextSearch' },
  rankings: { code: 'measure_rankings', label: 'rsNextRankings' },
  visitors: { code: 'connect_visitors', label: 'rsNextVisitors' },
  audit: { code: 'run_audit', label: 'rsNextAudit' },
  domains: { code: 'read_domains', label: 'rsNextDomains' },
  visibility: { code: 'measure_visibility', label: 'rsNextAi' },
  local: { code: 'measure_areas', label: 'rsNextLocal' },
  work: { code: 'finish_tasks', label: 'rsNextWork' },
} as const satisfies Record<ReportSource, { code: string; label: ReportLabel }>
// Competitors and links come from the same source, but another step brings each of them.
const chapterSteps = {
  rivals: { code: 'add_competitor', label: 'rsNextDomains' },
  links: { code: 'read_links', label: 'rsNextLinks' },
} as const satisfies Partial<Record<ReportChapter, { code: string; label: ReportLabel }>>
export const ReportStep = z.strictObject({
  source: z.enum(reportSources),
  code: z.enum([...Object.values(reportSteps), ...Object.values(chapterSteps)].map(({ code }) => code)),
  text: z.string(),
})
export function reportStep(
  source: ReportSource,
  language: ReportLanguage,
  chapter?: ReportChapter,
): z.infer<typeof ReportStep> {
  const own = chapter === 'rivals' || chapter === 'links' ? chapterSteps[chapter] : undefined
  const { code, label } = own ?? reportSteps[source]
  return { source, code, text: reportText(language)(label) }
}
const EmptyChapter = z.strictObject({ chapter: ReportChapter, reason: z.enum(emptyReasons) })
export const ReportOptions = z.strictObject({
  workspaceId: WorkspaceId,
  period: Window,
  sources: z.array(
    z.strictObject({
      source: z.enum(reportSources),
      // The newest measurement day inside the period.
      measured: z.iso.date().nullable(),
      chapters: z.array(ReportChapter),
      missing: z.array(EmptyChapter),
      next: ReportStep.nullable(),
    }),
  ),
  defaults: ReportSettings,
  withheld: WithheldChapters.optional(),
})
export type ReportOptions = z.infer<typeof ReportOptions>
export const ReportOutline = z.strictObject({
  workspaceId: WorkspaceId,
  title: DocumentTitle,
  // Null while no chosen chapter has data.
  body: Report.nullable(),
  compare: Window.nullable(),
  // The step brings the figures. Null where new data would not change anything.
  missing: z.array(EmptyChapter.extend({ next: ReportStep.nullable() })),
  gaps: z.array(z.strictObject({ chapter: ReportChapter, gap: z.enum(reportGaps) })),
  withheld: WithheldChapters.optional(),
})
export type ReportOutline = z.infer<typeof ReportOutline>
// A withheld chapter has no next step, nobody would find new data missing there.
export function outline(
  workspaceId: WorkspaceId,
  composed: ComposedReport,
  language: ReportLanguage,
  withheld?: ReportSnapshot['withheld'],
) {
  const shut = withheldChapters(withheld).filter(({ chapter }) =>
    composed.missing.some((entry) => entry.chapter === chapter),
  )
  return ReportOutline.parse({
    workspaceId,
    title: composed.title,
    body: composed.body,
    compare: composed.compare,
    gaps: composed.gaps,
    missing: composed.missing.flatMap(({ chapter, reason }) => {
      if (shut.some((entry) => entry.chapter === chapter)) return []
      const source = chapterSource(chapter)
      const helps =
        ['not_connected', 'not_measured', 'no_comparison'].includes(reason) ||
        (chapter === 'work' && reason === 'nothing_found')
      return [{ chapter, reason, next: source && helps ? reportStep(source, language, chapter) : null }]
    }),
    ...(withheld && { withheld: shut }),
  })
}
// The sources of the website with their chapters. A switched-off module has none.
export function sourceOverview(
  chapters: readonly BuiltChapter[],
  {
    site,
    readings,
    withheld,
  }: Pick<ReportSnapshot, 'withheld'> & {
    site: ReportSite
    readings: ReportReadings
  },
  settings: Pick<ReportSettings, 'language' | 'depth' | 'theme'>,
) {
  const shut = withheldChapters(withheld).map(({ chapter }) => chapter)
  return reportSources.flatMap((source) => {
    const possible = sourceChapters[source].filter(
      (key) => chapterOn(key, site.modules) && !shut.includes(key),
    )
    if (!possible.length) return []
    const own = chapters.filter((c) => c.source === source)
    const present = possible.filter((key) => own.some((c) => c.chapter === key))
    return [
      {
        source,
        measured:
          own
            .map((c) => c.section.date)
            .sort()
            .at(-1) ?? null,
        chapters: present,
        missing: possible
          .filter((key) => !present.includes(key))
          .map((chapter) => ({ chapter, reason: emptyReason(chapter, site, readings, settings) })),
        next: present.length ? null : reportStep(source, settings.language),
      },
    ]
  })
}
