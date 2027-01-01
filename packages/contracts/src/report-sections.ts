import { z } from 'zod'
import type { Window } from './analytics.ts'
import { impactDays, ImpactMeasurement } from './agents.ts'
import { ruleText } from './audit-export.ts'
import { Rule } from './audit-rules.ts'
import type { AuditSummary } from './audit.ts'
import { Report, type ReportChart } from './documents.ts'
import { belongsTo } from './market-snapshots.ts'
import { VitalMetric, vitalReading, type Vitals } from './monitoring.ts'
import {
  reportSectionMessages,
  reportText,
  type ReportLabel,
  type ReportLanguage,
} from './report-text.ts'
import { TaskSource } from './task-work.ts'

// Report sections are composed by the editor and by scheduled editions from the
// same builders and texts. Task details use only a number, a known subject and a site path.
export const ReportPartKey = z.enum([
  'audit',
  'monitoring',
  'vitals',
  'googleSearch',
  'work',
  'keywords',
  'competition',
  'backlinks',
  'visibility',
])
export type ReportPartKey = z.infer<typeof ReportPartKey>
export const ReportSectionPart = Report.shape.sections.element.shape.part.unwrap()
export type ReportSectionPart = z.infer<typeof ReportSectionPart>
export const reportPartTypes = {
  audit: 'audit',
  monitoring: 'visitors',
  vitals: 'vitals',
  googleSearch: 'search',
  work: 'work',
  keywords: 'rankings',
  competition: 'competition',
  backlinks: 'backlinks',
  visibility: 'visibility',
} as const satisfies Record<ReportPartKey, ReportSectionPart>
const reportPartKeys = {
  audit: 'audit',
  visitors: 'monitoring',
  vitals: 'vitals',
  search: 'googleSearch',
  work: 'work',
  rankings: 'keywords',
  competition: 'competition',
  backlinks: 'backlinks',
  visibility: 'visibility',
} as const satisfies Record<ReportSectionPart, ReportPartKey>
export type ReportSection = Report['sections'][number]
export type ReportMetric = NonNullable<ReportSection['metrics']>[number]
export type ReportPart = {
  key: ReportPartKey
  period: Window
  section: ReportSection
  // Keep the unit fixed across the chart.
  viewsOnly?: boolean
  compareGroups?: boolean
  days?: { date: string; value: number | null }[]
  // A comparison was wanted, and the stored days before do not suffice for it.
  uncompared?: boolean
}

export const reportPartHeadings = {
  audit: 'rpHeadAudit',
  monitoring: 'rpHeadMonitoring',
  vitals: 'rpVitals',
  googleSearch: 'rpHeadSearch',
  work: 'rpWork',
  keywords: 'rpHeadRankings',
  competition: 'rpHeadCompetition',
  backlinks: 'rpHeadBacklinks',
  visibility: 'rpHeadVisibility',
} as const satisfies Record<ReportPartKey, ReportLabel>

export type TemplateSection =
  string | { heading?: string | null | undefined; part?: ReportSectionPart | null | undefined }

// Standard sections identify their type with part. Only legacy reports without
// any part value fall back to matching standard headings in either language.
export function templateParts(sections: readonly TemplateSection[]) {
  const partOf = (entry: TemplateSection) =>
    typeof entry === 'string' ? undefined : ReportSectionPart.safeParse(entry.part).data
  const hasPart = sections.some((entry) => partOf(entry) !== undefined)
  const known = new Map<string, ReportPartKey>()
  if (!hasPart)
    for (const key of ReportPartKey.options)
      for (const text of reportSectionMessages[reportPartHeadings[key]])
        known.set(text.trim().toLowerCase(), key)
  const order: ReportPartKey[] = []
  for (const entry of sections) {
    const part = partOf(entry)
    const key = hasPart
      ? part && reportPartKeys[part]
      : typeof entry === 'string'
        ? known.get(entry.trim().toLowerCase())
        : entry.heading != null
          ? known.get(entry.heading.trim().toLowerCase())
          : undefined
    if (key && !order.includes(key)) order.push(key)
  }
  return order
}

// A selected section without stored data keeps its place with a short note.
export function missingSection(
  heading: string,
  period: Window,
  language: ReportLanguage,
): ReportSection {
  const t = reportText(language)
  return {
    heading,
    source: heading + ' · ' + t('rpMissingOnDate'),
    date: period.to,
    text: t('rpNoData'),
  }
}
export function missingPart(key: ReportPartKey, period: Window, language: ReportLanguage): ReportPart {
  const heading = reportText(language)(reportPartHeadings[key])
  return {
    key,
    period,
    section: {
      part: reportPartTypes[key],
      ...missingSection(heading, period, language),
      ...(key === 'backlinks' && { links: 'own' as const }),
    },
  }
}

type Context = { language: ReportLanguage; label: (period: Window) => string }
const lines = (...items: (string | false | null | undefined)[]) => items.filter(Boolean).join('\n\n')
function counts(language: ReportLanguage, ...items: [ReportLabel, number][]) {
  const t = reportText(language)
  return items.map(([key, value]) => ({ label: t(key), value: value.toLocaleString(language) }))
}

export function rankingsPart(
  input: {
    tracked: number
    measured: number
    top: number
    // Keywords whose loss is not confirmed yet. Their previous position counts.
    unconfirmed: number
    from: string
    to: string
  },
  { language }: Context,
): ReportPart | undefined {
  if (input.measured < 1) return undefined
  const t = reportText(language)
  return {
    key: 'keywords',
    period: { from: input.from, to: input.to },
    section: {
      part: 'rankings',
      heading: t('rpHeadRankings'),
      source: t('rpSourceKeywords'),
      date: input.to,
      text: lines(
        t('rpRankings', { total: input.tracked, measured: input.measured, top: input.top }),
        input.unconfirmed > 0 && t('rpRankingsUnconfirmed', { count: input.unconfirmed }),
        t('rpRankingsNext'),
      ),
      metrics: counts(
        language,
        ['rpKwTracked', input.tracked],
        ['rpKwMeasured', input.measured],
        ['rpKwTopTen', input.top],
      ),
    },
  }
}

export function competitionPart(
  input: {
    domain: string
    market: string
    language: string
    count: number
    shown: number
    total: number
    shared: number
    ahead: number
    behind: number
    onlyRival: number
    from: string
    to: string
  },
  { language, label }: Context,
): ReportPart | undefined {
  if (input.count < 1) return undefined
  const t = reportText(language)
  const period = { from: input.from, to: input.to }
  const region = new Intl.DisplayNames(language, { type: 'region' }).of(input.market) ?? input.market
  return {
    key: 'competition',
    period,
    section: {
      part: 'competition',
      heading: t('rpHeadCompetition'),
      source: [
        'Google',
        region,
        t(input.language === 'de' ? 'rpGerman' : 'rpEnglish'),
        t('rpDesktop'),
        label(period),
      ].join(' · '),
      date: input.to,
      text: lines(
        t('rpCompetitionSummary', { count: input.count, domain: input.domain }),
        input.total > input.shown &&
          t('rpCompetitionPartial', { shown: input.shown, total: input.total }),
        t(input.behind ? 'rpCompetitionNext' : 'rpCompetitionCheck'),
      ),
      metrics: counts(
        language,
        ['rpDmShared', input.shared],
        ['rpDmAhead', input.ahead],
        ['rpDmBehind', input.behind],
        ['rpDmOnlyRival', input.onlyRival],
      ),
    },
  }
}

// Two saved lists of linking domains from the link database: the newest one of the period and the one
// before. Null: the lists cannot tell. Only complete ones prove a loss.
export type LinkStock = {
  workspaceId: string
  date: string
  since: string | null
  partial: boolean
  domains: { now: number | null; before: number | null }
  links: { now: number | null; before: number | null }
  fresh: number | null
  gone: number | null
  // The strongest domains that went, then the ones that came.
  rows: { domain: string; authority: number | null; state: 'new' | 'lost'; date: string }[]
}
export function linkStockPart(stock: LinkStock, from: string, { language, label }: Context): ReportPart {
  const t = reportText(language)
  const number = (value: number) => value.toLocaleString(language)
  const percent = (now: number, before: number) =>
    (((now - before) / before) * 100).toLocaleString(language, {
      signDisplay: 'exceptZero',
      maximumFractionDigits: 1,
    }) + (language === 'de' ? '\u00a0%' : '%')
  const compared = (key: ReportLabel, { now, before }: LinkStock['links']): ReportMetric[] =>
    now === null
      ? []
      : [
          {
            label: t(key),
            value: number(now),
            ...(before !== null && { previous: number(before) }),
            ...(before && { change: percent(now, before) }),
          },
        ]
  const { gone, rows } = stock
  const counted = (key: ReportLabel, value: number | null): ReportMetric[] =>
    value === null ? [] : [{ label: t(key), value: number(value) }]
  const worst = rows.find((row) => row.state === 'lost')
  return {
    key: 'backlinks',
    period: { from, to: stock.date },
    section: {
      part: 'backlinks',
      heading: t('rpHeadBacklinks'),
      source: t('rpLinkDatabase'),
      links: 'bought',
      date: stock.date,
      metrics: [
        ...compared('rpBlDomains', stock.domains),
        ...compared('rpBlLinks', stock.links),
        ...counted('rpBlLostDomains', gone),
        ...counted('rpBlNewDomains', stock.fresh),
      ],
      text: lines(
        worst &&
          t(worst.authority === null ? 'rpLinkWorstUnrated' : 'rpLinkWorst', {
            domain: worst.domain,
            authority: worst.authority ?? 0,
          }),
        stock.since
          ? t('rpLinkSince', { date: label({ from: stock.since, to: stock.since }) })
          : t('rpLinkAlone'),
        stock.partial && t('rpLinkPartial'),
        t(gone ? 'rpLinkNext' : 'rpLinksKeep'),
      ),
    },
  }
}

export function backlinksPart(
  input: {
    from: string
    date: string
    partial: boolean
    domains: number
    active: number
    recent: number
    lost: number
  },
  { language }: Context,
): ReportPart | undefined {
  if (input.active + input.lost < 1) return undefined
  const t = reportText(language)
  return {
    key: 'backlinks',
    period: { from: input.from, to: input.date },
    section: {
      part: 'backlinks',
      heading: t('rpHeadBacklinks'),
      source: t('rpHeadBacklinks'),
      links: 'own',
      date: input.date,
      metrics: counts(
        language,
        ['rpBlDomains', input.domains],
        ['rpBlActive', input.active],
        ['rpBlNew', input.recent],
        ['rpBlLost', input.lost],
      ),
      text: lines(
        t('rpLinkWindow'),
        input.partial && t('rpLinkPartial'),
        t(input.lost ? 'rpLinkNext' : 'rpLinksKeep'),
      ),
    },
  }
}

export function visibilityPart(
  input: {
    total: number
    mentions: number
    cited: number
    from: string
    to: string
    answers?: { shown: number; total: number }
    questions?: { shown: number; total: number }
    // Only one origin is counted. Without it all stored answers were read.
    origin?: 'app' | 'search' | 'api' | 'unknown'
  },
  { language, label }: Context,
): ReportPart | undefined {
  if (input.total < 1) return undefined
  const t = reportText(language)
  const { answers, questions } = input
  const origin =
    input.origin && input.origin !== 'unknown'
      ? ({ app: 'rpOriginApp', search: 'rpOriginSearch', api: 'rpOriginApi' } as const)[input.origin]
      : undefined
  const period = { from: input.from, to: input.to }
  return {
    key: 'visibility',
    period,
    section: {
      part: 'visibility',
      heading: t('rpHeadVisibility'),
      source: [t('rpSourceAnswers'), origin && t(origin), label(period)].filter(Boolean).join(' · '),
      date: input.to,
      text: lines(
        t('rpAnswers', { total: input.total, mentions: input.mentions, cited: input.cited }),
        answers && answers.total > answers.shown && t('rpAnswersPartial', answers),
        questions &&
          questions.total > questions.shown &&
          questions.shown > 0 &&
          t('rpQuestionsPartial', questions),
        t('rpAnswersNext'),
      ),
      metrics: counts(
        language,
        ['rpVisAnswers', input.total],
        ['rpVisMentions', input.mentions],
        ['rpVisCitations', input.cited],
      ),
    },
  }
}

const vitalLabels = {
  lcp: 'rpVitalLcp',
  inp: 'rpVitalInp',
  cls: 'rpVitalCls',
  fcp: 'rpVitalFcp',
  ttfb: 'rpVitalTtfb',
} as const satisfies Record<VitalMetric, ReportLabel>
function vitalValue(metric: VitalMetric, value: number, language: ReportLanguage) {
  if (metric === 'lcp' || metric === 'fcp')
    return (value / 1000).toLocaleString(language, { maximumFractionDigits: 4 }) + ' s'
  if (metric === 'inp' || metric === 'ttfb') return value.toLocaleString(language) + ' ms'
  if (value > 0 && value < 0.0001)
    return '< ' + (0.0001).toLocaleString(language, { maximumFractionDigits: 4 })
  return value.toLocaleString(language, { maximumFractionDigits: 4 })
}

// Vitals describe one complete snapshot period, never a slice of it.
export function vitalsPart(
  input: {
    vitals: Vitals
    period: Window
    date: string
    source: string
    notes?: (string | false | null | undefined)[]
  },
  { language }: Context,
): ReportPart | undefined {
  const t = reportText(language)
  const metrics: ReportMetric[] = []
  for (const metric of VitalMetric.options) {
    const { p75, count } = vitalReading(input.vitals, metric)
    if (p75 === null) continue
    const sample = count === null ? t('rpVitalCountUnknown') : t('rpVitalCount', { count })
    metrics.push({
      label: [t(vitalLabels[metric]), metric.toUpperCase(), sample].join(' · '),
      value: vitalValue(metric, p75, language),
    })
  }
  if (!metrics.length) return undefined
  const extra = (['fcp', 'ttfb'] as const).some((key) => vitalReading(input.vitals, key).p75 !== null)
  return {
    key: 'vitals',
    period: input.period,
    section: {
      part: 'vitals',
      heading: t('rpVitals'),
      source: input.source,
      date: input.date,
      metrics,
      text: lines(
        t('rpVitalHelp') + (extra ? ' ' + t('rpVitalExtra') : ''),
        ...(input.notes ?? []),
        t('rpVitalsNext'),
      ),
    },
  }
}

// Work packages as the editor and the edition worker read them. Only the
// fields that decide whether a task counts are required.
type AuditProof =
  | { state: 'expired' }
  | {
      state: 'retained'
      auditId: string
      evidenceId: string
      checkedAt: number
      outcome: string
      snapshot: { domain: string; source: AuditSummary['source'] } | null
    }
type SearchProof =
  | { state: 'expired' }
  | {
      state: 'retained'
      evidenceId: string
      checkedAt: number
      outcome: string
      snapshot: { url: string; query: string | null; criterion: string; span: number }
    }
type Task = {
  workspaceId: string
  number?: number | undefined
  decision: string | null
  decidedAt: number | null
  state: string
}
export const ReportTaskEntry = z.strictObject({
  number: z.int().positive(),
  source: TaskSource,
  rule: Rule.nullable().catch(null),
  path: z
    .string()
    .max(1024)
    .regex(/^\/(?!\/)[^?#@\\\s]*$/u)
    .nullable()
    .catch(null),
  createdAt: z.int().positive(),
  decidedAt: z.int().positive().nullable(),
})
export type ReportTaskEntry = z.infer<typeof ReportTaskEntry>
export type ReportWorkItem =
  | (Task & { kind?: 'audit' | undefined; before: AuditProof; after: AuditProof | null })
  | (Task & { kind: 'search'; before: SearchProof; after: SearchProof | null })
export type ReportWorkSite = {
  workspaceId: string
  domain: string
  modules?: readonly string[] | undefined
  receivedAudits?: readonly string[] | undefined
}
const day = (time: number) => new Date(time).toISOString().slice(0, 10)

function workEvidence(site: ReportWorkSite, task: ReportWorkItem) {
  let source: 'http' | 'export' | 'rendered' | 'search'
  let valid: boolean
  if (task.kind === 'search') {
    if (task.before.state !== 'retained' || !site.modules?.includes('googleSearch')) return undefined
    const base = task.before.snapshot
    if (!belongsTo(new URL(base.url).hostname, site.domain)) return undefined
    source = 'search'
    const next = task.after?.state === 'retained' && task.after.snapshot
    valid =
      !!next &&
      next.url === base.url &&
      next.query === base.query &&
      next.criterion === base.criterion &&
      next.span === base.span
  } else {
    // An accepted archive is for the receiving team only. A task copied
    // from it must not feed a customer report, even after a local recheck.
    if (task.before.state !== 'retained' || site.receivedAudits?.includes(task.before.auditId))
      return undefined
    const base = task.before.snapshot
    if (!base || base.domain !== site.domain || base.source === 'sample') return undefined
    source = base.source
    valid =
      task.after?.state === 'retained' &&
      task.after.snapshot?.domain === site.domain &&
      task.after.snapshot.source === source &&
      task.after.auditId !== task.before.auditId &&
      (task.after.outcome === 'fixed' || task.after.outcome === 'still_present')
  }
  return { source, valid }
}

// Keep links to individual tasks in the editor only.
export function reportWork<T extends ReportWorkItem>(
  site: ReportWorkSite,
  tasks: readonly T[],
  includes: (date: string) => boolean,
) {
  const rows: {
    task: T
    source: 'http' | 'export' | 'rendered' | 'search'
    applied?: string
    checked?: string
  }[] = []
  for (const original of tasks) {
    const task: ReportWorkItem = original
    const { before, after, decidedAt } = task
    if (
      task.workspaceId !== site.workspaceId ||
      task.decision !== 'applied' ||
      decidedAt === null ||
      task.state === 'expired' ||
      before.state !== 'retained' ||
      before.outcome !== 'baseline' ||
      after?.state === 'expired'
    )
      continue
    const date = day(decidedAt)
    const applied = includes(date) ? date : undefined
    const proof = workEvidence(site, task)
    if (!proof) continue
    const { source, valid } = proof
    const checked =
      valid &&
      after?.state === 'retained' &&
      before.state === 'retained' &&
      after.outcome === task.state &&
      after.evidenceId !== before.evidenceId &&
      after.checkedAt >= decidedAt &&
      includes(day(after.checkedAt))
        ? day(after.checkedAt)
        : undefined
    if (applied || checked)
      rows.push({ task: original, source, ...(applied && { applied }), ...(checked && { checked }) })
  }
  return rows
}

export const ReportImpact = ImpactMeasurement.pick({
  state: true,
  readAt: true,
  before: true,
  after: true,
}).extend({
  number: z.int().positive().optional(),
  liveAt: ImpactMeasurement.shape.liveAt.optional(),
  dueAt: ImpactMeasurement.shape.dueAt.optional(),
  days: ImpactMeasurement.shape.days.optional(),
  reason: ImpactMeasurement.shape.reason.optional(),
})
export type ReportImpactItem = z.infer<typeof ReportImpact>
// done: the day the change went live. due: the day its result is final, while that lies ahead.
type ImpactRow = { date: string; number?: number; done?: string } & (
  | { before: { clicks: number }; after: { clicks: number }; change: number; reason: null }
  | { reason: 'measuring' | 'missing_days' | 'no_pages'; due?: string }
)

// A result belongs to the day it became final, so one that arrives late is still reported once.
export function reportImpact(
  site: Pick<ReportWorkSite, 'modules'>,
  measurements: readonly ReportImpactItem[],
  includes: (date: string) => boolean,
  now = Date.now(),
) {
  if (!site.modules?.includes('googleSearch')) return []
  const rows: ImpactRow[] = []
  for (const { state, readAt, liveAt, dueAt, number, days, reason, before, after } of measurements) {
    const at = state === 'done' ? readAt : liveAt
    if (state === 'ended' || !at || !includes(day(at))) continue
    const base = { date: day(at), ...(number && { number }), ...(liveAt && { done: day(liveAt) }) }
    // Older snapshots only contained done rows. The database requires both windows for done.
    const complete = !days || (days.before === impactDays && days.after === impactDays)
    if (state === 'done' && complete && before && after) {
      rows.push({
        ...base,
        before: { clicks: before.clicks },
        after: { clicks: after.clicks },
        change: after.clicks - before.clicks,
        reason: null,
      })
    } else
      rows.push({
        ...base,
        reason: reason ?? (state === 'measuring' ? 'measuring' : 'missing_days'),
        ...(state === 'measuring' && dueAt && dueAt > now && { due: day(dueAt) }),
      })
  }
  return rows
}

// A chart holds at most as many.
const impactRows = 24
type WorkRow = (ImpactRow | { date: string; number: number; reason: 'open' | 'unmeasured' }) & {
  entry?: ReportTaskEntry
  checked?: ReportLabel
}
const checkedWork = new Map<string, ReportLabel>([
  ['fixed', 'rpWorkFixed'],
  ['still_present', 'rpWorkRemains'],
  ['improved', 'rpBetter'],
  ['unchanged', 'rpStable'],
  ['worse', 'rpWorse'],
])

function taskRows(
  steps: readonly ReportTaskEntry[],
  impact: ImpactRow[],
  proofs: ReturnType<typeof reportWork>,
  period?: Window,
) {
  const measured = new Map(impact.map((row) => [row.number, row]))
  const checks = new Map(proofs.filter((row) => row.checked).map((row) => [row.task.number, row]))
  const finished: WorkRow[] = []
  const open: WorkRow[] = []
  for (const entry of steps) {
    const { number, createdAt, decidedAt } = entry
    if (period && day(createdAt) > period.to) continue
    if (decidedAt === null) {
      open.push({ entry, number, date: period?.to ?? day(createdAt), reason: 'open' })
      continue
    }
    const date = day(decidedAt)
    if (period && date > period.to) continue
    const result = measured.get(number)
    const proof = checks.get(number)
    if (period && date < period.from && !result && !proof) continue
    const checked = proof && checkedWork.get(proof.task.state)
    finished.push({
      ...(result ?? { number, date: proof?.checked ?? date, reason: 'unmeasured' as const }),
      entry,
      ...(checked && { checked }),
    })
  }
  // Keep both groups visible even when the table cannot show every task.
  const room = Math.max(impactRows / 2, impactRows - open.length)
  return [...finished.slice(0, room), ...open, ...finished.slice(room)]
}

function taskCells(
  { entry, checked }: WorkRow,
  language: ReportLanguage,
  date: (value: string) => string,
) {
  if (!entry) return
  const t = reportText(language)
  const labels = {
    audit: 'rsSrcAudit',
    search: 'rsChSearch',
    free: 'rpImpactTask',
    link: 'rsChLinks',
    spam: 'rsChLinks',
    ranking: 'rsSrcRankings',
    gap: 'rsChRivals',
    market: 'rsSrcDomains',
    answer_lab: 'rsChAi',
    study: 'rsChRivals',
    comparison: 'rsChWork',
  } as const
  const subject = entry.rule ? ruleText(entry.rule, language).title : t(labels[entry.source])
  const done = entry.decidedAt
  const status = done === null ? t('rpWorkNext') : t('rpWorkDone', { date: date(day(done)) })
  const page = entry.path ?? t('rpImpactNoPage')
  return [
    '#' + entry.number + ' · ' + subject,
    page,
    [status, checked && t(checked)].filter(Boolean).join(' · '),
  ]
}

// Each task keeps its own two figures. Two tasks may share a page, so nothing is added up.
// The chart holds the same rows as numbers, the document draws them into the table.
function impactLists(all: WorkRow[], language: ReportLanguage) {
  const t = reportText(language)
  const missing = {
    measuring: 'rpImpactPending',
    no_pages: 'rpImpactNoPage',
    missing_days: 'rpImpactIncomplete',
    open: 'rpWorkNext',
    unmeasured: 'rpWorkUnmeasured',
  } as const
  const formatter = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' })
  const date = (value: string) => formatter.format(Date.parse(value))
  const count = (value: number) => value.toLocaleString(language)
  const rows = all.slice(0, impactRows)
  const cells = rows.map((row) => taskCells(row, language, date))
  const total = all.length > impactRows ? { total: all.length } : {}
  const shorten = (text: string) => (text.length > 300 ? text.slice(0, 299).toWellFormed() + '…' : text)
  if (rows.every((row) => row.reason === 'open' || row.reason === 'unmeasured'))
    return {
      table: {
        columns: [t('rpImpactTask'), t('rpWorkPage'), t('rpWorkState')],
        numeric: [],
        rows: cells.map((row) => row?.map(shorten) ?? []),
        ...total,
      },
    }
  const names = rows.map(({ number, entry, date: reported, ...rest }) => {
    if (entry) return '#' + entry.number
    const done = 'done' in rest ? rest.done : undefined
    return !number
      ? date(done ?? reported)
      : done
        ? t('rpImpactName', { number, date: date(done) })
        : '#' + number
  })
  const table = {
    columns: [
      ...[t('rpImpactTask'), t('rpImpactBefore'), t('rpImpactAfter')],
      ...[t('rpImpactChange'), t('rpImpactNote')],
    ],
    numeric: [1, 2, 3],
    rows: rows.map((row, i) => {
      const [subject, page, status] = cells[i] ?? []
      const task = subject
        ? shorten([subject, row.reason !== 'open' && status, page].filter(Boolean).join(' · '))
        : (names[i] ?? '')
      if (row.reason)
        return [
          ...[task, '–', '–', '–'],
          'due' in row && row.due ? t('rpImpactFrom', { date: date(row.due) }) : t(missing[row.reason]),
        ]
      const change = row.change.toLocaleString(language, { signDisplay: 'exceptZero' })
      return [task, count(row.before.clicks), count(row.after.clicks), change, '–']
    }),
    ...total,
  }
  const values = (side: 'before' | 'after') =>
    rows.map((row) => (row.reason === null ? row[side].clicks : null))
  const chart: ReportChart = {
    kind: 'bars',
    labels: names,
    series: [
      { name: t('rpImpactBefore'), values: values('before') },
      { name: t('rpImpactAfter'), values: values('after') },
    ],
  }
  return { table, chart }
}

export function workPart(
  rows: ReturnType<typeof reportWork>,
  { language }: Context,
  impact: ReturnType<typeof reportImpact> = [],
  steps?: readonly ReportTaskEntry[],
  period?: Window,
): ReportPart | undefined {
  const t = reportText(language)
  const tasks: WorkRow[] = steps ? taskRows(steps, impact, rows, period) : impact
  const days = rows.flatMap(({ applied, checked }) =>
    [applied, checked].filter((date) => date !== undefined),
  )
  days.push(...tasks.map((item) => item.date))
  days.sort()
  const from = days[0],
    to = days.at(-1)
  if (!from || !to) return
  const metrics: ReportMetric[] = []
  const count = (value: number) => value.toLocaleString(language)
  const applied = steps
    ? tasks.filter(({ entry }) => entry?.decidedAt && (!period || day(entry.decidedAt) >= period.from))
        .length
    : rows.filter((row) => row.applied).length
  if (applied) metrics.push({ label: t('rpWorkApplied'), value: count(applied) })
  const pending = tasks.filter((row) => row.reason === 'open').length
  if (pending) metrics.push({ label: t('rpWorkOpen'), value: count(pending) })
  const labels = {
    http: ['rpWorkHttp', 'rpFixedHttp'],
    rendered: ['rpWorkRendered', 'rpFixedRendered'],
    export: ['rpWorkExport', 'rpFixedExport'],
  } as const
  for (const source of ['http', 'rendered', 'export'] as const) {
    const checks = rows.filter((row) => row.source === source && row.checked)
    if (checks.length)
      metrics.push(
        { label: t(labels[source][0]), value: count(checks.length) },
        {
          label: t(labels[source][1]),
          value: count(checks.filter(({ task }) => task.state === 'fixed').length),
        },
      )
  }
  const search = rows.filter((row) => row.source === 'search' && row.checked)
  if (search.length) {
    metrics.push({ label: t('rpWorkSearch'), value: count(search.length) })
    const label = { improved: 'rpBetter', unchanged: 'rpStable', worse: 'rpWorse' } as const
    for (const state of ['improved', 'unchanged', 'worse'] as const)
      metrics.push({
        label: t(label[state]),
        value: count(search.filter(({ task }) => task.state === state).length),
      })
  }
  // Tasks are counted, not clicks: two tasks may share a page.
  const measured = tasks.filter((item) => item.reason === null)
  if (measured.length)
    metrics.push(
      { label: t('rpImpact'), value: count(measured.length) },
      { label: t('rpImpactMore'), value: count(measured.filter((item) => item.change > 0).length) },
      { label: t('rpImpactFewer'), value: count(measured.filter((item) => item.change < 0).length) },
    )
  return {
    key: 'work',
    period: { from, to },
    section: {
      part: 'work',
      ...(tasks.length > 0 && impactLists(tasks, language)),
      heading: t(steps ? 'rsChWork' : 'rpWork'),
      source: t('rpSourceWork'),
      date: to,
      text: lines(
        pending > 0 && t('rpWorkPending'),
        (applied > 0 || rows.length > 0) && t('rpWorkDetail'),
        rows.some((row) => row.source === 'export') && t('rpWorkLocal'),
        search.length > 0 && t('rpSearchImpact'),
        tasks.some((row) => row.reason !== 'open' && row.reason !== 'unmeasured') && t('rpImpactDetail'),
      ),
      metrics: metrics.slice(0, 12),
    },
  }
}
