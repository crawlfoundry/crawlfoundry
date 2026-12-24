import type { Operation } from '@crawlfoundry/contracts/audit'
import { pacificDay, type Window } from '@crawlfoundry/contracts/analytics'
import type { ActionPackage, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { Agent, AgentWork, Requester } from '@crawlfoundry/contracts/agents'
import type { RepositoryPublications } from '@crawlfoundry/contracts/repository'

export const lanes = ['review', 'planned', 'working', 'live', 'done'] as const
export type Lane = (typeof lanes)[number]
type Item = { task: ActionPackage; run?: Operation } | { run: Operation; task?: never }

export function deadline(task: ActionPackage) {
  return Math.min(task.before.expiresAt, task.after?.expiresAt ?? Infinity)
}

export function visibleWork(tasks: ActionPackage[], expiredThrough: number) {
  return tasks.map((task): ActionPackage =>
    task.before.state === 'expired' ||
    task.after?.state === 'expired' ||
    deadline(task) <= expiredThrough
      ? { ...task, state: 'expired' }
      : task,
  )
}

export function finding(task: ActionPackage) {
  if (task.kind === 'search' || task.state === 'expired' || task.before.state !== 'retained') return null
  return task.state === 'still_present' && task.after?.state === 'retained'
    ? (task.after.snapshot ?? task.before.snapshot)
    : task.before.snapshot
}

// Expired evidence never hides a change on its way to the live website.
function ended(task: ActionPackage | DataWorkPackage) {
  return task.state === 'declined' || (task.state === 'expired' && task.agentWork?.lane !== 'live')
}

function lane({ task, run }: Item): Lane {
  if (task && ended(task)) return 'done'
  // Agent work names its own column. A deferred task stays out of the plan.
  if (task?.agentWork) return task.agentWork.lane
  if (task?.kind === 'search' && task.state === 'improved') return 'done'
  if (task?.state === 'open' && task.assignment?.approvedAt) return 'working'
  if (run?.status === 'running') return 'working'
  if (run?.status === 'queued') return 'planned'
  if (run && run.status !== 'completed') return 'review'
  if (!task || task.state === 'fixed') return 'done'
  return task.state === 'waiting' ? 'planned' : 'review'
}

// An agent can start as long as nobody decided the task, nothing runs and no
// finished result waits. The server checks the same again.
export function startable(task: ActionPackage | DataWorkPackage) {
  const work = task.agentWork
  return (
    task.state === 'open' &&
    !work?.proposed &&
    (!work || work.lane === 'review' || work.lane === 'planned')
  )
}

// The task an agent would take next, oldest first. A task without an agent goes
// to the strategist of the website, else to the one of the organization.
export function nextTask<T extends ActionPackage | DataWorkPackage>(
  tasks: readonly T[],
  team: readonly Pick<Agent, 'agentId' | 'type' | 'state' | 'workspaceId'>[],
  site: string,
  agentId: string,
) {
  const leads = team.filter((agent) => agent.type === 'strategist' && agent.state !== 'removed')
  const lead =
    leads.find((agent) => agent.workspaceId === site) ??
    leads.find((agent) => agent.workspaceId === null)
  return tasks
    .filter(
      (task) => startable(task) && (task.agentWork?.assignment?.agent ?? lead?.agentId) === agentId,
    )
    .sort((a, b) => a.createdAt - b.createdAt)[0]
}

export function dataLane(task: DataWorkPackage): Lane {
  if (ended(task)) return 'done'
  if (task.agentWork) return task.agentWork.lane
  if (task.state === 'improved') return 'done'
  return task.state === 'waiting' ? 'planned' : 'review'
}

// Dashboard operations arrive newest first. Show each task once, even after several rechecks.
export function workPlan(tasks: ActionPackage[], operations: Operation[], now = Date.now()) {
  const groups: Record<Lane, Item[]> = { review: [], planned: [], working: [], live: [], done: [] }
  const packages = new Set(tasks.map((task) => task.packageId))
  for (const task of tasks) {
    const work = task.agentWork
    if (work?.lane !== 'live' && (work?.deferredUntil ?? 0) > now) continue
    const run = operations.find(
      (job) => job.packageId === task.packageId && job.workspaceId === task.workspaceId,
    )
    const item = run && run.status !== 'completed' ? { task, run } : { task }
    groups[lane(item)].push(item)
  }
  for (const run of operations) {
    if (!run.packageId || !packages.has(run.packageId)) groups[lane({ run })].push({ run })
  }
  return groups
}

// What waits for this person comes first, then what waits for somebody else.
export function liveRank(change: RepositoryPublications['publications'][number] | undefined) {
  return change?.canApprove ? 0 : change?.waitsForPerson ? 1 : 2
}

// Who asked for the work. Agent work carries it, older packages name their source.
export function requesterOf(task: ActionPackage | DataWorkPackage): Requester {
  if (task.agentWork) return task.agentWork.requester
  if (task.kind === 'search') return { kind: 'source', source: 'search_console' }
  if (task.kind === 'data')
    return {
      kind: 'source',
      source:
        task.source === 'ranking'
          ? 'rankings'
          : task.source === 'gap'
            ? 'competitors'
            : task.source === 'market'
              ? 'market'
              : 'backlinks',
    }
  return { kind: 'source', source: 'site_audit' }
}

// Chart events use the same Pacific calendar as the saved Search Console days.
export function workMilestones(tasks: ActionPackage[], period: Window) {
  const days = new Map<string, { applied: number; rechecked: number }>()
  const start = Date.parse(period.from)
  const end = Date.parse(period.to) + 2 * 86400000
  function add(time: number, key: 'applied' | 'rechecked') {
    if (!Number.isSafeInteger(time) || time < start || time >= end) return
    const day = pacificDay(time)
    if (day < period.from || day > period.to) return
    const counts = days.get(day) ?? { applied: 0, rechecked: 0 }
    counts[key]++
    days.set(day, counts)
  }
  for (const task of tasks) {
    if (task.state === 'expired' || task.before.state !== 'retained' || task.after?.state === 'expired')
      continue
    if (task.decision === 'applied' && task.decidedAt !== null) add(task.decidedAt, 'applied')
    if (task.after?.state === 'retained') add(task.after.checkedAt, 'rechecked')
  }
  return days
}

// Live work per calendar month (UTC) of the last six months: what was marked as
// done and what a later crawl confirmed.
export function monthlyWork(tasks: ActionPackage[], now: number) {
  const current = new Date(now)
  const months = Array.from({ length: 6 }, (_, i) => {
    const date = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - 5 + i, 1))
    return date.toISOString().slice(0, 7)
  })
  const month = (time: number | null) =>
    time === null ? undefined : new Date(time).toISOString().slice(0, 7)
  return months.map((key) => ({
    month: key,
    published: tasks.filter((task) => task.decision === 'applied' && month(task.decidedAt) === key)
      .length,
    fixed: tasks.filter(
      (task) =>
        task.state === 'fixed' &&
        task.after?.state === 'retained' &&
        month(task.after.checkedAt) === key,
    ).length,
    open: tasks.filter(
      (task) =>
        task.state === 'still_present' &&
        task.after?.state === 'retained' &&
        month(task.after.checkedAt) === key,
    ).length,
  }))
}

// Joins the agent work of the board into the packages by package ID.
export function withAgentWork<T extends ActionPackage | DataWorkPackage>(
  tasks: T[],
  board: Map<string, AgentWork> | undefined,
): T[] {
  if (!board?.size) return tasks
  return tasks.map((task) => {
    const work = board.get(task.packageId)
    return work && !task.agentWork ? { ...task, agentWork: work } : task
  })
}
