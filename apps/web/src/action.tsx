import { useMemo, useRef, useState } from 'react'
import { Button, PageHeader, PageTools, Segments, Select, type HeaderTabs } from '@crawlfoundry/ui'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { ActionPackage, DataSource, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { usePackages } from './use-packages.ts'
import { managesSite } from './automation-api.ts'
import { jobCount, usePage, type Search } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import {
  dataLane,
  deadline,
  lanes,
  liveRank,
  nextTask,
  visibleWork,
  withAgentWork,
  workPlan,
  type Lane,
} from './action-data.ts'
import { useAgents, useTaskBoard } from './action-api.ts'
import { LiveDialog, LiveEmpty } from './action-live.tsx'
import { Impact } from './action-impact.tsx'
import { Runs, useOpenRun } from './action-runs.tsx'
import { AgentsView } from './agents-view.tsx'
import { AgentSetup } from './agents-setup.tsx'
import { PlanHint, PlanStart } from './agents-start.tsx'
import { useCompany } from './company-profile-api.ts'
import { CreateDataWork, sourceLabel, useDataWork } from './create-work.tsx'
import { cardState, DataTaskCard, RunCard, TaskCard, taskLine, taskTitle } from './task-card.tsx'
import { usePublications, type Publication } from './repository-api.ts'
import { StartNow } from './task-dialogs.tsx'
import { RepositoryReturn } from './repository-connect.tsx'
import { TaskPage } from './task-page.tsx'

const columns = {
  review: ['acReview', 'acEmptyReview'],
  planned: ['acPlanned', 'acEmptyPlanned'],
  working: ['acWorking', 'acEmptyWorking'],
  live: ['ghColumn', 'ghColumnEmpty'],
  done: ['completed', 'acEmptyDone'],
} as const
type View = NonNullable<Search['action']>
type Tab = Exclude<View, 'einrichtung'>

// One head for every state of the Action Center, loading included. The count
// of approvals appears once the packages are known.
export function useActionTabs(review?: number): HeaderTabs<Tab> {
  const { t, site, search, openSite, href } = usePage()
  const selected: Tab = search.action === 'einrichtung' ? 'agenten' : (search.action ?? 'plan')
  return {
    label: t('acTabs'),
    selected,
    change: (action) => openSite(site, '/action', { action }),
    href: (action) => href('/action', { action }),
    items: [
      { id: 'plan', label: t('acPlan'), ...(review ? { count: String(review) } : {}) },
      { id: 'wirkung', label: t('acImpact') },
      { id: 'laeufe', label: t('acRuns') },
      { id: 'agenten', label: t('acAgents') },
    ],
  }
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
function itemSource(item: Groups[Lane][number]): Source {
  return item.task?.kind === 'search' ? 'search' : 'audit'
}

function Board({
  groups,
  data,
  filter,
  selected,
  pick,
  board,
  changes,
  review,
}: {
  groups: Groups
  data: DataWorkPackage[]
  filter: Source | 'all'
  selected: Lane
  pick: (lane: Lane) => void
  board: React.RefObject<HTMLDivElement | null>
  changes: Map<string, Publication> | undefined
  review: (task: ActionPackage | DataWorkPackage) => void
}) {
  const { t } = usePage()
  const openRun = useOpenRun()
  const shown = (lane: Lane) =>
    groups[lane].filter((item) => filter === 'all' || itemSource(item) === filter)
  const stored = (lane: Lane) =>
    data.filter((task) => dataLane(task) === lane && (filter === 'all' || task.source === filter))
  const count = (lane: Lane) => shown(lane).length + stored(lane).length
  const cards = (lane: Lane) => {
    const all = [
      ...shown(lane).map(({ task, run }) => ({
        key: task ? task.packageId : run.operationId,
        card: task ? (
          <TaskCard
            task={task}
            run={run}
            change={changes?.get(task.packageId)}
            review={() => review(task)}
          />
        ) : (
          <RunCard run={run} open={() => openRun(run)} />
        ),
      })),
      ...stored(lane).map((task) => ({
        key: task.packageId,
        card: (
          <DataTaskCard task={task} change={changes?.get(task.packageId)} review={() => review(task)} />
        ),
      })),
    ]
    if (lane !== 'live') return all
    return all.sort((a, b) => liveRank(changes?.get(a.key)) - liveRank(changes?.get(b.key)))
  }
  return (
    <div className="stack ac-plan" ref={board}>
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
                {cards(lane).map(({ key, card }) => (
                  <li key={key}>{card}</li>
                ))}
              </ul>
            ) : lane === 'live' ? (
              <LiveEmpty />
            ) : (
              <p className="ac-lane-empty sub">{t(columns[lane][1])}</p>
            )}
          </section>
        ))}
      </div>
    </div>
  )
}

function WorkspaceActions({ items }: { items: ActionPackage[] }) {
  const { data: dashboard, t, locale, site, search, openSite, go } = usePage()
  const active = search.action ?? 'plan'
  const deadlines = useMemo(() => items.map(deadline), [items])
  const agentWork = useTaskBoard().data
  const tasks = withAgentWork(visibleWork(items, useDeadlines(deadlines)), agentWork)
  const groups = workPlan(
    tasks,
    site.operations.filter((run) => run.workspaceId === site.workspaceId),
  )
  const data = withAgentWork(useDataWork().data ?? [], agentWork)
  const count = (lane: Lane) =>
    groups[lane].length + data.filter((task) => dataLane(task) === lane).length
  const changes = usePublications().data ?? undefined
  const approvals = [...groups.live.flatMap(({ task }) => task ?? []), ...data].filter(
    (task) => task.agentWork?.lane === 'live' && changes?.get(task.packageId)?.canApprove,
  )
  // Only what needs a decision counts. A failed or unchanged result does not.
  const decisions = [
    ...groups.review.filter(({ task, run }) => task && cardState(t, locale, task, run).tone === 'warn'),
    ...data.filter((task) => dataLane(task) === 'review' && cardState(t, locale, task).tone === 'warn'),
  ].length
  const review = decisions + approvals.length
  // Kept here, because an approved card changes its place while the dialog is open.
  const [reviewed, show] = useState<ActionPackage | DataWorkPackage>()
  const [source, choose] = useState<Source | 'all'>('all')
  const present = sources.filter(
    (name) =>
      data.some((task) => task.source === name) ||
      lanes.some((lane) => groups[lane].some((item) => itemSource(item) === name)),
  )
  const filter = present.includes(source as Source) ? source : 'all'
  const [picked, pick] = useState<Lane>()
  const board = useRef<HTMLDivElement>(null)
  const selected = picked ?? lanes.find((lane) => count(lane) > 0) ?? 'review'
  const empty = !tasks.length && !data.length && !site.operations.length
  const tabs = useActionTabs(review)
  const company = useCompany().data?.company
  // A waiting company profile holds the main action of the plan.
  const asks = !!company?.proposal && company.canManage
  const [starting, start] = useState<PackageId>()
  const agents = useAgents().data?.view?.agents ?? []
  if (active === 'einrichtung') return <AgentSetup />
  function focusLane(lane: Lane) {
    pick(lane)
    if (active !== 'plan') openSite(site, '/action', { action: 'plan' })
    requestAnimationFrame(() =>
      board.current?.querySelector<HTMLElement>('[data-lane="' + lane + '"]')?.focus(),
    )
  }
  function openReview() {
    const [only] = approvals
    if (only && review === 1) show(only)
    else focusLane(decisions ? 'review' : 'live')
  }
  const jobs = (
    <Button
      icon="jobs"
      className="icon-only"
      data-help="jobs"
      aria-label={t('allJobs')}
      title={t('allJobs')}
      onClick={() => go('/dashboard', { ansicht: 'jobs' })}
    />
  )
  return (
    <div className="stack ac-center">
      <PageHeader
        title={t('acTitle')}
        tabs={tabs}
        // The same buttons on every tab, so the head never shifts.
        actions={
          <>
            {jobs}
            {!empty && <CreateDataWork />}
            {review > 0 && managesSite(dashboard, site) && (
              // Primary only on the plan: another tab may hold its own main action.
              <Button
                variant={active === 'plan' && !asks ? 'primary' : 'plain'}
                icon="eye"
                onClick={openReview}
              >
                {t('acReviewCount', { count: review })}
              </Button>
            )}
          </>
        }
      />
      {active === 'plan' && present.length > 1 && (
        <PageTools>
          <Select
            label={t('acSourceFilter')}
            value={filter}
            change={choose}
            options={[
              { value: 'all', label: t('acSourceAll') },
              ...present.map((name) => ({ value: name, label: t(filterLabel[name]) })),
            ]}
          />
        </PageTools>
      )}
      {active === 'plan' && <PlanHint empty={empty} start={start} />}
      {active === 'plan' ? (
        empty ? (
          <PlanStart columns={lanes.map((lane) => t(columns[lane][0]))} />
        ) : (
          <>
            <Board
              groups={groups}
              data={data}
              filter={filter}
              board={board}
              selected={selected}
              pick={pick}
              changes={changes}
              review={show}
            />
            {site.operations.length < jobCount(site, () => true) && (
              <p className="sub ac-foot">
                {t('acRecent', { count: site.operations.length })}{' '}
                <Button variant="link" onClick={() => openSite(site, '/action', { action: 'laeufe' })}>
                  {t('acRuns')}
                </Button>
              </p>
            )}
          </>
        )
      ) : active === 'wirkung' ? (
        <Impact tasks={tasks} />
      ) : active === 'laeufe' ? (
        <Runs tasks={tasks} />
      ) : (
        <AgentsView
          next={(agent) => {
            const task = nextTask([...tasks, ...data], agents, site.workspaceId, agent.agentId)
            return task && { packageId: task.packageId, title: taskLine(t, task) }
          }}
        />
      )}
      {reviewed && (
        <LiveDialog task={reviewed} title={taskTitle(t, reviewed).title} close={() => show(undefined)} />
      )}
      {starting && <StartNow packageId={starting} title={t('fpTitle')} close={() => start(undefined)} />}
    </div>
  )
}

function ActionList() {
  const { t } = usePage()
  const query = usePackages()
  const tabs = useActionTabs()
  return (
    <ResultPanel query={query} head={<PageHeader title={t('acTitle')} tabs={tabs} />}>
      {(items) => <WorkspaceActions items={items} />}
    </ResultPanel>
  )
}

export function ActionCenter() {
  const { search } = usePage()
  return (
    <>
      {search.task !== undefined ? <TaskPage /> : <ActionList />}
      <RepositoryReturn />
    </>
  )
}
