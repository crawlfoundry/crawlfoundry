import type { z } from 'zod'
import {
  AlertMetric,
  type AddAlert,
  type AlertEdit,
  type ScheduleAlert,
  type ScheduleDetail,
  type ScheduleKind,
  type ScheduleRow,
  type ScheduleScope,
} from '@crawlfoundry/contracts/agent/automation'
import { instant } from '@crawlfoundry/contracts/agent/common'
import type {
  AutomationToolKind,
  NotificationRule,
  ScheduleScope as StoredScope,
} from '@crawlfoundry/contracts/automation'
import { MetricsScopeConfig } from '@crawlfoundry/contracts/automation'
import {
  FreeTool,
  type AlertInput,
  type Schedule,
  type ScheduleTool,
} from '@crawlfoundry/contracts/schedules'
import { Fault, toolOf } from '../index.ts'
import { wrong } from './execute.ts'

// Schedules between the shape programs see and the one that is stored.
const kinds = {
  audit: 'audit',
  tracking: 'rankings',
  metrics: 'keywords',
  backlinks: 'backlinks',
  visibility: 'ai_visibility',
  reports: 'reports',
  index: 'search_console',
  watch: 'watch',
  local: 'local',
  domain: 'domains',
} as const satisfies Record<ScheduleTool, ScheduleKind>
const tools = {
  audit: 'audit',
  rankings: 'tracking',
  keywords: 'metrics',
  backlinks: 'backlinks',
  ai_visibility: 'visibility',
  reports: 'reports',
  search_console: 'index',
  watch: 'watch',
  local: 'local',
  domains: 'domain',
} as const satisfies Record<ScheduleKind, ScheduleTool>
export const kindOf = (tool: ScheduleTool) => kinds[tool]
export const kindOfStored = (tool: AutomationToolKind) => kinds[toolOf[tool]]
export const storedTool = <K extends ScheduleKind>(kind: K) => tools[kind]
export const isFree = (tool: ScheduleTool) => FreeTool.safeParse(tool).success

type ScopeField = keyof ScheduleScope
const fields: Record<ScheduleKind, ScopeField[]> = {
  rankings: ['keywords', 'tag', 'keywordIds', 'depth', 'device', 'market'],
  keywords: ['olderThanDays', 'market'],
  ai_visibility: ['questionIds', 'providers'],
  audit: ['mode', 'maxPages', 'assets', 'include', 'exclude', 'urls', 'sitemap', 'render'],
  reports: ['reportId'],
  backlinks: ['lostLinks'],
  search_console: [],
  watch: [],
  local: [],
  domains: [],
}
function rankingScope(wanted: ScheduleScope, before: StoredScope | null): StoredScope {
  const old = before?.kind === 'tracking' ? before : undefined
  const { tag = old?.tag, keywordIds = old?.keywordIds, depth = old?.depth ?? 10 } = wanted
  const { device = old?.device, market = old?.market } = wanted
  const named = wanted.tag ? 'tag' : wanted.keywordIds ? 'selected' : undefined
  const filter = wanted.keywords ?? named ?? old?.filter ?? 'all'
  if (filter === 'tag' && !tag) throw wrong('scope.tag', 'required')
  if (filter === 'selected' && !keywordIds) throw wrong('scope.keywordIds', 'required')
  // A schedule confirmed without the protection keeps its price without it.
  const protect = old ? old.protect : true
  return {
    kind: 'tracking',
    depth,
    filter,
    ...(filter === 'tag' && { tag }),
    ...(filter === 'selected' && { keywordIds }),
    ...(old?.fresh !== undefined && { fresh: old.fresh }),
    ...(protect && { protect }),
    ...(device && { device }),
    ...(market && { market }),
  }
}
function figureScope(wanted: ScheduleScope, before: StoredScope | null): StoredScope {
  const old = before?.kind === 'metrics' ? before : undefined
  const { olderThanDays = old?.olderThanDays ?? 27, market = old?.market } = wanted
  const country = MetricsScopeConfig.shape.market.safeParse(market?.toUpperCase())
  if (!country.success) throw wrong('scope.market', 'invalid_value')
  return { kind: 'metrics', olderThanDays, ...(country.data && { market: country.data }) }
}
function questionScope(wanted: ScheduleScope, before: StoredScope | null): StoredScope {
  const old = before?.kind === 'visibility' ? before : undefined
  const { providers = old?.providers, questionIds: promptIds = old?.promptIds } = wanted
  if (!providers) throw wrong('scope.providers', 'required')
  return promptIds
    ? { kind: 'visibility', prompts: 'selected', promptIds, providers }
    : { kind: 'visibility', prompts: 'tracked', providers }
}
function crawlScope(wanted: ScheduleScope, before: StoredScope | null): StoredScope {
  const old = before?.kind === 'audit' ? before : { mode: 'standard' as const, maxPages: 5000 }
  const { mode = old.mode, maxPages = old.maxPages } = wanted
  const next: Extract<StoredScope, { kind: 'audit' }> = { ...old, kind: 'audit', mode, maxPages }
  for (const key of ['assets', 'sitemap', 'render'] as const) {
    if (wanted[key] !== undefined) next[key] = wanted[key]
  }
  for (const key of ['include', 'exclude', 'urls'] as const) {
    const paths = wanted[key]
    if (!paths) continue
    if (!paths.length && next[key]) delete next[key]
    else next[key] = paths
  }
  return next
}
// Only the named fields differ from what is stored, or from the usual scope of a new schedule.
export function storedScope(
  kind: ScheduleKind,
  scope: ScheduleScope | undefined,
  before: StoredScope | null = null,
): StoredScope | undefined {
  const [strange] = Object.keys(scope ?? {}).filter((name) => !fields[kind].some((f) => f === name))
  if (strange) throw wrong(`scope.${strange}`, 'not_supported')
  if (!scope || !Object.keys(scope).length) return undefined
  if (kind === 'backlinks')
    return { ...(before?.kind === 'links' && before), kind: 'links', lostLinks: scope.lostLinks }
  if (kind === 'rankings') return rankingScope(scope, before)
  if (kind === 'keywords') return figureScope(scope, before)
  if (kind === 'ai_visibility') return questionScope(scope, before)
  if (kind === 'audit') return crawlScope(scope, before)
  return { kind: 'reports', reportId: scope.reportId }
}
export function shownScope(scope: StoredScope | null): ScheduleScope | null {
  if (!scope) return null
  switch (scope.kind) {
    case 'tracking': {
      const { filter: keywords, tag, keywordIds, depth, device, market } = scope
      return {
        keywords,
        depth,
        ...(keywords === 'tag' && { tag }),
        ...(keywords === 'selected' && { keywordIds }),
        ...(device && { device }),
        ...(market && { market }),
      }
    }
    case 'metrics': {
      const { olderThanDays, market } = scope
      return { olderThanDays, ...(market && { market }) }
    }
    case 'visibility':
      return { providers: scope.providers, ...(scope.promptIds && { questionIds: scope.promptIds }) }
    case 'audit': {
      const { mode, maxPages, include, exclude, urls, assets, sitemap, render } = scope
      return {
        mode,
        maxPages,
        ...(include && { include }),
        ...(exclude && { exclude }),
        ...(urls && { urls }),
        ...(assets !== undefined && { assets }),
        ...(sitemap !== undefined && { sitemap }),
        ...(render !== undefined && { render }),
      }
    }
    case 'reports':
      return scope.reportId ? { reportId: scope.reportId } : {}
    case 'links':
      return scope.lostLinks ? { lostLinks: true } : {}
    case 'market':
    case 'competitors':
    case 'index':
    case 'watch':
      return {}
  }
}

const isMetric = (on: string): on is z.infer<typeof AlertMetric> => AlertMetric.safeParse(on).success
// Without a name an alert goes to whoever set up the schedule.
const shownAlert = (rule: NotificationRule, owner: string | null = null): ScheduleAlert => {
  const { id, event, threshold, enabled, channels, recipients, bundling } = rule
  const metric = threshold?.metric
  const on = event === 'threshold_reached' && metric && isMetric(metric) ? metric : event
  return {
    id,
    on: on === 'threshold_reached' ? 'finished' : on,
    value: event === 'threshold_reached' ? (threshold?.value ?? null) : null,
    enabled,
    channels,
    recipients: recipients.length || !owner ? recipients : [owner],
    bundling,
  }
}
export { shownAlert }
// Only the named fields of an existing alert change. A new one needs an event.
export function editedAlert(
  { alertId, on: wanted, ...rest }: AlertEdit,
  rules: NotificationRule[],
  path = '',
): Omit<AddAlert, 'scheduleId'> {
  if (!alertId) {
    if (!wanted) throw wrong(`${path}on`, 'required')
    return { ...rest, on: wanted }
  }
  const rule = rules.find(({ id }) => id === alertId)
  if (!rule) throw new Fault('not_found')
  const { on: before, value, enabled, channels, recipients, bundling } = shownAlert(rule)
  const on = wanted ?? before
  const kept = on === before && value !== null ? { value } : {}
  return { enabled, channels, recipients, bundling, ...kept, ...rest, on }
}
export function storedAlert(alert: Omit<AddAlert, 'scheduleId'>, path = ''): z.input<typeof AlertInput> {
  const { on, value, channels, recipients, bundling, enabled } = alert
  const rest = {
    ...(channels && { channels }),
    ...(recipients && { recipients }),
    ...(bundling && { bundling }),
    ...(enabled !== undefined && { enabled }),
  }
  if (!isMetric(on)) {
    if (value !== undefined) throw wrong(`${path}value`, 'not_supported')
    return { event: on, ...rest }
  }
  if (value === undefined) throw wrong(`${path}value`, 'required')
  return { event: 'threshold_reached', threshold: { metric: on, value }, ...rest }
}
// Failures and a limit that runs low are always reported, unless the caller words them.
export function storedAlerts(alerts: Omit<AddAlert, 'scheduleId'>[] | undefined, free: boolean) {
  if (!alerts) return undefined
  const usual = free ? (['failed'] as const) : (['failed', 'budget_low'] as const)
  return [
    ...usual.filter((on) => !alerts.some((alert) => alert.on === on)).map((on) => ({ event: on })),
    ...alerts.map((alert, n) => storedAlert(alert, `alerts.${n}.`)),
  ]
}

export function scheduleRow(item: Schedule, payer: boolean): ScheduleRow {
  const { last, expectedRunCents = item.estimatedRunCents } = item
  return {
    id: item.id,
    kind: kindOf(item.tool),
    name: item.name,
    state: item.state,
    reason: item.reason,
    needsConfirmation: item.needsConfirmation,
    frequency: item.frequency,
    nextAt: item.next[0] === undefined ? null : instant(item.next[0]),
    expectedRunCents: payer ? expectedRunCents : null,
    ...(item.missing && { missing: item.missing }),
    spentMonthCents: payer ? item.spent.monthCents : null,
    limits: payer
      ? item.limits
      : { ...item.limits, perRunCents: null, perMonthCents: null, totalCents: null },
    last: last && {
      at: last.at === null ? null : instant(last.at),
      state: last.status,
      reason: last.reason,
      costCents: payer ? last.costCents : null,
    },
  }
}
export const scheduleDetail = (item: Schedule, payer: boolean): ScheduleDetail => ({
  ...scheduleRow(item, payer),
  scope: shownScope(item.scope),
  rhythm: item.rhythm,
  next: item.next.map(instant),
  runs: item.spent.runs,
  leftTotalCents: payer ? item.spent.totalLeftCents : null,
  alerts: item.alerts.map((rule) => shownAlert(rule, item.createdBy)),
  version: item.version,
})
