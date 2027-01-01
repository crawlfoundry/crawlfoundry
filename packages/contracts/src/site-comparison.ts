import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { largeHtmlBytes, Rule, ruleLevel, Severity, slowResponseMs } from './audit-rules.ts'
import { median } from './domain-field.ts'
import { LinkCheckReason } from './link-checks.ts'
import { rateVital } from './vitals.ts'

// Some pages of the website beside as many of every confirmed competitor, read by the own crawler
// under the same conditions (docs/public/site-audit.md, site_comparisons.sql). No audit: every page
// is read once, without a browser, and nothing but these counts is kept.
export const comparedPages = 10
const count = z.int().min(0)

// The rules of the audit that judge each value. A value without a rule is only shown.
export const measureRules = {
  response: ['response_slow', 'response_very_slow'],
  size: ['html_large'],
  files: [],
  title: ['title_missing', 'title_multiple'],
  description: ['description_missing', 'description_multiple'],
  heading: ['heading_missing', 'heading_multiple'],
  structured: ['jsonld_malformed'],
  images: ['alt_missing'],
  index: ['noindex'],
} as const satisfies Record<string, readonly Rule[]>
export const ComparedMeasure = z.enum(
  Object.keys(measureRules) as [keyof typeof measureRules, ...(keyof typeof measureRules)[]],
)
export type ComparedMeasure = z.infer<typeof ComparedMeasure>
export const comparedRules: ReadonlySet<Rule> = new Set(Object.values(measureRules).flat())

export const ComparedFacts = z.strictObject({
  // Until the first byte of the answer arrived, the connection included.
  ms: count.nullable(),
  bytes: count,
  // Files the HTML itself names. What scripts load later is not among them.
  scripts: count,
  styles: count,
  images: count,
  // Images without a text for people who cannot see them. An empty text is a decision.
  missingAlt: count,
  titles: count,
  descriptions: count,
  headings: count,
  // Things described for search engines (JSON-LD).
  structured: count,
  noindex: z.boolean(),
  rules: z.array(Rule).max(20),
})
export type ComparedFacts = z.infer<typeof ComparedFacts>

export const Rating = z.enum(['good', 'medium', 'poor'])
export type Rating = z.infer<typeof Rating>
// An error of the audit is poor, everything else it finds is medium. Structured data is a chance
// and no duty, so a page without it is not judged.
export function rateMeasure(facts: ComparedFacts, measure: ComparedMeasure): Rating | null {
  // The audit needs two slow answers for a finding. Here the one shown value is judged on its scale.
  if (measure === 'response') {
    if (facts.ms === null) return null
    if (facts.ms > slowResponseMs.error) return 'poor'
    return facts.ms > slowResponseMs.warning ? 'medium' : 'good'
  }
  const broken = facts.rules.filter((rule) => (measureRules[measure] as readonly Rule[]).includes(rule))
  if (broken.length) return broken.some((rule) => ruleLevel(rule) === 'error') ? 'poor' : 'medium'
  if (measure === 'files' || (measure === 'structured' && !facts.structured)) return null
  return 'good'
}
export const filesOf = ({ scripts, styles, images }: ComparedFacts) => scripts + styles + images
// The value of one page: milliseconds, bytes or a number. Null: nothing was measured.
export function measureValue(facts: ComparedFacts, measure: ComparedMeasure): number | null {
  switch (measure) {
    case 'response':
      return facts.ms
    case 'size':
      return facts.bytes
    case 'files':
      return filesOf(facts)
    case 'title':
      return facts.titles
    case 'description':
      return facts.descriptions
    case 'heading':
      return facts.headings
    case 'structured':
      return facts.structured
    case 'images':
      return facts.missingAlt
    case 'index':
      return facts.noindex ? 0 : 1
  }
}

export const ComparisonState = z.enum(['running', 'complete', 'stopped'])
export type ComparisonState = z.infer<typeof ComparisonState>
export const ComparisonId = z.uuid()
export const ComparedPage = z.strictObject({
  // Null for a program that may not know this address.
  url: z.string().max(2100).nullable(),
  // home: the start page. known: from saved data. link: found on the start page.
  source: z.enum(['home', 'known', 'link']),
  state: z.enum(['waiting', 'read', 'unreachable']),
  reason: LinkCheckReason.nullable(),
  // The answer of the server, only when it was an error.
  status: z.int().nullable(),
  facts: ComparedFacts.nullable(),
})
export type ComparedPage = z.infer<typeof ComparedPage>
// Pages by their worst finding.
const grades = z.strictObject({ good: count, medium: count, poor: count })
export const ComparedSummary = grades.extend({
  // response, size and files: the middle page. All others: pages without a finding, for structured
  // the pages that carry it. Null: no page was read.
  value: z.number().min(0).nullable(),
  rating: Rating.nullable(),
})
export type ComparedSummary = z.infer<typeof ComparedSummary>
export const ComparedSite = z.strictObject({
  host: z.string().max(253),
  own: z.boolean(),
  // Pages of this website, how many are done and how many could be read.
  total: count,
  done: count,
  read: count,
  // Why no page could be read.
  reason: LinkCheckReason.nullable(),
  measures: z.record(ComparedMeasure, ComparedSummary),
  pages: grades,
  // Broken rules, errors first, with the pages that break them.
  findings: z.array(z.strictObject({ rule: Rule, severity: Severity, pages: count })),
})
export type ComparedSite = z.infer<typeof ComparedSite>
const sums = new Set<ComparedMeasure>(['response', 'size', 'files'])
const worst = (ratings: (Rating | null)[]): Rating | null =>
  ratings.includes('poor')
    ? 'poor'
    : ratings.includes('medium')
      ? 'medium'
      : ratings.includes('good')
        ? 'good'
        : null
const graded = (ratings: (Rating | null)[]) => {
  const of = (wanted: Rating) => ratings.filter((rating) => rating === wanted).length
  return { good: of('good'), medium: of('medium'), poor: of('poor') }
}
function summaryOf(facts: ComparedFacts[], measure: ComparedMeasure): ComparedSummary {
  const ratings = facts.map((page) => rateMeasure(page, measure))
  const counts = graded(ratings)
  if (!facts.length) return { value: null, rating: null, ...counts }
  if (!sums.has(measure)) return { value: counts.good, rating: worst(ratings), ...counts }
  const value = median(facts.flatMap((page) => measureValue(page, measure) ?? []))
  const rating =
    value === null || measure === 'files'
      ? null
      : measure === 'response'
        ? rateVital('ttfb', value)
        : value >= largeHtmlBytes
          ? 'medium'
          : 'good'
  return { value: value === null ? null : Math.round(value), rating, ...counts }
}
// What the pages of one website say together. An unread page counts nowhere.
export function comparedSite(
  { host, own }: { host: string; own: boolean },
  pages: Pick<ComparedPage, 'state' | 'reason' | 'facts'>[],
): ComparedSite {
  const facts = pages.flatMap((page) => page.facts ?? [])
  const done = pages.filter(({ state }) => state !== 'waiting').length
  const rules = Map.groupBy(
    facts.flatMap((page) => page.rules),
    (rule) => rule,
  )
  return {
    ...{ host, own, total: pages.length, done, read: facts.length },
    reason: done === pages.length && !facts.length ? (pages[0]?.reason ?? null) : null,
    measures: Object.fromEntries(
      ComparedMeasure.options.map((measure) => [measure, summaryOf(facts, measure)]),
    ) as ComparedSite['measures'],
    pages: graded(
      facts.map(
        (page) => worst(ComparedMeasure.options.map((measure) => rateMeasure(page, measure))) ?? 'good',
      ),
    ),
    findings: [...rules]
      .map(([rule, found]) => ({
        ...{ rule, severity: ruleLevel(rule) === 'error' ? ('error' as const) : ('warning' as const) },
        pages: found.length,
      }))
      .toSorted((a, b) =>
        a.severity === b.severity ? b.pages - a.pages : a.severity === 'error' ? -1 : 1,
      ),
  }
}

export const SiteComparison = z.strictObject({
  workspaceId: WorkspaceId,
  // This person may start a comparison.
  mayRun: z.boolean(),
  // The crawler of the installation is ready.
  ready: z.boolean(),
  // The newest one or the one that was asked for. Null: nobody started one yet.
  comparison: z
    .strictObject({
      ...{ id: ComparisonId, state: ComparisonState },
      ...{ startedAt: count, finishedAt: count.nullable() },
    })
    .nullable(),
  // The website, then its competitors. Without any page: it is not part of this comparison.
  sites: z.array(ComparedSite.extend({ list: z.array(ComparedPage).max(comparedPages) })),
})
export type SiteComparison = z.infer<typeof SiteComparison>
