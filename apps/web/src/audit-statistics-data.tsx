import { Loading } from '@crawlfoundry/ui'
import { Rule } from '@crawlfoundry/contracts/evidence'
import {
  levelCounts,
  ruleComparable,
  type AuditStats,
  type AuditStatsQuery,
  type LevelCounts,
  type RunPoint,
  type RunStats,
  type TrendStats,
} from '@crawlfoundry/contracts/audit-stats'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { auditRule, type IssueRow } from './audit-issues.tsx'
import type { Label } from './messages.ts'

export type Stat<K extends AuditStats['part']> = Extract<AuditStats, { part: K }>

export function useAuditStats<Q extends AuditStatsQuery>(query: Q, enabled = true) {
  const { client, site, t } = usePage()
  const result = useSiteQuery(
    ['audit-stats', query],
    async (signal) => {
      const value = await client.auditStats(query, signal)
      if (value.workspaceId !== site.workspaceId || value.part !== query.part)
        throw new RequestError('not_found')
      return value as Stat<Q['part']>
    },
    enabled,
  )
  if (result.isError)
    return {
      status: (
        <LoadProblem
          error={result.error}
          retry={() => {
            result.refetch().catch(() => undefined)
          }}
        />
      ),
    }
  if (!result.data) return { loading: true as const, status: <Loading label={t('loading')} /> }
  return { data: result.data }
}

// Oldest first, only runs with stored counts.
export function measuredRuns(runs: RunPoint[]) {
  return runs
    .flatMap((run) => (run.stats ? [{ ...run, stats: run.stats }] : []))
    .sort((a, b) => a.checkedAt - b.checkedAt)
}

export const httpErrors = (stats: TrendStats) => stats.http.clientError + stats.http.serverError

export function healthParts(stats: TrendStats) {
  const { checked } = stats
  return [
    { key: 'asPartReachable', value: checked - httpErrors(stats) },
    { key: 'asPartIndexable', value: stats.indexable },
    { key: 'asPartNoErrors', value: checked - stats.errors },
    { key: 'asPartClean', value: checked - stats.affected },
  ] satisfies { key: Label; value: number }[]
}

// Known rules of the stored counts as issue rows, most severe and largest first.
const severityOrder = ['error', 'warning', 'info']
export function ruleRows(stats: Pick<RunStats, 'rules'>) {
  return Object.entries(stats.rules)
    .flatMap(([key, count]) => {
      const rule = Rule.safeParse(key)
      return rule.success ? [auditRule(rule.data, count)] : []
    })
    .sort((a, b) =>
      a.severity === b.severity
        ? b.count - a.count
        : severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity),
    )
}

type Ruled = Pick<RunPoint, 'findingCount' | 'warningCount' | 'ruleVersion'> & {
  stats: { rules?: Record<string, number> | undefined } | null
}
// Findings per level of the given runs over the rules each of them checked like
// `newest` (ruleComparable, data.rule_matches). A rule only a newer rule set checks
// is left out, so new rules never count as growth. `fresh` lists the rules with
// findings in `newest` that the comparison leaves out. Runs without rule counts
// keep their stored totals with notices among the warnings.
export function comparison(runs: Ruled[], newest: Ruled) {
  const ruled = runs.filter((run) => run.stats?.rules && run.ruleVersion != null)
  const known = newest.stats?.rules !== undefined && newest.ruleVersion != null
  const keep = (rule: Rule) =>
    !known || ruled.every((run) => ruleComparable(run.ruleVersion, newest.ruleVersion, rule))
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

export type Category = { kind: IssueRow['kind']; rules: IssueRow[]; findings: number; top: number }
export function categories(rows: IssueRow[]) {
  const groups = new Map<IssueRow['kind'], Category>()
  for (const row of rows) {
    const group = groups.get(row.kind) ?? { kind: row.kind, rules: [], findings: 0, top: 0 }
    group.rules.push(row)
    group.findings += row.count
    group.top = Math.max(group.top, row.count)
    groups.set(row.kind, group)
  }
  return [...groups.values()].sort((a, b) => b.top - a.top)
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
export const gradeTone = { good: 'teal', fair: 'amber', weak: 'red' } as const
