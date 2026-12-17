import { Loading } from '@crawlfoundry/ui'
import { Rule } from '@crawlfoundry/contracts/evidence'
import type {
  AuditStats,
  AuditStatsQuery,
  RunPoint,
  RunStats,
  TrendStats,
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
export function ruleRows(stats: Pick<RunStats, 'rules'>) {
  return Object.entries(stats.rules)
    .flatMap(([key, count]) => {
      const rule = Rule.safeParse(key)
      return rule.success ? [auditRule(rule.data, count)] : []
    })
    .sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'error' ? -1 : 1))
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
