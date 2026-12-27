import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Lane } from '@crawlfoundry/contracts/agents'
import type { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import {
  taskLane,
  taskSource,
  type AnyTask,
  type FreeTask,
  type TaskSource,
} from '@crawlfoundry/contracts/task-work'
import { Button, Loading, Pager, Segments } from '@crawlfoundry/ui'
import { liveRank, type workPlan } from './action-data.ts'
import { LiveEmpty } from './action-live.tsx'
import { useOpenRun } from './action-runs.tsx'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { Duo } from './backlinks-duo.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { pagerText } from './overview-pager.ts'
import type { Publication } from './repository-api.ts'
import { DataTaskCard, RunCard, TaskCard } from './task-card.tsx'
import { TaskPane } from './task-pane.tsx'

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

// Rows of each group while all of them are shown. The rest is one step away.
const groupRows = 20

type Row = { key: string; task?: AnyTask; row: (open: () => void, current: boolean) => ReactNode }

// The plan as one list, grouped by what happens next. A task opens beside it.
export function Plan({
  groups,
  data,
  filter,
  shown,
  pick,
  box,
  changes,
  review,
  query,
}: {
  groups: Groups
  data: Other[]
  filter: TaskSource | 'all'
  shown: Shown
  pick: (lane: Shown) => void
  box: RefObject<HTMLDivElement | null>
  changes: Map<string, Publication> | undefined
  review: (task: AnyTask) => void
  // What the lanes are made of besides the stored evidence.
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> }
}) {
  const { t, locale, site, search, go } = usePage()
  const openRun = useOpenRun()
  const { state } = useAgentState()
  const opened = search.task
  const open = (task?: string) =>
    go('/action', { site: site.workspaceId, task, action: task ? 'plan' : undefined }, !!opened)
  const [{ page, pageSize }, turn] = useState({ page: 1, pageSize: 50 })
  const frame = useRef<HTMLDivElement>(null)
  const duo = useRef<HTMLDivElement>(null)
  const place = useRef(0)
  const rows = (lane: Lane): Row[] => {
    const all = [
      ...groups[lane]
        .filter((item) => filter === 'all' || itemSource(item) === filter)
        .map(({ task, run }): Row => ({
          key: task ? task.packageId : run.operationId,
          ...(task ? { task } : {}),
          row: (show, current) =>
            task ? (
              <TaskCard
                task={task}
                run={run}
                open={show}
                current={current}
                change={changes?.get(task.packageId)}
                review={() => review(task)}
              />
            ) : (
              <RunCard run={run} open={() => openRun(run)} />
            ),
        })),
      ...data
        .filter((task) => taskLane(task) === lane && (filter === 'all' || taskSource(task) === filter))
        .map((task): Row => ({
          key: task.packageId,
          task,
          row: (show, current) => {
            const props = {
              open: show,
              current,
              change: changes?.get(task.packageId),
              review: () => review(task),
            }
            return 'kind' in task ? (
              <DataTaskCard task={task} {...props} />
            ) : (
              <TaskCard task={task} {...props} />
            )
          },
        })),
    ]
    if (lane !== 'live') return all
    return all.sort((a, b) => liveRank(changes?.get(a.key)) - liveRank(changes?.get(b.key)))
  }
  const sections = lanes.map((lane) => ({ lane, rows: rows(lane) }))
  const total = sections.reduce((sum, section) => sum + section.rows.length, 0)
  const listed = sections.filter(({ lane, rows }) =>
    shown === 'all' ? rows.length > 0 : lane === shown,
  )
  const task = sections.flatMap(({ rows }) => rows).find(({ key }) => key === opened)?.task
  // On a phone the opened task takes the place of the list, and closing it leads back to the row.
  const side = !!task
  useLayoutEffect(() => {
    const alone = frame.current?.querySelector('.ln-duo-list')?.getClientRects().length === 0
    if (side && alone) frame.current?.scrollIntoView({ block: 'start' })
    return () => {
      if (side && alone) window.scrollTo(0, place.current)
    }
  }, [side])
  const list = (
    <div className="ac-board" ref={box}>
      {listed.map(({ lane, rows }) => {
        const pages = Math.max(1, Math.ceil(rows.length / pageSize))
        const at = Math.min(page, pages)
        const part =
          shown === 'all' ? rows.slice(0, groupRows) : rows.slice((at - 1) * pageSize, at * pageSize)
        return (
          <section key={lane} aria-labelledby={'ac-' + lane} data-lane={lane} tabIndex={-1}>
            <header>
              <h2 id={'ac-' + lane}>{t(columns[lane][0])}</h2>
              <span className="sub">{rows.length.toLocaleString(locale)}</span>
              {part.length < rows.length && shown === 'all' && (
                <Button variant="link" onClick={() => pick(lane)}>
                  {t('acShowAll', { count: rows.length })}
                </Button>
              )}
            </header>
            {rows.length ? (
              <ul className="feature-plain">
                {part.map(({ key, row }) => (
                  <li key={key}>
                    {row(() => {
                      if (!side) place.current = window.scrollY
                      open(key === opened ? undefined : key)
                    }, key === opened)}
                  </li>
                ))}
              </ul>
            ) : lane === 'live' ? (
              <LiveEmpty />
            ) : (
              <p className="ac-lane-empty sub">{t(columns[lane][1])}</p>
            )}
            {shown !== 'all' && rows.length > 50 && (
              <Pager
                page={at}
                pageSize={pageSize}
                total={rows.length}
                sizes={[50, 100]}
                change={({ page, pageSize }) => turn({ page, pageSize })}
                text={pagerText(t, locale)}
              />
            )}
          </section>
        )
      })}
      {!listed.length && <p className="ac-lane-empty sub">{t('acEmptyFilter')}</p>}
    </div>
  )
  return (
    <div className="panel ac-plan" ref={frame}>
      <Segments
        label={t('acLane')}
        value={shown}
        change={(lane) => {
          turn({ page: 1, pageSize })
          pick(lane)
        }}
        options={[
          { value: 'all', label: t('acAllLanes') + ' ' + String(total) },
          ...sections.map(({ lane, rows }) => ({
            value: lane,
            label: t(columns[lane][0]) + ' ' + String(rows.length),
          })),
        ]}
      />
      {state && site.canStart && <AgentStateNotice state={state} />}
      {query.isError ? (
        <LoadProblem query={query} />
      ) : query.isPending ? (
        <Loading label={t('loading')} />
      ) : (
        <Duo
          open={task && opened}
          long
          box={duo}
          close={() => open(undefined)}
          list={list}
          side={task && <TaskPane key={opened} task={task} close={() => open(undefined)} />}
        />
      )}
    </div>
  )
}
