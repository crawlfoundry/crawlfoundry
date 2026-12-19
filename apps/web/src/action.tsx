import { useMemo, useRef, useState } from 'react'
import { Badge, Button, Icon, PageHeader, PageTools, Segments, Select } from '@crawlfoundry/ui'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ActionPackage, DataSource, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { usePackages } from './use-packages.ts'
import { displayDate, jobCount, statusTone, usePage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import { TaskCard, WorkPage } from './packages.tsx'
import { Start, useStartState } from './start.tsx'
import { deadline, lanes, visibleWork, workPlan, type Lane } from './action-data.ts'
import { Impact } from './action-impact.tsx'
import { Agents as ExampleAgents, PreviewCards, previewCount } from './action-preview.tsx'
import { AgentPlans } from './agent-plans-view.tsx'
import { Runs, useOpenRun } from './action-runs.tsx'
import { CreateDataWork, DataCard, sourceLabel, useDataWork } from './create-work.tsx'

const columns = {
  review: ['acReview', 'acEmptyReview'],
  planned: ['acPlanned', 'acEmptyPlanned'],
  working: ['acWorking', 'acEmptyWorking'],
  done: ['completed', 'acEmptyDone'],
} as const

function RunCard({ run }: { run: Operation }) {
  const { t, locale } = usePage()
  const openRun = useOpenRun()
  return (
    <Button className="panel ac-card" onClick={() => openRun(run)}>
      <span className="feature-row split">
        <Badge tone={statusTone[run.status]} icon="audit">
          {t(run.status)}
        </Badge>
        <Icon name="next" />
      </span>
      <strong>{t(run.packageId ? 'after' : 'audit')}</strong>
      <span className="sub">{displayDate(run.createdAt, locale)}</span>
    </Button>
  )
}

type Groups = ReturnType<typeof workPlan>
type Source = 'audit' | 'search' | DataSource
const sources = [
  'audit',
  'search',
  'ranking',
  'market',
  'gap',
  'link',
  'spam',
] as const satisfies Source[]
const filterLabel = { audit: 'acSourceAudit', search: 'acSearch', ...sourceLabel } as const

function dataLane(task: DataWorkPackage): Lane {
  if (task.state === 'expired' || task.state === 'declined' || task.state === 'improved') return 'done'
  return task.state === 'waiting' ? 'planned' : 'review'
}
function itemSource(item: Groups[Lane][number]): Source {
  return item.task?.kind === 'search' ? 'search' : 'audit'
}

function Plan({
  groups: all,
  data: allData,
  empty,
  preview,
  selected,
  pick,
  board,
}: {
  groups: Groups
  data: DataWorkPackage[]
  empty: boolean
  preview: boolean
  selected: Lane
  pick: (lane: Lane) => void
  board: React.RefObject<HTMLDivElement | null>
}) {
  const { t, site, openSite } = usePage()
  const [source, choose] = useState<Source | 'all'>('all')
  const present = sources.filter(
    (name) =>
      allData.some((task) => task.source === name) ||
      lanes.some((lane) => all[lane].some((item) => itemSource(item) === name)),
  )
  const filter = present.includes(source as Source) ? source : 'all'
  const groups = Object.fromEntries(
    lanes.map((lane) => [
      lane,
      all[lane].filter((item) => filter === 'all' || itemSource(item) === filter),
    ]),
  ) as Groups
  const data = allData.filter((task) => filter === 'all' || task.source === filter)
  const count = (lane: Lane) =>
    preview
      ? previewCount(lane)
      : groups[lane].length + data.filter((task) => dataLane(task) === lane).length
  return (
    <div className="stack ac-plan" ref={board}>
      {!preview && present.length > 1 && (
        <Select
          label={t('acSourceFilter')}
          value={filter}
          change={choose}
          options={[
            { value: 'all', label: t('acSourceAll') },
            ...present.map((name) => ({ value: name, label: t(filterLabel[name]) })),
          ]}
        />
      )}
      <Segments
        label={t('acLane')}
        value={selected}
        change={pick}
        options={lanes.map((lane) => ({
          value: lane,
          label: t(columns[lane][0]) + ' ' + String(count(lane)),
        }))}
      />
      <div className="ac-board">
        {lanes.map((lane) => (
          <section
            key={lane}
            aria-labelledby={'ac-' + lane}
            data-active={lane === selected}
            data-lane={lane}
            tabIndex={-1}
          >
            <header>
              <h2 id={'ac-' + lane}>{t(columns[lane][0])}</h2>
              <span className="sub">{count(lane)}</span>
            </header>
            {count(lane) ? (
              <ul className="feature-plain">
                {preview ? (
                  <PreviewCards lane={lane} />
                ) : (
                  <>
                    {groups[lane].map(({ task, run }) =>
                      task ? (
                        <li key={task.packageId}>
                          <TaskCard task={task} run={run} />
                        </li>
                      ) : (
                        <li key={run.operationId}>
                          <RunCard run={run} />
                        </li>
                      ),
                    )}
                    {data
                      .filter((task) => dataLane(task) === lane)
                      .map((task) => (
                        <li key={task.packageId}>
                          <DataCard task={task} />
                        </li>
                      ))}
                  </>
                )}
              </ul>
            ) : (
              <p className="sub">{t(columns[lane][1])}</p>
            )}
            {lane === 'planned' &&
              site.canStart &&
              groups[lane].some((item) => item.task?.state === 'waiting' && !item.run) && (
                <p className="sub">{t('acWaiting')}</p>
              )}
          </section>
        ))}
      </div>
      {empty && (
        <div className="ac-start feature-row split">
          <div className="sub">
            <strong>{t('taskIntro')}</strong>{' '}
            {t(preview ? 'acExampleHint' : site.canStart ? 'taskHint' : 'readOnly')}
          </div>
          <Button icon="audit" onClick={() => openSite(site, '/audit')}>
            {t('goAudit')}
          </Button>
        </div>
      )}
      {site.operations.length < jobCount(site, () => true) && (
        <div className="feature-row">
          <p className="sub">{t('acRecent', { count: site.operations.length })}</p>
          <Button variant="link" onClick={() => openSite(site, '/action', { action: 'laeufe' })}>
            {t('acRuns')}
          </Button>
        </div>
      )}
    </div>
  )
}

function WorkspaceActions({
  items,
  start,
}: {
  items: ActionPackage[]
  start: ReturnType<typeof useStartState>
}) {
  const { t, site, search, openSite, go } = usePage()
  const active = search.action ?? 'plan'
  const deadlines = useMemo(() => items.map(deadline), [items])
  const tasks = visibleWork(items, useDeadlines(deadlines))
  const groups = workPlan(
    tasks,
    site.operations.filter((run) => run.workspaceId === site.workspaceId),
  )
  const data = useDataWork().data ?? []
  const lanesWithData = (lane: Lane) =>
    groups[lane].length + data.filter((task) => dataLane(task) === lane).length
  const preview =
    !site.origin &&
    !site.offline &&
    !tasks.length &&
    !data.length &&
    !site.latest &&
    !site.operations.length
  const review = preview ? previewCount('review') : lanesWithData('review')
  const [picked, pick] = useState<Lane>()
  const board = useRef<HTMLDivElement>(null)
  const selected =
    picked ?? (preview ? 'review' : lanes.find((lane) => lanesWithData(lane) > 0)) ?? 'review'
  function focusLane(lane: Lane) {
    pick(lane)
    requestAnimationFrame(() =>
      board.current?.querySelector<HTMLElement>('[data-lane="' + lane + '"]')?.focus(),
    )
  }
  const open = lanes.filter((lane) => lane !== 'done' && lanesWithData(lane) > 0)
  return (
    <div className="stack ac-center">
      <PageHeader
        title={t('acTitle')}
        tabs={{
          label: t('acTabs'),
          selected: active,
          change: (action) => openSite(site, '/action', { action }),
          items: [
            { id: 'plan', label: t('acPlan'), ...(review ? { count: String(review) } : {}) },
            { id: 'wirkung', label: t('acImpact') },
            { id: 'laeufe', label: t('acRuns') },
            { id: 'agenten', label: t('acAgents') },
          ],
        }}
        context={
          active === 'plan' &&
          preview && (
            <Badge icon="eye" tone="blue">
              {t('msExampleSite')}
            </Badge>
          )
        }
        actions={
          <>
            <Button
              icon="jobs"
              className="icon-only"
              data-help="jobs"
              aria-label={t('allJobs')}
              title={t('allJobs')}
              onClick={() => go('/dashboard', { ansicht: 'jobs' })}
            />
            {active === 'plan' && !preview && <CreateDataWork />}
            {active !== 'agenten' && <Start state={start} />}
          </>
        }
      />
      {active === 'plan' && !preview && open.length > 0 && (
        <PageTools>
          <div className="ac-pulse">
            {open.map((lane) => (
              <Button variant="ghost" key={lane} onClick={() => focusLane(lane)}>
                {t(columns[lane][0])} · {lanesWithData(lane)}
              </Button>
            ))}
          </div>
        </PageTools>
      )}
      {active === 'plan' ? (
        <Plan
          groups={groups}
          data={data}
          preview={preview}
          empty={!tasks.length && !data.length}
          board={board}
          selected={selected}
          pick={pick}
        />
      ) : active === 'wirkung' ? (
        <Impact tasks={tasks} />
      ) : active === 'laeufe' ? (
        <Runs tasks={tasks} />
      ) : preview ? (
        <ExampleAgents />
      ) : (
        <AgentPlans tasks={tasks} />
      )}
    </div>
  )
}

function ActionList() {
  const start = useStartState()
  const query = usePackages()
  return (
    <ResultPanel query={query}>
      {(items) => <WorkspaceActions items={items} start={start} />}
    </ResultPanel>
  )
}

export function ActionCenter() {
  const { search } = usePage()
  return search.task !== undefined ? <WorkPage /> : <ActionList />
}
