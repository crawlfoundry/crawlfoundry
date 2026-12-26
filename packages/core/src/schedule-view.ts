import {
  type AutomationSchedule,
  type AutomationToolKind,
  ScheduleFrequency,
  type UnifiedScheduleRow,
} from '@crawlfoundry/contracts/automation'
import type {
  ConfirmReason,
  Schedule,
  SchedulePage,
  ScheduleQuery,
  ScheduleTool,
} from '@crawlfoundry/contracts/schedules'
import type { schedules } from '@crawlfoundry/database'
import type { z } from 'zod'
import { isPaid } from './schedule-draft.ts'
import { occurrencesInRange, upcomingRuns } from './automation-schedule.ts'

type Series = schedules.SeriesSchedule
export type Row = { row: UnifiedScheduleRow; series: Series | undefined }

// market and competitors: schedules of an earlier version that never ran.
export const toolOf: Record<AutomationToolKind, ScheduleTool> = {
  audit: 'audit',
  tracking: 'tracking',
  metrics: 'metrics',
  links: 'backlinks',
  visibility: 'visibility',
  reports: 'reports',
  index: 'index',
  watch: 'watch',
  local: 'local',
  market: 'domain',
  competitors: 'domain',
}

const confirmations: Partial<Record<string, ConfirmReason>> = {
  run_cap_exceeded: 'run_limit',
  total_cap_exceeded: 'total_limit',
  price_changed: 'price',
  account_changed: 'account',
  creator_permission: 'permission',
  agent_access: 'permission',
  rates: 'price',
  budget: 'total_limit',
  permission: 'permission',
}

// The dates left of a local grid or of domain data, in the same steps as jobs.campaign_after.
function seriesDates({ cadence, maximumRuns, runs, firstAt }: Series, next: number, end: number) {
  const dates: number[] = []
  const first = new Date(firstAt ?? next)
  for (let at = next; at < end && dates.length < maximumRuns - runs;) {
    dates.push(at)
    if (cadence === 'monthly') {
      const day = new Date(at)
      const month = Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1)
      const length = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 2, 0)).getUTCDate()
      at =
        month + (Math.min(first.getUTCDate(), length) - 1) * 86_400_000 + (first.getTime() % 86_400_000)
    } else at += (cadence === 'daily' ? 1 : 7) * 86_400_000
  }
  return dates
}

// The dates of an active schedule from now on, before end.
export function dates({ row, series }: Row, now: number, end: number) {
  if (row.state !== 'active') return []
  const { nextRunAt, automationSchedule: plan } = row
  if (plan) return occurrencesInRange(plan.rhythm, now, end)
  if (series && nextRunAt !== null) return seriesDates(series, nextRunAt, end)
  return nextRunAt !== null && nextRunAt < end ? [nextRunAt] : []
}

function confirmation({ row, series }: Row): ConfirmReason | null {
  if (series) return (series.state === 'blocked' && confirmations[series.reason ?? '']) || null
  return row.automationSchedule && planConfirmation(row.automationSchedule)
}
export function planConfirmation(plan: AutomationSchedule): ConfirmReason | null {
  if (plan.state === 'ended' || !isPaid(plan.toolKind)) return null
  if (plan.estimatedRunCents > (plan.capPerRunCents ?? 0)) return 'run_limit'
  // Only what happened since the last agreement.
  if ((plan.lastRunAt ?? 0) <= (plan.agreedAt ?? plan.updatedAt)) return null
  return confirmations[plan.lastResult?.reason ?? ''] ?? null
}

// What a plan says about itself. A local grid and domain data keep a number of runs instead of a month.
const ofPlan = (row: UnifiedScheduleRow, plan: AutomationSchedule, now: number) => ({
  state: row.state,
  reason: plan.lastResult?.reason ?? null,
  scope: plan.scope,
  rhythm: plan.rhythm,
  limits: {
    perRunCents: plan.capPerRunCents,
    perMonthCents: plan.capPerMonthCents,
    totalCents: plan.capTotalCents ?? null,
    maximumRuns: null,
  },
  spent: {
    monthCents: row.monthSpentCents,
    totalLeftCents: plan.totalLeftCents ?? null,
    runs: row.runCount,
  },
  next: row.state === 'active' ? upcomingRuns(plan.rhythm, now, 4) : [],
  last: plan.lastResult && {
    at: plan.lastResult.finishedAt ?? row.lastRunAt,
    status: plan.lastResult.status,
    reason: plan.lastResult.reason ?? null,
    costCents: plan.lastResult.costCents ?? null,
  },
  alerts: plan.rules,
  version: plan.version ?? null,
  createdBy: plan.createdBy,
})
const ofArea = (item: Row, now: number) => {
  const { row, series } = item
  const left = series && series.maximumRuns - series.runs
  return {
    state: series?.state ?? row.state,
    reason: series?.reason ?? null,
    scope: null,
    rhythm: null,
    limits: {
      perRunCents: series?.perRunCents ?? null,
      perMonthCents: null,
      totalCents: series?.totalCents ?? null,
      maximumRuns: series?.maximumRuns ?? null,
    },
    spent: {
      monthCents: row.monthSpentCents,
      totalLeftCents: left === undefined ? null : left * (series?.perRunCents ?? 0),
      runs: series?.runs ?? row.runCount,
    },
    next: dates(item, now, Infinity).slice(0, 4),
    last: null,
    alerts: [],
    version: series?.version ?? null,
    createdBy: null,
  }
}
export function present(item: Row, now: number): z.input<typeof Schedule> {
  const { row } = item
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    domain: row.domain,
    tool: toolOf[row.toolKind],
    name: row.name,
    needsConfirmation: confirmation(item),
    frequency: ScheduleFrequency.parse(row.rhythmSummary),
    estimatedRunCents: row.estimatedRunCents,
    ...(row.automationSchedule ? ofPlan(row, row.automationSchedule, now) : ofArea(item, now)),
  }
}

// A stable order, so a schedule that runs meanwhile neither repeats nor disappears between two pages.
export function schedulePage(
  items: z.input<typeof Schedule>[],
  { tools, states, sites, limit, cursor }: z.output<typeof ScheduleQuery>,
): z.input<typeof SchedulePage> {
  const key = (item: z.input<typeof Schedule>) => `${item.workspaceId}.${item.id}`
  const rest = items
    .filter(
      (item) =>
        (!tools || tools.includes(item.tool)) &&
        (!states || states.includes(item.state)) &&
        (!sites || sites.some((site) => site === item.workspaceId)) &&
        (!cursor || key(item) > cursor),
    )
    .sort((a, b) => (key(a) < key(b) ? -1 : 1))
  const page = rest.slice(0, limit)
  return { items: page, nextCursor: rest.length > limit ? key(page.at(-1)!) : null }
}
