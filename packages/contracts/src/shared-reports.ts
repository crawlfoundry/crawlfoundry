import { z } from 'zod'
import { Revision, Site, WorkspaceId } from './access.ts'
import { MailAddress } from './mail.ts'
import type { Window } from './analytics.ts'
import type { ImpactMeasurement } from './agents.ts'
import type { AuditSummary } from './audit.ts'
import { DocumentId, DocumentTitle, Report, ReportBrand } from './documents.ts'
import { belongsTo } from './market-snapshots.ts'
import { VitalMetric, vitalReading, type Vitals } from './monitoring.ts'

export const ReleaseState = z.strictObject({
  id: DocumentId,
  version: Revision,
  siteRevision: Revision,
  releasedAt: z.int().positive().nullable(),
  recipients: z.int().nonnegative(),
  eligible: z.boolean(),
})
export type ReleaseState = z.infer<typeof ReleaseState>
export const ReleaseCommand = ReleaseState.pick({ id: true, version: true, siteRevision: true }).extend({
  action: z.enum(['release', 'withdraw']),
  confirmed: z.literal(true),
})
export type ReleaseCommand = z.infer<typeof ReleaseCommand>

// A customer receives an authenticated reading reference, never a document or workspace identifier.
export const SharedReportKey = z.string().regex(/^[a-f0-9]{64}$/)
export const SharedReportSummary = z.strictObject({
  key: SharedReportKey,
  title: DocumentTitle,
  domain: Site.shape.domain,
  period: Report.shape.period,
})
export const SharedReport = SharedReportSummary.extend({
  language: Report.shape.language.unwrap(),
  layout: Report.shape.layout,
  intro: Report.shape.intro,
  theme: Report.shape.theme,
  depth: Report.shape.depth,
  brand: Report.shape.brand,
  sections: z
    .array(
      Report.shape.sections.element.pick({
        heading: true,
        text: true,
        date: true,
        metrics: true,
        chapter: true,
        table: true,
        chart: true,
        next: true,
      }),
    )
    .min(1)
    .max(20),
})
export type SharedReport = z.infer<typeof SharedReport>
export const ReportPreview = SharedReport.omit({ key: true })
export type ReportPreview = z.infer<typeof ReportPreview>
export const SharedReportsQuery = z.strictObject({ page: z.int().min(1).max(5000) })
export const sharedReportLimit = 25
export const SharedReportIndex = z.strictObject({
  items: z.array(SharedReportSummary).max(sharedReportLimit),
  more: z.boolean(),
})
export type SharedReportIndex = z.infer<typeof SharedReportIndex>

// A schedule freezes a new edition of a report from stored data. It never buys data.
export const ScheduleCadence = z.enum(['weekly', 'monthly'])
export type ScheduleCadence = z.infer<typeof ScheduleCadence>
// Weekly: ISO weekday 1 (Monday) to 7. Monthly: day 1 to 28 so every month has the slot.
export const ScheduleDay = z.int().min(1).max(28)
const validDay = (plan: { cadence: ScheduleCadence; day: number }) =>
  plan.cadence === 'monthly' || plan.day <= 7
export const ScheduleState = z.enum(['active', 'paused', 'ended'])
export const EditionState = z.enum(['pending', 'ready', 'empty', 'skipped'])
export const editionLimit = 50
export const ReportSchedule = z.strictObject({
  id: DocumentId,
  canChange: z.boolean(),
  schedule: z
    .strictObject({
      version: Revision,
      cadence: ScheduleCadence,
      day: ScheduleDay,
      state: ScheduleState,
      nextAt: z.int().positive().nullable(),
    })
    .refine(validDay)
    .nullable(),
  editions: z
    .array(
      z.strictObject({
        dueAt: z.int().positive(),
        period: Report.shape.period,
        state: EditionState,
        documentId: DocumentId.nullable(),
      }),
    )
    .max(editionLimit),
})
export type ReportSchedule = z.infer<typeof ReportSchedule>
export const ScheduleCommand = z.discriminatedUnion('action', [
  z
    .strictObject({
      id: DocumentId,
      version: Revision.nullable(),
      action: z.literal('save'),
      cadence: ScheduleCadence,
      day: ScheduleDay,
    })
    .refine(validDay),
  z.strictObject({ id: DocumentId, version: Revision, action: z.enum(['pause', 'resume', 'end']) }),
])
export type ScheduleCommand = z.infer<typeof ScheduleCommand>

// Report sections are composed by the editor and by scheduled editions from the
// same builders and texts. Inputs are aggregates. Phrases, URLs, answers and
// link lists never enter a section.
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
export type ReportPart = { key: ReportPartKey; period: Window; section: ReportSection }
export type ReportLanguage = 'de' | 'en'

export const reportSectionMessages = {
  rpHeadAudit: ['Site Audit', 'Site audit'],
  rpHeadMonitoring: ['Besucher', 'Visitors'],
  rpHeadSearch: ['Google-Suche', 'Google Search'],
  rpHeadRankings: ['Rankings', 'Rankings'],
  rpHeadCompetition: ['Wettbewerbsanalyse', 'Competitor analysis'],
  rpHeadBacklinks: ['Backlinks', 'Backlinks'],
  rpHeadVisibility: ['KI-Sichtbarkeit', 'AI visibility'],
  rpNoData: [
    'Für diesen Zeitraum liegen keine gespeicherten Daten vor.',
    'No stored data is available for this period.',
  ],
  rpMissingOnDate: ['Messung fehlt zum Termin', 'Measurement missing on the date'],
  rpSourceKeywords: ['Keyword-Datenbank', 'Keyword database'],
  rpSourceWork: ['Action Center', 'Action Center'],
  rpSourceAnswers: ['KI-Check', 'AI check'],
  rpOriginApp: ['Antworten aus den Apps', 'Answers from the apps'],
  rpOriginSearch: ['Antworten aus der Google-Suche', 'Answers from Google Search'],
  rpOriginApi: ['Antworten der KI-Modelle', 'Answers of the AI models'],
  rpDesktop: ['Desktop', 'Desktop'],
  rpKwTracked: ['Beobachtet', 'Tracked'],
  rpKwMeasured: ['Mit Suchergebnissen', 'With results'],
  rpKwTopTen: ['Top 10', 'Top 10'],
  rpDmShared: ['Gemeinsame Keywords', 'Shared keywords'],
  rpDmAhead: ['Du liegst vorn', 'You are ahead'],
  rpDmBehind: ['Wettbewerber vorn', 'Competitor ahead'],
  rpDmOnlyRival: ['Nur Wettbewerber', 'Competitor only'],
  rpBlDomains: ['Verweisende Domains', 'Referring domains'],
  rpBlActive: ['Aktiv', 'Active'],
  rpBlNew: ['Neu', 'New'],
  rpBlLost: ['Verloren', 'Lost'],
  rpVisAnswers: ['Antworten', 'Answers'],
  rpVisMentions: ['Erwähnungen', 'Mentions'],
  rpVisCitations: ['Zitate', 'Citations'],
  rpVitalLcp: ['Laden', 'Loading'],
  rpVitalInp: ['Reaktion', 'Responsiveness'],
  rpVitalCls: ['Stabilität', 'Stability'],
  rpVitalFcp: ['Erster sichtbarer Inhalt', 'First visible content'],
  rpVitalTtfb: ['Erstes Byte', 'First byte'],
  rpVitalCount: [
    '{count, plural, one {# Messung} other {# Messungen}}',
    '{count, plural, one {# measurement} other {# measurements}}',
  ],
  rpVitalCountUnknown: ['Anzahl unbekannt', 'Sample size unknown'],
  rpVitalHelp: [
    'Jeder Wert zeigt das 75. Perzentil (P75) der Messungen für die gesamte Website im angegebenen Zeitraum. Bei wenigen Messungen ist die Aussagekraft begrenzt.',
    'Each value shows the 75th percentile (P75) of measurements across the site during the selected period. Small samples are less reliable.',
  ],
  rpVitalExtra: [
    'FCP und TTFB ergänzen die drei Core Web Vitals.',
    'FCP and TTFB complement the three Core Web Vitals.',
  ],
  rpWork: ['Erledigte Arbeiten', 'Completed work'],
  rpWorkApplied: ['Als umgesetzt markiert', 'Marked as applied'],
  rpWorkExport: ['Im HTML-Export nachgeprüft', 'Rechecked in HTML export'],
  rpWorkRendered: ['Mit JavaScript nachgeprüft', 'Rechecked with JavaScript'],
  rpFixedRendered: ['Mit JavaScript als behoben bestätigt', 'Confirmed fixed with JavaScript'],
  rpWorkHttp: ['Über HTTP oder HTTPS nachgeprüft', 'Rechecked over HTTP or HTTPS'],
  rpFixedExport: ['Im HTML-Export behoben', 'Fixed in HTML export'],
  rpFixedHttp: ['Über HTTP oder HTTPS als behoben bestätigt', 'Confirmed fixed over HTTP or HTTPS'],
  rpWorkSearch: ['Bei Google nachgemessen', 'Rechecked in Google Search'],
  rpBetter: ['Suchleistung verbessert', 'Search performance improved'],
  rpStable: ['Suchleistung unverändert', 'Search performance unchanged'],
  rpWorse: ['Suchleistung verschlechtert', 'Search performance declined'],
  rpSearchImpact: [
    'Je Aufgabe zählt die Entwicklung der Klicks oder der Position. Ein Anstieg allein belegt keine technische Korrektur.',
    'Each task tracks clicks or position. An improvement alone cannot confirm a technical fix.',
  ],
  rpImpact: ['Wirkung nach 28 Tagen gemessen', 'Impact measured after 28 days'],
  rpImpactMore: ['Danach mehr Klicks aus Google', 'More clicks from Google afterwards'],
  rpImpactFewer: ['Danach weniger Klicks aus Google', 'Fewer clicks from Google afterwards'],
  rpImpactDetail: [
    'Die Wirkung vergleicht je Aufgabe die Klicks auf den geänderten Seiten in 28 Tagen vor und 28 Tagen nach der Umsetzung laut Google Search Console. Andere Änderungen, Saison und Google-Updates können mitwirken. Der Vergleich belegt keine Ursache.',
    'Impact compares, for each task, the clicks on the changed pages in the 28 days before and the 28 days after the change, according to Google Search Console. Other changes, season and Google updates can contribute. The comparison does not prove a cause.',
  ],
  rpWorkLocal: [
    'Korrekturen im HTML-Export belegen keine Änderung an der veröffentlichten Website.',
    'Fixes in an HTML export do not confirm a change on the published website.',
  ],
  rpWorkDetail: [
    'Die Umsetzung zählt ab der Bestätigung im Team. Pro Arbeitspaket zählt nur die jüngste Nachprüfung, sofern sie im Zeitraum liegt und mit dem Ausgangszustand vergleichbar ist. Grundlage sind gespeicherte Belege und Kalendertage in UTC.',
    'Work is counted when the team marks it as applied. Only the latest recheck for each item counts if it falls in this period and can be compared with the baseline. Counts use saved evidence and UTC dates.',
  ],
  rpVitals: ['Core Web Vitals', 'Core Web Vitals'],
  rpVitalsNext: [
    'Prüfe, wie schnell die wichtigsten Inhalte laden, wie die Seite auf Eingaben reagiert und ob Elemente beim Laden springen.',
    'Check how quickly the main content loads, how the page responds to input and whether elements shift as the page loads.',
  ],
  rpCompetitionSummary: [
    'Der Vergleich mit {domain} umfasst {count, plural, one {einen Suchbegriff} other {# Suchbegriffe}} aus den gespeicherten Google-Ergebnissen für Desktop.',
    'The comparison with {domain} covers {count, plural, one {one search term} other {# search terms}} from saved desktop Google results.',
  ],
  rpCompetitionPartial: [
    'Grundlage sind die ersten {shown, number} von {total, number} Suchbegriffen.',
    'This selection is based on the first {shown, number} of {total, number} search terms.',
  ],
  rpCompetitionCheck: [
    'Behalte gemeinsame Suchbegriffe im Blick und vergleiche die Positionen nach der nächsten Messung.',
    'Track shared search terms and compare positions after the next measurement.',
  ],
  rpCompetitionNext: [
    'Prüfe zuerst die gemeinsamen Suchbegriffe, bei denen der Wettbewerber vor deiner Website erscheint.',
    'Start with shared searches where the competitor outranks your website.',
  ],
  rpLinksKeep: [
    'Vergleiche bei der nächsten Auswertung, welche Domains neu auf die Website verweisen.',
    'In the next report, check which domains have started linking to the website.',
  ],
  rpLinkPartial: [
    'Der gespeicherte Auszug enthält nur einen Teil der Backlinks.',
    'The saved snapshot contains only some of the backlinks.',
  ],
  rpLinkWindow: [
    'Aktive Links zählen zum Bestand am Stichtag. Neue und verlorene Links beziehen sich auf den Messzeitraum.',
    'Active links reflect the inventory at the cutoff date. New and lost links refer to the measurement period.',
  ],
  rpLinkNext: [
    'Prüfe bei verlorenen Links, ob die Zielseite noch erreichbar ist.',
    'For lost links, check that the destination still works.',
  ],
  rpQuestionsPartial: [
    'Die Auswahl berücksichtigt {shown, number} von {total, number} Fragen.',
    'The selection covers {shown, number} of {total, number} questions.',
  ],
  rpGerman: ['Deutsch', 'German'],
  rpEnglish: ['Englisch', 'English'],
  rpRankings: [
    '{total, plural, one {Für das beobachtete Keyword liegen Suchergebnisse vor.} other {Für {measured, number} von # beobachteten Keywords liegen Suchergebnisse vor.}} Bei {top, plural, one {einem Keyword} other {# Keywords}} steht die Website unter den ersten zehn organischen Treffern.',
    '{total, plural, one {Search results are available for the tracked keyword.} other {Search results are available for {measured, number} of # tracked keywords.}} The website ranks in the top ten organic results for {top, number} of them.',
  ],
  rpRankingsUnconfirmed: [
    '{count, plural, one {Ein Keyword fehlte} other {# Keywords fehlten}} in der letzten Messung. Dieser Verlust ist noch unbestätigt, deshalb zählt die vorherige Position.',
    '{count, plural, one {One keyword was} other {# keywords were}} missing from the last measurement. This loss is not confirmed yet, so the previous position counts.',
  ],
  rpRankingsNext: [
    'Pro Keyword zählt die letzte Messung im Zeitraum. Prüfe in den Rankings, für welche Keywords Messungen fehlen.',
    'Each keyword uses its last measurement in this period. Check Rankings for keywords without measurements.',
  ],
  rpAnswers: [
    'Je Frage und KI-Modell zählt die letzte Antwort. {total, plural, one {Eine Antwort wurde ausgewertet.} other {# Antworten wurden ausgewertet.}} {mentions, plural, one {Eine Antwort erwähnt die Marke.} other {# Antworten erwähnen die Marke.}} {cited, plural, one {Eine Antwort verlinkt auf die Website.} other {# Antworten verlinken auf die Website.}}',
    'Only the latest answer for each question and model counts. {total, plural, one {One answer was analysed.} other {# answers were analysed.}} {mentions, plural, one {One answer mentions the brand.} other {# answers mention the brand.}} {cited, plural, one {One answer links to the website.} other {# answers link to the website.}}',
  ],
  rpAnswersPartial: [
    'Die Auswahl umfasst die letzten {shown, number} von {total, number} Messungen.',
    'The selection covers the latest {shown, number} of {total, number} observations.',
  ],
  rpAnswersNext: [
    'Vergleiche in der KI-Sichtbarkeit die Quellen der Antworten mit und ohne Markenbezug.',
    'In AI visibility, compare the sources of answers with and without a brand mention.',
  ],
} as const satisfies Record<string, readonly [string, string]>
export type ReportSectionLabel = keyof typeof reportSectionMessages
type Args = Record<string, string | number>

// The section texts use plain, number and plural arguments only. The editor's
// message catalog formats the same strings with its full ICU implementation.
function closing(text: string, start: number) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return i
  }
  throw new Error('Unbalanced message')
}
function render(text: string, args: Args, language: ReportLanguage, count?: number): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? ''
    if (char === '#' && count !== undefined) out += count.toLocaleString(language)
    else if (char !== '{') out += char
    else {
      const end = closing(text, i)
      const inner = text.slice(i + 1, end)
      i = end
      const [name = '', type, ...rest] = inner.split(',')
      const value = args[name.trim()]
      if (type === undefined) out += String(value)
      else if (type.trim() === 'number') out += Number(value).toLocaleString(language)
      else {
        const n = Number(value)
        const body = rest.join(',')
        const options = new Map<string, string>()
        for (let at = 0; at < body.length;) {
          const open = body.indexOf('{', at)
          if (open < 0) break
          const stop = closing(body, open)
          options.set(body.slice(at, open).trim(), body.slice(open + 1, stop))
          at = stop + 1
        }
        const branch =
          options.get('=' + n) ??
          options.get(new Intl.PluralRules(language).select(n)) ??
          options.get('other') ??
          ''
        out += render(branch, args, language, n)
      }
    }
  }
  return out
}
export function reportText(language: ReportLanguage) {
  return (key: ReportSectionLabel, args: Args = {}) =>
    render(reportSectionMessages[key][language === 'de' ? 0 : 1], args, language)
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
} as const satisfies Record<ReportPartKey, ReportSectionLabel>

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
export function missingPart(key: ReportPartKey, period: Window, language: ReportLanguage): ReportPart {
  const t = reportText(language)
  const heading = t(reportPartHeadings[key])
  return {
    key,
    period,
    section: {
      part: reportPartTypes[key],
      heading,
      source: heading + ' · ' + t('rpMissingOnDate'),
      date: period.to,
      text: t('rpNoData'),
    },
  }
}

type Context = { language: ReportLanguage; label: (period: Window) => string }
const lines = (...items: (string | false | null | undefined)[]) => items.filter(Boolean).join('\n\n')
function counts(language: ReportLanguage, ...items: [ReportSectionLabel, number][]) {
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
} as const satisfies Record<VitalMetric, ReportSectionLabel>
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
type Task = { workspaceId: string; decision: string | null; decidedAt: number | null; state: string }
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

// Keep links to individual tasks in the editor only. Documents freeze aggregate values.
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

// Finished measurements of implemented tasks (ImpactMeasurement), dated by the day
// their later window was complete. Interim values never enter a report.
export type ReportImpactItem = Pick<ImpactMeasurement, 'state' | 'readAt' | 'before' | 'after'>
// A result belongs to the day it became final, so one that arrives late is still reported once.
export function reportImpact(
  site: Pick<ReportWorkSite, 'modules'>,
  measurements: readonly ReportImpactItem[],
  includes: (date: string) => boolean,
) {
  if (!site.modules?.includes('googleSearch')) return []
  return measurements.flatMap(({ state, readAt, before, after }) =>
    state === 'done' && readAt && before && after && includes(day(readAt))
      ? [{ date: day(readAt), change: after.clicks - before.clicks }]
      : [],
  )
}

export function workPart(
  rows: ReturnType<typeof reportWork>,
  { language }: Context,
  impact: ReturnType<typeof reportImpact> = [],
): ReportPart | undefined {
  const t = reportText(language)
  const days = rows.flatMap(({ applied, checked }) =>
    [applied, checked].filter((date) => date !== undefined),
  )
  days.push(...impact.map((item) => item.date))
  days.sort()
  const from = days[0],
    to = days.at(-1)
  if (!from || !to) return
  const metrics: ReportMetric[] = []
  const count = (value: number) => value.toLocaleString(language)
  const applied = rows.filter((row) => row.applied).length
  if (applied) metrics.push({ label: t('rpWorkApplied'), value: count(applied) })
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
  if (impact.length)
    metrics.push(
      { label: t('rpImpact'), value: count(impact.length) },
      { label: t('rpImpactMore'), value: count(impact.filter((item) => item.change > 0).length) },
      { label: t('rpImpactFewer'), value: count(impact.filter((item) => item.change < 0).length) },
    )
  return {
    key: 'work',
    period: { from, to },
    section: {
      part: 'work',
      heading: t('rpWork'),
      source: t('rpSourceWork'),
      date: to,
      text: lines(
        t('rpWorkDetail'),
        rows.some((row) => row.source === 'export') && t('rpWorkLocal'),
        search.length > 0 && t('rpSearchImpact'),
        impact.length > 0 && t('rpImpactDetail'),
      ),
      metrics,
    },
  }
}

// Public report links (ADR 0010): /r/<id>#<secret>. The secret travels only in the
// fragment and in a POST body. The server stores its SHA-256 digest.
export const PublicLinkId = z.string().regex(/^[A-Za-z0-9_-]{12}$/)
export const PublicLinkSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const PublicLinkExpiry = z.enum(['30d', '90d', '1y', 'never'])
export type PublicLinkExpiry = z.infer<typeof PublicLinkExpiry>
export const publicLinkDays = { '30d': 30, '90d': 90, '1y': 365, never: null } as const
export const PublicLinkPassword = z.string().min(8).max(200)
export const PublicLinkInfo = z.strictObject({
  id: PublicLinkId,
  createdAt: z.int().positive(),
  expiresAt: z.int().positive().nullable(),
  revokedAt: z.int().positive().nullable(),
  views: z.int().nonnegative(),
  lastViewedAt: z.int().positive().nullable(),
  firstViewedAt: z.int().positive().nullable(),
  password: z.boolean(),
})
export type PublicLinkInfo = z.infer<typeof PublicLinkInfo>
export const PublicLinks = z.strictObject({ items: z.array(PublicLinkInfo).max(50) })
export const CreatePublicLink = z.strictObject({
  expiry: PublicLinkExpiry,
  password: PublicLinkPassword.optional(),
  confirmed: z.literal(true),
})
export type CreatePublicLink = z.infer<typeof CreatePublicLink>
export const CreatedPublicLink = PublicLinkInfo.extend({ secret: PublicLinkSecret })
export type CreatedPublicLink = z.infer<typeof CreatedPublicLink>
export const OpenPublicReport = z.strictObject({
  id: PublicLinkId,
  secret: PublicLinkSecret,
  password: z.string().min(1).max(200).optional(),
})
export type OpenPublicReport = z.infer<typeof OpenPublicReport>
// Unknown, revoked, expired, foreign and wrong secrets all answer not_found.
export const PublicReportResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('password'), retry: z.boolean() }),
  z.strictObject({ state: z.literal('ready'), report: ReportPreview }),
])
export type PublicReportResult = z.infer<typeof PublicReportResult>

// Branding (report_delivery.sql). The organization default and an optional complete
// override per website. Sender name and reply address shape the delivery e-mail.
export { ReportBrand } from './documents.ts'
const BrandRecord = z.strictObject({
  version: z.int().positive(),
  brand: ReportBrand,
  senderName: z.string().trim().min(1).max(120).nullable(),
  replyTo: MailAddress.nullable(),
  updatedAt: z.int().positive(),
})
export const BrandState = z.strictObject({
  workspaceId: WorkspaceId,
  canManageSite: z.boolean(),
  canManageOrg: z.boolean(),
  organization: BrandRecord.nullable(),
  site: BrandRecord.nullable(),
})
export type BrandState = z.infer<typeof BrandState>
export const SaveBrand = z.strictObject({
  scope: z.enum(['org', 'site']),
  version: z.int().min(0),
  // Null removes the website override, so the organization default applies again.
  brand: ReportBrand.nullable(),
  senderName: z.string().trim().min(1).max(120).nullable(),
  replyTo: MailAddress.nullable(),
})
export type SaveBrand = z.infer<typeof SaveBrand>
// The brand in force for one website: its override, else the organization default.
export function effectiveBrand(state: BrandState | undefined) {
  return state?.site ?? state?.organization ?? null
}

// Delivery: one public link e-mailed to up to five external addresses.
export const recipientLimit = 5
export const SendReport = z.strictObject({
  recipients: z
    .array(MailAddress)
    .min(1)
    .max(recipientLimit)
    .refine((list) => new Set(list.map((a) => a.toLowerCase())).size === list.length),
  note: z.string().trim().min(1).max(2000).optional(),
  expiry: PublicLinkExpiry,
  confirmed: z.literal(true),
})
export type SendReport = z.infer<typeof SendReport>
export const SentReport = z.strictObject({
  link: CreatedPublicLink,
  // Without a configured mail server the request fails as unavailable and stores nothing.
  queued: z.int().nonnegative(),
})
export type SentReport = z.infer<typeof SentReport>
export const ReportActivityQuery = z.strictObject({ ids: z.array(DocumentId).min(1).max(25) })
export const ReportActivity = z.strictObject({
  workspaceId: WorkspaceId,
  items: z
    .array(
      z.strictObject({
        id: DocumentId,
        links: z.int().nonnegative(),
        firstViewedAt: z.int().positive().nullable(),
        sentAt: z.int().positive().nullable(),
        recipients: z
          .array(z.strictObject({ address: MailAddress, state: z.enum(['pending', 'sent', 'failed']) }))
          .max(recipientLimit),
      }),
    )
    .max(25),
})
export type ReportActivity = z.infer<typeof ReportActivity>
export const RecipientSuggestions = z.array(MailAddress).max(20)

// Recipients of the editions of a scheduled report (docs/reports.md). Readers get an
// empty plan with canManage false.
export const ReportPlan = z.strictObject({
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  canManage: z.boolean(),
  recipients: z.array(MailAddress).max(recipientLimit),
  note: z.string().min(1).max(2000).nullable(),
  version: z.int().min(0),
})
export type ReportPlan = z.infer<typeof ReportPlan>
export const SaveReportPlan = z.strictObject({
  version: z.int().min(0),
  recipients: z
    .array(MailAddress)
    .max(recipientLimit)
    .refine((list) => new Set(list.map((a) => a.toLowerCase())).size === list.length),
  note: z.string().trim().min(1).max(2000).nullable(),
})
export type SaveReportPlan = z.infer<typeof SaveReportPlan>
