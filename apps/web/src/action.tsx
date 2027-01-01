import { useMemo, useRef, useState } from 'react'
import {
  Button,
  EmptyState,
  GhostList,
  HeadRoom,
  PageHeader,
  Segments,
  Select,
  ToolButton,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { Lane } from '@crawlfoundry/contracts/agents'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import {
  deadline,
  taskLane,
  taskSource,
  type AnyTask,
  TaskSource,
} from '@crawlfoundry/contracts/task-work'
import { useAi } from './ai-display.ts'
import { AiOff } from './ai-off.tsx'
import type { Label } from './messages.ts'
import { usePackages } from './use-packages.ts'
import { managesSite } from './automation-api.ts'
import { jobCount, usePage, type Search } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import { nextTask, undeferred, visibleWork, withAgentWork, workPlan } from './action-data.ts'
import { useAgents, useTaskBoard } from './action-api.ts'
import { Board } from './action-board.tsx'
import { useReadFailure } from './action-failure.tsx'
import { LiveDialog } from './action-live.tsx'
import { Impact } from './action-impact.tsx'
import { ChangeReports } from './change-reports.tsx'
import { Plan } from './action-plan.tsx'
import { Runs } from './action-runs.tsx'
import { AgentsView } from './agents-view.tsx'
import { AgentSetup } from './agents-setup.tsx'
import { PlanGhost, PlanHint, PlanStart } from './agents-start.tsx'
import { useCompany } from './company-profile-api.ts'
import { CreateTask } from './create-task.tsx'
import { useDataWork } from './create-work.tsx'
import { sourceLabel } from './work-labels.ts'
import { useAnswered } from './obsolete-task.tsx'
import { itemSource, lanes, useSections, type Other, type Shown } from './plan-sections.tsx'
import { usePlanView, type PlanView } from './plan-view.ts'
import { cardState, taskLine, taskTitle } from './task-card.tsx'
import { useFreeTask } from './free-task.ts'
import { usePublications } from './repository-api.ts'
import { StartNow } from './task-start.tsx'
import { Suggestions } from './suggestions.tsx'
import { useSuggestionCount } from './suggestions-api.ts'
import { RepositoryReturn } from './repository-connect.tsx'
import { TaskPage } from './task-page.tsx'

type View = NonNullable<Search['action']>
type Tab = Exclude<View, 'einrichtung'>

// One head for every state of the Action Center, loading included. The count
// of approvals appears once the packages are known, that of the suggestions once a review
// counted them.
export function useActionTabs(review?: number): HeaderTabs<Tab> {
  const { t, locale, site, search, openSite, href } = usePage()
  const ai = useAi()
  const selected: Tab = search.action === 'einrichtung' ? 'agenten' : (search.action ?? 'plan')
  const suggestions = useSuggestionCount(selected)
  return {
    label: t('acTabs'),
    selected,
    change: (action) => openSite(site, '/action', { action }),
    href: (action) => href('/action', { action }),
    items: [
      { id: 'plan', label: t('acPlan'), ...(review ? { count: String(review) } : {}) },
      {
        id: 'vorschlaege',
        label: t('sgTab'),
        ...(suggestions ? { count: suggestions.toLocaleString(locale) } : {}),
      },
      { id: 'wirkung', label: t('acImpact') },
      { id: 'meldungen', label: t('cwTab') },
      { id: 'laeufe', label: t('acRuns') },
      ...(ai || selected === 'agenten' ? [{ id: 'agenten' as const, label: t('acAgents') }] : []),
    ],
  }
}

const filterLabel = {
  audit: 'acSourceAudit',
  search: 'acSearch',
  ...sourceLabel,
  free: 'acSourceFree',
} as const satisfies Record<TaskSource, Label>

// The plan is empty only once every part of it said so.
function planQuery(board: ReturnType<typeof useTaskBoard>, stored: ReturnType<typeof useDataWork>) {
  const refetch = () =>
    Promise.all([board, stored].filter((part) => part.isError).map((part) => part.refetch()))
  return {
    isPending: board.isPending || stored.isPending,
    isError: board.isError || stored.isError,
    error: board.error ?? stored.error,
    refetch,
  }
}

// Unknown while the board loads, null when it could not be read.
function waitingCrawls(
  tasks: ActionPackage[],
  data: Other[],
  board: { data?: unknown; isPending: boolean },
) {
  if (!board.data) return board.isPending ? undefined : null
  const audits = undeferred(tasks).filter((task) => task.kind !== 'search' && task.state === 'waiting')
  const free = data.filter((task) => !('workspaceId' in task) && task.state === 'waiting')
  return audits.length + free.length
}

function WorkspaceActions({ items }: { items: ActionPackage[] }) {
  const { data: dashboard, t, locale, site, search, openSite, go } = usePage()
  const active = search.action ?? 'plan'
  const ai = useAi()
  const deadlines = useMemo(() => items.map(deadline), [items])
  const board = useTaskBoard()
  const stored = useDataWork()
  const work = board.data
  const agentWork = work?.work
  const tasks = withAgentWork(visibleWork(items, useDeadlines(deadlines)), agentWork)
  const groups = workPlan(
    tasks,
    site.operations.filter((run) => run.workspaceId === site.workspaceId),
  )
  const data = useAnswered(
    undeferred<Other>([...withAgentWork(stored.data ?? [], agentWork), ...(work?.free ?? [])]),
  )
  const changes = usePublications().data ?? undefined
  const approvals = [...groups.live.flatMap(({ task }) => task ?? []), ...data].filter(
    (task) => task.agentWork?.lane === 'live' && changes?.get(task.packageId)?.canApprove,
  )
  // Only what needs a decision counts. A failed or unchanged result does not.
  const decisions = [
    ...groups.review.filter(
      ({ task, run }) => task && cardState(t, locale, task, run, ai).tone === 'warn',
    ),
    ...data.filter(
      (task) => taskLane(task) === 'review' && cardState(t, locale, task, undefined, ai).tone === 'warn',
    ),
  ].length
  const review = decisions + approvals.length
  // Kept here, because an approved card changes its place while the dialog is open.
  const [reviewed, show] = useState<AnyTask>()
  const [source, choose] = useState<TaskSource | 'all'>('all')
  const present = TaskSource.options.filter(
    (name) =>
      data.some((task) => taskSource(task) === name) ||
      lanes.some((lane) => groups[lane].some((item) => itemSource(item) === name)),
  )
  const filter = present.some((name) => name === source) ? source : 'all'
  const sections = useSections({ groups, data, filter, changes, review: show })
  const { view, change: look } = usePlanView(active === 'plan')
  const [shown, pick] = useState<Shown>('all')
  const box = useRef<HTMLDivElement>(null)
  const query = planQuery(board, stored)
  const none = !tasks.length && !data.length && !site.operations.length
  const empty = none && !query.isPending && !query.isError
  const tabs = useActionTabs(review)
  const company = useCompany().data?.company
  // A waiting company profile holds the main action of the plan.
  const asks = !!company?.proposal && company.canManage
  const [starting, start] = useState<PackageId>()
  // The agent it was opened from, null for none.
  const [writing, write] = useState<string | null>()
  const { offered } = useFreeTask()
  const agents = useAgents().data?.view?.agents ?? []
  if (active === 'einrichtung') return <AgentSetup />
  const parts = { sections, shown, pick, box, query }
  function focusLane(lane: Lane) {
    // The approval count covers every source.
    choose('all')
    pick(lane)
    if (active !== 'plan') openSite(site, '/action', { action: 'plan' })
    requestAnimationFrame(() =>
      box.current?.querySelector<HTMLElement>('[data-lane="' + lane + '"]')?.focus(),
    )
  }
  function openReview() {
    const [only] = approvals
    if (only && review === 1) show(only)
    else focusLane(decisions ? 'review' : 'live')
  }
  const jobs = (
    <ToolButton
      icon="jobs"
      data-help="jobs"
      label={t('allJobs')}
      onClick={() => go('/dashboard', { ansicht: 'jobs' })}
    />
  )
  return (
    <div className="stack ac-center">
      <PageHeader
        title={t('acTitle')}
        tabs={tabs}
        // The same buttons on every tab, so the head never shifts.
        context={
          present.length > 0 && (
            <HeadRoom on={active === 'plan'}>
              <Select
                label={t('acSourceFilter')}
                value={filter}
                change={choose}
                options={[
                  { value: 'all', label: t('acSourceAll') },
                  ...present.map((name) => ({ value: name, label: t(filterLabel[name]) })),
                ]}
              />
              <Segments
                label={t('acViews')}
                value={view}
                change={look}
                options={[
                  { value: 'board', label: t('acViewBoard'), icon: 'grid' },
                  { value: 'list', label: t('acViewList'), icon: 'rows' },
                ]}
              />
            </HeadRoom>
          )
        }
        actions={
          <>
            {jobs}
            {offered && <ToolButton icon="plus" label={t('naNew')} onClick={() => write(null)} />}
          </>
        }
        main={
          review > 0 &&
          managesSite(dashboard, site) && (
            // Primary only on the plan: another tab may hold its own main action.
            <Button
              variant={active === 'plan' && !asks ? 'primary' : 'plain'}
              icon="eye"
              onClick={openReview}
            >
              {/* Only the number changes, so the button keeps its width. */}
              {t('acReviewAll')} <small>{review}</small>
            </Button>
          )
        }
      />
      {active === 'plan' && <PlanHint empty={empty} start={start} />}
      {active === 'plan' ? (
        empty ? (
          <PlanStart view={view} />
        ) : none ? (
          <PlanWaits view={view} query={query} />
        ) : (
          <>
            {view === 'board' ? <Board {...parts} /> : <Plan {...parts} />}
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
      ) : active === 'vorschlaege' ? (
        <Suggestions
          nameOf={(id) => {
            const task = [...tasks, ...data].find((row) => row.packageId === id)
            return task && taskLine(t, task)
          }}
          openPlan={() => openSite(site, '/action', { action: 'plan' })}
        />
      ) : active === 'wirkung' ? (
        <Impact tasks={tasks} waiting={waitingCrawls(tasks, data, board)} />
      ) : active === 'meldungen' ? (
        <ChangeReports tasks={[...tasks, ...data]} />
      ) : active === 'laeufe' ? (
        <Runs tasks={tasks} all={[...tasks, ...data]} />
      ) : (
        <AgentsView
          write={offered ? write : undefined}
          next={(agent) => {
            const task = nextTask([...tasks, ...data], agents, site.workspaceId, agent.agentId)
            return task && { packageId: task.packageId, title: taskLine(t, task) }
          }}
        />
      )}
      {reviewed && (
        <LiveDialog task={reviewed} title={taskTitle(t, reviewed).title} close={() => show(undefined)} />
      )}
      {writing !== undefined && (
        <CreateTask agent={writing ?? undefined} close={() => write(undefined)} />
      )}
      {starting && <StartNow packageId={starting} title={t('fpTitle')} close={() => start(undefined)} />}
    </div>
  )
}

// Nothing is known of the plan yet, or it could not be read. That is no empty plan.
function PlanWaits({
  view,
  query,
}: {
  view: PlanView
  query: { isError: boolean; error: unknown; refetch: () => Promise<unknown> }
}) {
  const { t } = usePage()
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  return query.isError ? (
    <EmptyState state="failed" backdrop={<PlanGhost view={view} />} {...failure} />
  ) : (
    <EmptyState state="running" backdrop={<PlanGhost view={view} />} title={t('loading')} />
  )
}

function ActionList() {
  const { t } = usePage()
  const query = usePackages()
  const tabs = useActionTabs()
  const ai = useAi()
  if (!ai && tabs.selected === 'agenten')
    return (
      <div className="stack ac-center">
        <PageHeader title={t('acTitle')} tabs={tabs} />
        <AiOff backdrop={<GhostList label={t('acAgents')} rows={6} />} />
      </div>
    )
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
      {search.task !== undefined && search.action !== 'plan' ? <TaskPage /> : <ActionList />}
      <RepositoryReturn />
    </>
  )
}
