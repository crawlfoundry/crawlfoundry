import type { ReactNode, RefObject } from 'react'
import { Lane } from '@crawlfoundry/contracts/agents'
import type { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import {
  taskLane,
  taskSource,
  type AnyTask,
  type FreeTask,
  type TaskSource,
} from '@crawlfoundry/contracts/task-work'
import { liveRank, type workPlan } from './action-data.ts'
import { LiveEmpty } from './action-live.tsx'
import { useOpenRun } from './action-runs.tsx'
import { usePage } from './context.ts'
import type { Publication } from './repository-api.ts'
import { DataTaskCard, RunCard, TaskCard, type Opens } from './task-card.tsx'

// What the board and the list of the plan have in common: the same tasks in the same columns.

export const lanes = Lane.options
export const columns = {
  review: ['acReview', 'acEmptyReview'],
  planned: ['acPlanned', 'acEmptyPlanned'],
  working: ['acWorking', 'acEmptyWorking'],
  live: ['ghColumn', 'ghColumnEmpty'],
  done: ['completed', 'acEmptyDone'],
} as const

type Groups = ReturnType<typeof workPlan>
// Tasks from stored data and tasks somebody wrote down keep no crawl to follow.
export type Other = DataWorkPackage | FreeTask
export const itemSource = (item: Groups[Lane][number]) => (item.task ? taskSource(item.task) : 'audit')
export type Shown = Lane | 'all'

type Row = { key: string; task?: AnyTask; card: (opens: Opens) => ReactNode }
export type Section = { lane: Lane; rows: Row[] }
export type PlanParts = {
  sections: Section[]
  // The one column a phone shows and the list may be narrowed to.
  shown: Shown
  pick: (lane: Shown) => void
  box: RefObject<HTMLDivElement | null>
  // What the lanes are made of besides the stored evidence.
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> }
}

export function useSections({
  groups,
  data,
  filter,
  changes,
  review,
}: {
  groups: Groups
  data: Other[]
  filter: TaskSource | 'all'
  changes: Map<string, Publication> | undefined
  review: (task: AnyTask) => void
}): Section[] {
  const openRun = useOpenRun()
  const live = (task: AnyTask) => ({
    change: changes?.get(task.packageId),
    review: () => review(task),
  })
  return lanes.map((lane) => {
    const rows: Row[] = [
      ...groups[lane]
        .filter((item) => filter === 'all' || itemSource(item) === filter)
        .map(({ task, run }): Row => ({
          key: task ? task.packageId : run.operationId,
          ...(task ? { task } : {}),
          card: (opens) =>
            task ? (
              <TaskCard task={task} run={run} {...opens} {...live(task)} />
            ) : (
              <RunCard run={run} open={() => openRun(run)} />
            ),
        })),
      ...data
        .filter((task) => taskLane(task) === lane && (filter === 'all' || taskSource(task) === filter))
        .map((task): Row => ({
          key: task.packageId,
          task,
          card: (opens) =>
            'kind' in task ? (
              <DataTaskCard task={task} {...opens} {...live(task)} />
            ) : (
              <TaskCard task={task} {...opens} {...live(task)} />
            ),
        })),
    ]
    if (lane === 'live')
      rows.sort((a, b) => liveRank(changes?.get(a.key)) - liveRank(changes?.get(b.key)))
    return { lane, rows }
  })
}

export function LaneEmpty({ lane }: { lane: Lane }) {
  const { t } = usePage()
  return lane === 'live' ? <LiveEmpty /> : <p className="ac-lane-empty sub">{t(columns[lane][1])}</p>
}
