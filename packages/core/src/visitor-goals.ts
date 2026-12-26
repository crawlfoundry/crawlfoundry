import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  countsAsGoal,
  GoalAnswer,
  GoalChanges,
  GoalEvents,
  GoalQuery,
  GoalSpan,
  readableEvent,
  type GoalEvent,
  type GoalState,
} from '@crawlfoundry/contracts/visitor-goals'
import {
  settings,
  visitorGoalStore,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { goalReport } from './goal-report.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// Goals of a website: what counts as one, and how visits lead to them.
const feature = 'monitoring' as const
type Stored = visitorGoalStore.StoredGoals

function stateOf(stored: Stored | null): GoalState {
  if (!stored) return 'not_connected'
  if (stored.source.provider !== 'ga4') return 'unsupported'
  if (!stored.period || !stored.readAt || !stored.definition) return 'not_measured'
  return stored.reading ? 'ready' : 'not_delivered'
}

export function visitorGoalReport(db: Database, actor: Principal, site: WorkspaceId, input: GoalQuery) {
  const { span, ...query } = GoalQuery.parse(input)
  return moduleQuery(feature, db, actor, site, GoalAnswer, async (tx, s) => {
    const stored = await visitorGoalStore.report(tx, s, span)
    const state = stateOf(stored)
    return {
      ...{ workspaceId: s.site, span, state },
      source: stored && {
        provider: stored.source.provider,
        key: stored.key,
        canManage: stored.canManage,
      },
      outdated: !!stored && stored.definition !== null && stored.definition !== stored.choice.definition,
      issue: stored?.issue ?? null,
      readAt: stored?.readAt ?? null,
      report:
        state === 'ready' && stored?.reading && stored.period
          ? goalReport(stored.reading, stored.period, stored.labels, query)
          : null,
    }
  })
}

// Every event of the period, and what was decided about events that did not happen in it.
async function events(tx: Tx, s: Scope, span: GoalSpan) {
  const stored = await visitorGoalStore.report(tx, s, span)
  if (!stored) return { workspaceId: s.site, canManage: false, period: null, events: [] }
  const { reading, labels, choice, period } = stored
  const canManage = await settings.manages(tx, s)
  const listed = new Map((reading?.events ?? []).map((event) => [event.name, event]))
  const names = new Set([...listed.keys(), ...Object.keys(choice.counts), ...Object.keys(labels)])
  const rows = [...names].map((event): GoalEvent => {
    const found = listed.get(event)
    const ownLabel = Object.hasOwn(labels, event) ? (labels[event] ?? null) : null
    return {
      event,
      ownLabel,
      label: ownLabel ?? readableEvent(event),
      counts: countsAsGoal({ name: event, marked: !!found?.marked }, choice.counts),
      ownCounts: Object.hasOwn(choice.counts, event) ? (choice.counts[event] ?? null) : null,
      marked: found && reading?.listed ? found.marked : null,
      once: !!found?.once,
      count: found?.count ?? null,
      before: found?.before ?? null,
    }
  })
  return { workspaceId: s.site, canManage, period, events: rows }
}
export function goalEvents(db: Database, actor: Principal, site: WorkspaceId, input: GoalSpan) {
  const span = GoalSpan.parse(input)
  return moduleQuery(feature, db, actor, site, GoalEvents, (tx, s) => events(tx, s, span))
}

// Changes what counts and how it is called. Nothing is written to the source.
export function saveGoals(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: GoalChanges,
  span: GoalSpan = 30,
) {
  const { goals } = GoalChanges.parse(input)
  return moduleCommand(feature, db, actor, site, async (tx, s) => {
    if (!(await settings.manages(tx, s))) throw new Fault('forbidden')
    const stored = await visitorGoalStore.report(tx, s, span)
    // The choice belongs to the website. Another source than Google Analytics counts nothing yet.
    if (!stored) throw new Fault('not_configured')
    if (!(await visitorGoalStore.save(tx, s, goals))) throw new Fault('limit_reached')
    return GoalEvents.parse(await events(tx, s, span))
  })
}
