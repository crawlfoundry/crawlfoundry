import { z } from 'zod'
import { AuditId, OrganizationId, UrlId, WorkspaceId } from './access.ts'
import { AuditSummary, RunRetention } from './audit.ts'
import { CrawlPath } from './fetch.ts'
import { PageHost, RepeatedLink, Rule, ruleLevel, ruleSeverity, type RuleLevel } from './evidence.ts'
import { fileRule, fileRules, ruleComparable } from './audit-rules.ts'
export { fileRule, ruleComparable }

const amount = z.int().nonnegative()
const share = z.int().min(0).max(100)
// A newer rule set may store keys this build does not know yet. Readers keep
// them in the response and only label known rules.
const RuleKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
// A vocabulary type name. A newer parser may know types this build does not.
const TypeKey = z.string().regex(/^[A-Z][A-Za-z]{0,39}$/)

// Upper bounds (inclusive) of the chart buckets. The last bucket holds every
// larger value. The database mirrors them in audit_data_gaps.sql and stores
// them with the counts, so a later change keeps older runs readable.
export const chartBounds = {
  // Unicode code points. titleRange and descriptionRange fall on bucket edges.
  title: [0, 9, 29, 44, 60, 75],
  description: [0, 49, 99, 129, 160, 200],
  // Words of the main text.
  words: [0, 99, 149, 299, 599, 999, 1999],
  // Internal links found on a page (the outgoing count of the page list).
  outgoing: [0, 9, 24, 49, 99, 199],
  // Milliseconds from request to the complete answer.
  elapsed: [200, 500, 1000, 2000, 5000],
  // UTF-8 bytes of the HTML.
  bytes: [25_000, 50_000, 100_000, 250_000, 500_000],
} as const
export type ChartKey = keyof typeof chartBounds
export const Buckets = z
  .strictObject({
    bounds: z.array(z.int().nonnegative()).min(1).max(12),
    counts: z.array(amount).min(2).max(13),
  })
  .refine(
    ({ bounds, counts }) =>
      counts.length === bounds.length + 1 && bounds.every((b, i) => i === 0 || b > bounds[i - 1]!),
  )
export type Buckets = z.infer<typeof Buckets>

export const AssetCoverage = z.strictObject({
  checked: amount,
  unchecked: amount,
  limit: amount,
  robots: amount,
  throttled: amount,
  unreachable: amount,
  restricted: amount,
})
export type AssetCoverage = z.infer<typeof AssetCoverage>

// Compact counts stored with every published run. Details stay only for the
// last three complete runs, these numbers stay with the summary. Null groups
// were not measurable for that run, for example without a link graph.
export const RunStats = z.strictObject({
  version: z.literal(1),
  assets: AssetCoverage.optional(),
  checked: amount,
  http: z.strictObject({
    ok: amount,
    redirect: amount,
    clientError: amount,
    serverError: amount,
    unknown: amount,
  }),
  // Pages with at least one error rule and pages with any finding.
  errors: amount,
  affected: amount,
  rules: z.record(RuleKey, z.int().positive()),
  indexable: amount,
  noindex: amount,
  canonical: z.strictObject({
    self: amount,
    other: amount,
    none: amount,
    problem: amount,
    unmeasured: amount,
  }),
  hreflang: z.strictObject({ with: amount, problems: amount, without: amount }),
  markup: z.strictObject({ measured: amount, with: amount, attention: amount }),
  // Only when the run evaluated a sitemap. outside counts measured HTML pages
  // that were found by crawling but are not listed in the sitemap.
  // HTML size in UTF-8 bytes from parsers that record it. Absent before rule set 5.
  size: z
    .strictObject({
      measured: amount,
      under50: amount,
      under100: amount,
      under250: amount,
      under500: amount,
      large: amount,
      median: amount.nullable(),
    })
    .nullable()
    .optional(),
  sitemap: z.strictObject({ listed: amount, outside: amount }).nullable(),
  // Distinct other referring pages per checked page, never the entry page.
  // orphans (audit_keep_complete.sql): pages listed in an evaluated sitemap
  // without a referring page, null without one, absent for runs counted before.
  // These counts are lower bounds unless CrawlExtent.linkMetrics is assessable.
  links: z
    .strictObject({
      noSources: amount,
      oneSource: amount,
      noContent: amount,
      weak: amount,
      orphans: amount.nullable().optional(),
    })
    .nullable(),
  depth: z
    .strictObject({
      zero: amount,
      one: amount,
      two: amount,
      three: amount,
      fourFive: amount,
      sixPlus: amount,
      unreachable: amount,
      median: amount,
      p90: amount,
      max: amount,
    })
    .nullable(),
  // Shares from 0 to 100: reachable within three clicks, linked from at
  // least two other pages and linked from the content of another page.
  structure: z.strictObject({ hierarchy: share, distribution: share, density: share }).nullable(),
  // Added with audit_data_gaps.sql. Absent for runs counted before.
  // Each affected page once, at its most severe level: error, warning or notice
  // (see ruleLevel). The three sum to `affected`, `error` equals `errors`.
  levels: z.strictObject({ error: amount, warning: amount, notice: amount }).optional(),
  // Pages per value range for charts. Null where no page of the run recorded the value.
  charts: z
    .strictObject({
      title: Buckets.nullable(),
      description: Buckets.nullable(),
      words: Buckets.nullable(),
      outgoing: Buckets.nullable(),
      elapsed: Buckets.nullable(),
      bytes: Buckets.nullable(),
    })
    .optional(),
  // Every stored internal link occurrence of the run, self links included, so
  // the link trend reaches runs whose details were removed. redirect: the link
  // address answered with a redirect. broken: the target answered 4xx or 5xx,
  // never counted for a static export.
  linkTotals: z
    .strictObject({
      all: amount,
      content: amount,
      navigation: amount,
      footer: amount,
      nofollow: amount,
      redirect: amount,
      broken: amount,
    })
    .optional(),
  // Structured data per vocabulary type: pages carrying it and typed entities
  // of that type. Occurrences are null when a page was measured by an older
  // parser that kept no per type count.
  structuredTypes: z
    .record(TypeKey, z.strictObject({ pages: z.int().positive(), occurrences: amount.nullable() }))
    .optional(),
})
export type RunStats = z.infer<typeof RunStats>
export const errorRules = Rule.options.filter((rule) => ruleSeverity(rule) === 'error')

// Prevalence curve of the previous product's health score: a few affected
// pages cost little, a tenth of the pages already half of the weight.
function prevalence(share: number) {
  if (share <= 0.01) return 10 * share
  if (share <= 0.1) return 0.1 + ((share - 0.01) * 0.4) / 0.09
  if (share <= 0.5) return 0.4 + share
  return 0.9 + (share - 0.5) * 0.2
}
// Health 0-100 from the shares of checked pages with an error (e), with an
// error or warning (w) and with any finding (a), notices included:
//   health = round(100 * (1 - min(1, 0.08 * curve(a) + 0.22 * curve(w) + 0.7 * curve(e))))
// The weights follow the previous product (healthScoreV2): low findings 8 %,
// medium 22 %, high and critical 70 %. Errors count as high and critical,
// warnings as medium and notices as low. Without `levels` every finding counts
// as at least medium (w = a), the earlier form. 100 only without any finding.
// Without `affected`, an older reader counts error pages only.
export function runHealth(
  stats:
    | {
        checked: number
        errors: number
        affected?: number | null | undefined
        levels?: { error: number; warning: number; notice: number } | null | undefined
      }
    | null
    | undefined,
) {
  if (!stats?.checked) return null
  const errors = Math.min(stats.errors, stats.checked)
  const affected = Math.min(Math.max(stats.affected ?? errors, errors), stats.checked)
  const warned = stats.levels
    ? Math.min(Math.max(errors + stats.levels.warning, errors), affected)
    : affected
  const share = (pages: number) => prevalence(pages / stats.checked)
  const burden = Math.min(1, 0.08 * share(affected) + 0.22 * share(warned) + 0.7 * share(errors))
  return Math.min(affected ? 99 : 100, Math.round(100 * (1 - burden)))
}
// The stored counts of a trend point. Rule counts are present from servers that
// compare runs over the rules both checked (ruleComparable).
export const TrendStats = RunStats.extend({ rules: RunStats.shape.rules.optional() })
export type TrendStats = z.infer<typeof TrendStats>

export type LevelCounts = { error: number; warning: number; notice: number }
// Findings per display level of stored rule counts: errors, warnings and notices
// (ruleLevel). Notices are stored as warnings. `keep` limits the rules, for example
// to those two runs checked alike. Unknown keys of a newer rule set are skipped.
export function levelCounts(
  rules: Record<string, number> | undefined,
  keep: (rule: Rule) => boolean = () => true,
): LevelCounts {
  const counts = { error: 0, warning: 0, notice: 0 }
  for (const [key, count] of Object.entries(rules ?? {})) {
    const rule = Rule.safeParse(key).data
    if (!rule || !keep(rule)) continue
    const level = ruleLevel(rule)
    counts[level === 'info' ? 'notice' : level] += count
  }
  return counts
}

export const RunPoint = AuditSummary.pick({
  auditId: true,
  checkedAt: true,
  pagesChecked: true,
  pageLimit: true,
  findingCount: true,
  warningCount: true,
  coverage: true,
  source: true,
  extent: true,
}).extend({
  number: z.int().positive().optional(),
  // Page details are still stored for this run.
  details: z.boolean(),
  // full, reduced (no single links) or none. Absent before audit_retention_tiers.sql.
  retention: RunRetention.optional(),
  // The rule set of the run. Absent from a server before audit_notice_phase.sql.
  ruleVersion: z.int().min(1).max(999).nullable().optional(),
  stats: TrendStats.nullable(),
})
export type RunPoint = z.infer<typeof RunPoint>
export const seriesLimit = 60
export const AuditSeries = z.strictObject({
  workspaceId: WorkspaceId,
  runs: z.array(RunPoint).max(seriesLimit),
})
export type AuditSeries = z.infer<typeof AuditSeries>

export const ChangeState = z.enum(['new', 'fixed', 'unchanged'])
export type ChangeState = z.infer<typeof ChangeState>
const ruleChange = z.strictObject({
  new: amount,
  fixed: amount,
  unchanged: amount,
  failed: amount.optional(),
  sampledOut: amount.optional(),
})
export const RunDetail = RunPoint.extend({ stats: RunStats.nullable() })
export type RunDetail = z.infer<typeof RunDetail>
// Counts over the pages both runs checked, so runs of different size compare
// fairly. errorPages have at least one error, affected at least one finding.
// health is the 0-100 score of runHealth over these pages only.
export const CommonCounts = z.strictObject({
  findings: amount,
  warnings: amount,
  errorPages: amount,
  affected: amount,
  health: share.nullable(),
  // Findings by the level a person sees (ruleLevel). warnings above has the notices in it.
  levels: z.strictObject({ error: amount, warning: amount, notice: amount }),
})
export type CommonCounts = z.infer<typeof CommonCounts>
export const CommonPages = z.strictObject({
  pages: amount,
  before: CommonCounts,
  after: CommonCounts,
})
export type CommonPages = z.infer<typeof CommonPages>
export const AuditCompare = z.strictObject({
  workspaceId: WorkspaceId,
  before: RunDetail,
  after: RunDetail,
  // Page level changes per rule. Null unless both runs keep details and
  // identify pages the same way.
  pages: z.record(RuleKey, ruleChange).nullable(),
  // Null when either run lost its details or the URL normalization differs.
  common: CommonPages.nullable().optional(),
})
export type AuditCompare = z.infer<typeof AuditCompare>
export const ruleChangeLimit = 20
export const AuditRuleChanges = z.strictObject({
  workspaceId: WorkspaceId,
  total: amount,
  rows: z.array(z.strictObject({ urlId: UrlId, path: CrawlPath, host: PageHost })).max(ruleChangeLimit),
})
export type AuditRuleChanges = z.infer<typeof AuditRuleChanges>
// Template links of one run with stored details: each problem target of a
// repeated link once, with every state, the most pages that carry it and the
// first page in report order that lists it. Most widespread first.
export const repeatedRunLimit = 50
export const RunRepeatedLink = RepeatedLink.extend({ urlId: UrlId })
export type RunRepeatedLink = z.infer<typeof RunRepeatedLink>

export const AuditStatsQuery = z.discriminatedUnion('part', [
  z.strictObject({ part: z.literal('series') }),
  z.strictObject({ part: z.literal('run'), auditId: AuditId }),
  z.strictObject({ part: z.literal('compare'), before: AuditId, after: AuditId }),
  z.strictObject({ part: z.literal('repeated'), auditId: AuditId }),
  z.strictObject({
    part: z.literal('changes'),
    before: AuditId,
    after: AuditId,
    rule: RuleKey,
    state: ChangeState,
    page: z
      .string()
      .regex(/^(?:[1-9][0-9]?|[1-4][0-9]{2}|500)$/)
      .optional(),
  }),
])
export type AuditStatsQuery = z.infer<typeof AuditStatsQuery>
export const AuditStats = z.discriminatedUnion('part', [
  AuditSeries.extend({ part: z.literal('series') }),
  z.strictObject({ part: z.literal('run'), workspaceId: WorkspaceId, run: RunDetail }),
  AuditCompare.extend({ part: z.literal('compare') }),
  AuditRuleChanges.extend({ part: z.literal('changes') }),
  z.strictObject({
    part: z.literal('repeated'),
    workspaceId: WorkspaceId,
    auditId: AuditId,
    links: z.array(RunRepeatedLink).max(repeatedRunLimit),
  }),
])
export type AuditStats = z.infer<typeof AuditStats>

const runState = z.strictObject({
  auditId: AuditId,
  checkedAt: z.int().positive(),
  pagesChecked: amount,
  errors: amount,
  warnings: amount,
  coverage: AuditSummary.shape.coverage,
  health: share.nullable(),
})
export const OrganizationAudits = z.strictObject({
  organizationId: OrganizationId,
  rows: z
    .array(
      z.strictObject({
        workspaceId: WorkspaceId,
        domain: AuditSummary.shape.domain,
        latest: runState.nullable(),
        previous: runState.nullable(),
      }),
    )
    .max(5000),
})
export type OrganizationAudits = z.infer<typeof OrganizationAudits>

// Readings of the stored counts shared by the app and the server.
// Oldest first, only runs with stored counts.
export function measuredRuns(runs: RunPoint[]) {
  return runs
    .flatMap((run) => (run.stats ? [{ ...run, stats: run.stats }] : []))
    .sort((a, b) => a.checkedAt - b.checkedAt)
}

export const httpErrors = (stats: TrendStats) => stats.http.clientError + stats.http.serverError

type Measurement = Pick<RunPoint, 'ruleVersion'> & {
  stats?:
    { assets?: AssetCoverage | undefined; rules?: Record<string, number> | undefined } | null | undefined
}

export function measuredRule(before: Measurement, after: Measurement, rule: string) {
  if (fileRule(rule) && (!before.stats?.assets?.checked || !after.stats?.assets?.checked)) return false
  return ruleComparable(before.ruleVersion, after.ruleVersion, rule)
}

// Missing evidence for even one affected page can turn a partial fix into "gone".
export function findingDelta(
  rule: Rule,
  before: number,
  after: number,
  pages: AuditCompare['pages'] | undefined,
) {
  const change = pages?.[rule]
  if (!change || change.fixed + change.unchanged !== before || change.new + change.unchanged !== after)
    return undefined
  return change.new - change.fixed
}

// Count findings without a counterpart separately from new and fixed findings.
export function unpairedFindings(data: {
  before: { findingCount: number }
  after: { findingCount: number }
  pages: AuditCompare['pages']
}) {
  let before = data.before.findingCount
  let after = data.after.findingCount
  for (const change of Object.values(data.pages ?? {})) {
    before -= change.fixed + change.unchanged
    after -= change.new + change.unchanged
  }
  return { before, after }
}

export function completeComparison(data: AuditCompare | undefined) {
  if (!data?.pages || !data.common || healthBreak(data.before, data.after) !== undefined) return false
  const gap = unpairedFindings(data)
  return (
    !gap.before &&
    !gap.after &&
    data.common.pages === data.before.pagesChecked &&
    data.common.pages === data.after.pagesChecked
  )
}

type Ruled = Pick<RunPoint, 'findingCount' | 'warningCount' | 'ruleVersion'> & {
  stats: Measurement['stats']
}
// Findings per level of the given runs over the rules each of them checked like
// `newest` (ruleComparable, data.rule_matches). A rule only a newer rule set checks
// is left out, so new rules never count as growth. `fresh` lists the rules with
// findings in `newest` that the comparison leaves out. Runs without rule counts
// keep their stored totals with notices among the warnings.
export function comparison(runs: Ruled[], newest: Ruled) {
  const ruled = runs.filter((run) => run.stats?.rules && run.ruleVersion != null)
  const known = newest.stats?.rules !== undefined && newest.ruleVersion != null
  const sameSeries = runs.every(
    (run) => Math.max(14, run.ruleVersion ?? 0) === Math.max(14, newest.ruleVersion ?? 0),
  )
  const keep = (rule: Rule) => {
    if (!sameSeries) return false
    return fileRule(rule)
      ? runs.every((run) => measuredRule(run, newest, rule))
      : !known || ruled.every((run) => measuredRule(run, newest, rule))
  }
  const levels = (run: Ruled): LevelCounts =>
    run.stats?.rules && run.ruleVersion != null
      ? levelCounts(run.stats.rules, keep)
      : { error: run.findingCount - run.warningCount, warning: run.warningCount, notice: 0 }
  const fresh = Object.keys(newest.stats?.rules ?? {}).flatMap((key) => {
    const rule = Rule.safeParse(key).data
    return rule && !keep(rule) ? [rule] : []
  })
  return { keep, levels, fresh }
}

export function healthBreak(previous: Measurement | undefined, run: Measurement) {
  if (!previous) return undefined
  if (previous.ruleVersion === run.ruleVersion)
    return !!previous.stats?.assets?.checked === !!run.stats?.assets?.checked
      ? undefined
      : fileRules.length
  if (previous.ruleVersion == null || run.ruleVersion == null) return null
  return Rule.options.filter((rule) => !ruleComparable(previous.ruleVersion, run.ruleVersion, rule))
    .length
}

export function healthHistory(runs: RunPoint[]) {
  return measuredRuns(runs).flatMap((run, i, all) => {
    const score = runHealth(run.stats)
    return score === null || run.number === undefined
      ? []
      : [
          {
            runNumber: run.number,
            checkedAt: run.checkedAt,
            score,
            affectedPages: run.stats.affected,
            fresh: healthBreak(all[i - 1], run),
          },
        ]
  })
}

export function comparedFindings(before: Ruled, after: Ruled) {
  const { keep, levels } = comparison([before, after], after)
  const totals = (run: Ruled) => {
    const { error, warning, notice } = levels(run)
    return { errors: error, warnings: warning + notice, asFindings: error + warning + notice }
  }
  return { keep, before: totals(before), after: totals(after) }
}

// Status of the internal link structure score from its three shares.
export function structureScore(structure: NonNullable<TrendStats['structure']>) {
  const score = Math.round((structure.hierarchy + structure.distribution + structure.density) / 3)
  const weakest = (['hierarchy', 'distribution', 'density'] as const).reduce((low, key) =>
    structure[key] < structure[low] ? key : low,
  )
  return { score, weakest, level: grade(score) }
}
export const grade = (value: number) =>
  value >= 80 ? ('good' as const) : value >= 50 ? ('fair' as const) : ('weak' as const)
export const healthLevel = (value: number) =>
  value >= 90 ? ('good' as const) : value >= 70 ? ('fair' as const) : ('weak' as const)

// Rules with findings, most severe and most frequent first. Equal counts of one
// severity share a rank. Keys of a newer rule set are skipped.
const levelOrder: readonly RuleLevel[] = ['error', 'warning', 'info']
export type RankedRule = { rule: Rule; severity: RuleLevel; count: number; rank: number }
export function rankRules(rules: Partial<Record<string, number>>): RankedRule[] {
  const rows = Rule.options
    .flatMap((rule) => {
      const count = rules[rule]
      return count ? [{ rule, severity: ruleLevel(rule), count }] : []
    })
    .sort((a, b) =>
      a.severity === b.severity
        ? b.count - a.count
        : levelOrder.indexOf(a.severity) - levelOrder.indexOf(b.severity),
    )
  return rows.map((row) => ({
    ...row,
    rank: rows.findIndex((other) => row.severity === other.severity && row.count === other.count) + 1,
  }))
}
// The run a finding's change refers to: the newest comparable one before it.
export function trendBaseline(prior: readonly AuditSummary[] | undefined) {
  const run = prior?.[0]
  return run && (run.coverage === 'complete' || run.source === 'export') ? run : undefined
}
export const FindingMove = z.enum(['new', 'up', 'down', 'same', 'gone'])
export type FindingMove = z.infer<typeof FindingMove>
export function findingMove(count: number, delta: number): FindingMove {
  if (!count) return 'gone'
  if (delta === count) return 'new'
  return delta > 0 ? 'up' : delta < 0 ? 'down' : 'same'
}
// Findings of the earlier run without one now, with their negative change.
export function goneRules(
  now: Partial<Record<string, number>>,
  before: Partial<Record<string, number>>,
) {
  return Rule.options.flatMap((rule) => {
    const count = before[rule]
    return count && !now[rule] ? [{ rule, delta: -count }] : []
  })
}
