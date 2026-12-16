import { pacificDay, type Window } from '@crawlfoundry/contracts/analytics'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'

export const lanes = ['review', 'planned', 'working', 'done'] as const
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

function lane({ task, run }: Item): Lane {
  if (task?.state === 'expired' || task?.state === 'declined') return 'done'
  if (task?.kind === 'search' && task.state === 'improved') return 'done'
  if (task?.state === 'open' && task.assignment?.approvedAt) return 'working'
  if (run?.status === 'running') return 'working'
  if (run?.status === 'queued') return 'planned'
  if (run && run.status !== 'completed') return 'review'
  if (!task || task.state === 'fixed') return 'done'
  return task.state === 'waiting' ? 'planned' : 'review'
}

// Dashboard operations arrive newest first. Show each task once, even after several rechecks.
export function workPlan(tasks: ActionPackage[], operations: Operation[]) {
  const groups: Record<Lane, Item[]> = { review: [], planned: [], working: [], done: [] }
  const packages = new Set(tasks.map((task) => task.packageId))
  function add(item: Item) {
    groups[lane(item)].push(item)
  }
  for (const task of tasks) {
    const run = operations.find(
      (job) => job.packageId === task.packageId && job.workspaceId === task.workspaceId,
    )
    add(run && run.status !== 'completed' ? { task, run } : { task })
  }
  for (const run of operations) {
    if (!run.packageId || !packages.has(run.packageId)) add({ run })
  }
  return groups
}

export function workMilestones(tasks: ActionPackage[], period: Window) {
  const days = new Map<string, { applied: number; rechecked: number }>()
  function add(time: number, key: 'applied' | 'rechecked') {
    if (
      !Number.isSafeInteger(time) ||
      time < Date.UTC(1990, 0, 2) ||
      time > Date.parse(period.to) + 2 * 86400000
    )
      return
    const day = pacificDay(time)
    if (day < period.from || day > period.to) return
    const n = days.get(day) ?? { applied: 0, rechecked: 0 }
    n[key]++
    days.set(day, n)
  }
  for (const task of tasks) {
    if (task.state === 'expired' || task.before.state !== 'retained' || task.after?.state === 'expired')
      continue
    if (task.decision === 'applied' && task.decidedAt !== null) add(task.decidedAt, 'applied')
    if (task.after?.state === 'retained') add(task.after.checkedAt, 'rechecked')
  }
  return days
}

export function weeklyWork(tasks: ActionPackage[], now: number) {
  const day = 86400000
  const monday = Math.floor(now / day) - ((new Date(now).getUTCDay() + 6) % 7)
  const first = (monday - 21) * day
  const dates = [0, 1, 2, 3].map((i) => new Date(first + i * 7 * day).toISOString().slice(0, 10))
  function count(timestamp: (task: ActionPackage) => number | null) {
    const totals = [0, 0, 0, 0]
    for (const task of tasks) {
      const time = timestamp(task)
      if (time === null || time < first || time > now) continue
      const i = Math.floor((time - first) / (day * 7))
      totals[i] = (totals[i] ?? 0) + 1
    }
    return totals
  }
  return {
    dates,
    created: count((task) => task.createdAt),
    applied: count((task) => (task.decision === 'applied' ? task.decidedAt : null)),
    declined: count((task) => (task.decision === 'declined' ? task.decidedAt : null)),
    rechecked: count((task) =>
      task.state !== 'expired' && task.after?.state === 'retained' ? task.after.checkedAt : null,
    ),
    fixed: count((task) =>
      task.state === 'fixed' && task.after?.state === 'retained' ? task.after.checkedAt : null,
    ),
  }
}
