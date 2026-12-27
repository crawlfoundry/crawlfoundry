import { Loading } from '@crawlfoundry/ui'
import {
  httpErrors,
  rankRules,
  type AuditStats,
  type AuditStatsQuery,
  type RunStats,
  type TrendStats,
} from '@crawlfoundry/contracts/audit-stats'
import { healthBreak, type RunPoint } from '@crawlfoundry/contracts/audit-stats'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { auditRule, type IssueRow } from './audit-rule.ts'
import type { Label } from './messages.ts'
export {
  comparison,
  grade,
  httpErrors,
  measuredRuns,
  structureScore,
} from '@crawlfoundry/contracts/audit-stats'

export type Stat<K extends AuditStats['part']> = Extract<AuditStats, { part: K }>

export function useAuditStats<Q extends AuditStatsQuery>(query: Q, enabled = true) {
  const { client, site, t } = usePage()
  const result = useSiteQuery(
    ['audit-stats', query.part === 'run' ? query.auditId : undefined, query],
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
      status: <LoadProblem query={result} />,
    }
  if (!result.data) return { loading: true as const, status: <Loading label={t('loading')} /> }
  return { data: result.data }
}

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
export const ruleRows = (stats: Pick<RunStats, 'rules'>) =>
  rankRules(stats.rules).map(({ rule, count }) => auditRule(rule, count))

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

export const gradeTone = { good: 'teal', fair: 'amber', weak: 'red' } as const

export function healthNote(
  t: ReturnType<typeof usePage>['t'],
  previous: RunPoint | undefined,
  run: RunPoint,
) {
  const count = healthBreak(previous, run)
  return count === undefined ? undefined : count ? t('asFreshRules', { count }) : t('asFresh')
}
