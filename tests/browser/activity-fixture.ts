import {
  ActivityDays,
  ActivityOverview,
  activityDaysPerPage,
  type ActivityChange,
  type ActivityDaysRequest,
  type ActivityJob,
  type ActivityJobKind,
  type ActivityJobs,
  type ActivityTask,
  type Trigger,
} from '@crawlfoundry/contracts/activity'
import type { OrderCounts } from '@crawlfoundry/contracts/orders'

// Answers the two activity requests like the server does, from a list of entries.
type Common = { at: number; workspaceId: string | null; trigger: Trigger; words?: string }
export type Entry = Common &
  (
    | ({ is: 'change' } & Pick<ActivityChange, 'action' | 'target' | 'before' | 'after' | 'title'>)
    | ({ is: 'task' } & Pick<ActivityTask, 'event' | 'subject'>)
    | ({ is: 'job'; kind: ActivityJobKind } & Pick<ActivityJob, 'status' | 'recheck' | 'model'>)
  )
const groups = { change: 'changes', task: 'tasks', job: 'jobs' } as const
const id = (n: number) => '00000000-0000-4000-8000-' + String(n + 1).padStart(12, '0')
// The browser runs in the time zone of this process.
const day = (at: number) => {
  const time = new Date(at)
  return new Date(Date.UTC(time.getFullYear(), time.getMonth(), time.getDate()))
    .toISOString()
    .slice(0, 10)
}
export function hoursOn(daysAgo: number, hour: number, minute = 0) {
  const time = new Date()
  time.setDate(time.getDate() - daysAgo)
  return time.setHours(hour, minute, 0, 0)
}
export const triggerKey = (trigger: Trigger) =>
  trigger.by === 'agent'
    ? 'agent:' + trigger.agentId
    : trigger.by === 'connection'
      ? 'connection:' + trigger.client.replaceAll(' ', '-')
      : trigger.by === 'person'
        ? 'person:' + (trigger.name ?? 'unknown').toLowerCase().replaceAll(' ', '-')
        : 'schedule'
const count = <K extends string>(keys: K[]) => {
  const sums: Partial<Record<K, number>> = {}
  for (const key of keys) sums[key] = (sums[key] ?? 0) + 1
  return sums
}

export function activityAnswers(organizationId: string, list: Entry[], rowsPerDay = 50) {
  const all = list.map((entry, n) => ({ ...entry, id: id(n), date: day(entry.at) }))
  type Row = (typeof all)[number]
  const select = ({ workspaceId, by, term }: ActivityDaysRequest) =>
    all.filter(
      (row) =>
        (!workspaceId || row.workspaceId === workspaceId) &&
        (!by || triggerKey(row.trigger) === by) &&
        (!term || JSON.stringify(row).toLowerCase().includes(term.toLowerCase())),
    )
  // The page only asks for a number of days.
  const dates = (asked: ActivityDaysRequest['period']) => {
    const period = Number(asked)
    return Array.from({ length: period }, (_, i) => day(hoursOn(period - 1 - i, 12)))
  }
  const jobs = (rows: Row[]) => rows.flatMap((row) => (row.is === 'job' ? [row] : []))
  return {
    overview: (request: ActivityDaysRequest) => {
      const span = dates(request.period)
      const rows = select(request).filter((row) => span.includes(row.date))
      const free = select({ ...request, by: undefined }).filter((row) => span.includes(row.date))
      const events = count(rows.flatMap((row) => (row.is === 'task' ? [row.event] : [])))
      return ActivityOverview.parse({
        organizationId,
        first: all.map((row) => row.date).sort()[0] ?? null,
        days: span.map((date) => {
          const own = rows.filter((row) => row.date === date)
          return {
            date,
            changes: own.filter((row) => row.is === 'change').length,
            tasks: own.filter((row) => row.is === 'task').length,
            states: count(jobs(own).map((row) => row.status)),
          }
        }),
        actions: count(rows.flatMap((row) => (row.is === 'change' ? [row.action] : []))),
        tasks: { created: 0, applied: 0, declined: 0, ...events },
        kinds: count(jobs(rows).map((row) => row.kind)),
        triggers: [...new Map(free.map(({ trigger }) => [triggerKey(trigger), trigger])).entries()].map(
          ([key, trigger]) => ({ key, trigger }),
        ),
      })
    },
    days: (request: ActivityDaysRequest) => {
      const span = dates(request.period)
      const rows = select(request)
        .filter(
          (row) =>
            span.includes(row.date) &&
            (!request.group || groups[row.is] === request.group) &&
            (!request.day || row.date === request.day) &&
            (!request.before || row.date < request.before),
        )
        .sort((a, b) => b.at - a.at)
      const found = [...Map.groupBy(rows, (row) => row.date)]
      const limit = request.full ? 500 : rowsPerDay
      return ActivityDays.parse({
        organizationId,
        days: found.slice(0, activityDaysPerPage).map(([date, own]) => {
          const base = ({ id, at, workspaceId, trigger }: Row) => ({ id, at, workspaceId, trigger })
          const changes = own.flatMap((row) =>
            row.is === 'change'
              ? [
                  {
                    ...base(row),
                    action: row.action,
                    target: row.target,
                    before: row.before,
                    after: row.after,
                    title: row.title,
                  },
                ]
              : [],
          )
          const tasks = own.flatMap((row) =>
            row.is === 'task' ? [{ ...base(row), event: row.event, subject: row.subject }] : [],
          )
          return {
            date,
            changeCount: changes.length,
            taskCount: tasks.length,
            changes: changes.slice(0, limit),
            tasks: tasks.slice(0, limit),
            jobs: [...Map.groupBy(jobs(own), (row) => row.kind)].map(([kind, group]) => ({
              kind,
              count: group.length,
              states: count(group.map((row) => row.status)) satisfies OrderCounts,
              from: group.at(-1)!.at,
              to: group[0]!.at,
              sites: new Set(group.map((row) => row.workspaceId)).size,
              triggers: new Set(group.map((row) => JSON.stringify(row.trigger))).size,
              rows: group.slice(0, limit).map((row) => ({
                ...base(row),
                status: row.status,
                ...(row.recheck ? { recheck: true } : {}),
                ...(row.model ? { model: row.model } : {}),
              })) as ActivityJobs['rows'],
            })),
          }
        }),
        remaining: Math.max(0, found.length - activityDaysPerPage),
      })
    },
  }
}
