import './agents.css'
import { useState } from 'react'
import {
  Pace,
  type AgentRow,
  type AgentsView as View,
  type ConfigureAgent,
} from '@crawlfoundry/contracts/agents'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { AgentModelsView } from '@crawlfoundry/contracts/agent-model-catalog'
import type { AgentStart } from '@crawlfoundry/contracts/agents'
import { ModelsNeeded, useModelLine } from './agent-models.tsx'
import {
  Button,
  DataTable,
  EmptyState,
  GhostGrid,
  GhostList,
  GhostTable,
  Icon,
  Panel,
  Select,
  Share,
  type Column,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useReadFailure } from './action-failure.tsx'
import { useCommand } from './evidence.tsx'
import {
  Missing,
  useAgentCommands,
  useAgentModels,
  useAgents,
  useAgentSchedule,
  useBasics,
} from './action-api.ts'
import { pauseState, refusedState, stateTitle, type AgentState } from './agent-reasons.ts'
import { ModelWindow } from './agent-fixes.tsx'
import { AgentStateLine, AgentStateNotice, useAgentState } from './agent-state.tsx'
import {
  AddAgent,
  BudgetDialog,
  configureOf,
  RemoveAgentDialog,
  RightsDots,
  rightOf,
} from './agents-dialogs.tsx'
import {
  agentRole,
  displayName,
  environmentLabel,
  initials,
  paceLabel,
  providerLabel,
  rightLabel,
  rightLevels,
  when,
} from './agents-labels.ts'
import { ScheduleButton, useLastStart } from './agents-schedule.tsx'
import { StartNow } from './task-start.tsx'
import { KnowledgeBasics } from './knowledge-basics.tsx'
import { topicTitle } from './knowledge-topics.ts'
import { RepositoryCard } from './repository-connect.tsx'

// Adds an agent from the type catalog. It sits on the agents table.
function AddAgentButton({ view }: { view: View }) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  if (!view.canManage) return null
  return (
    <>
      <Button icon="plus" onClick={() => setOpen(true)}>
        {t('agAdd')}
      </Button>
      {open && <AddAgent view={view} close={() => setOpen(false)} />}
    </>
  )
}

function Budget({ agent }: { agent: AgentRow }) {
  const { t } = usePage()
  const used = agent.monthUsedCents
  const share = used === null || !agent.budgetCents ? null : used / agent.budgetCents
  const [label, tone] =
    agent.pausedBy === 'budget' || (share !== null && share >= 1)
      ? (['agUsedUp', 'bad'] as const)
      : share === null
        ? (['agNoBudgetData', 'quiet'] as const)
        : share >= 0.8
          ? (['agAlmostUsed', 'warn'] as const)
          : share >= 0.5
            ? (['agHalfUsed', 'quiet'] as const)
            : (['agPlentyLeft', 'good'] as const)
  return (
    <span className="ac-budget">
      <span className="ac-bar" data-tone={tone}>
        <Share value={(share ?? 0) * 100} />
      </span>
      <span className="sub" data-tone={tone}>
        {t(label)}
      </span>
    </span>
  )
}

type Task = { packageId: PackageId; title: string }
export type NextTask = (agent: AgentRow) => Task | undefined
// Opens the window for a new task for this agent.
type Write = ((agentId: string) => void) | undefined
type Open =
  | { kind: 'model' | 'budget' | 'remove'; agent: AgentRow }
  | { kind: 'knowledge' }
  | { kind: 'start'; task: Task }

function Cards({ view, show }: { view: View; show: (open: Open) => void }) {
  const { t, locale, site, openSite } = usePage()
  const basics = useBasics().data?.basics
  const active = view.agents.filter((agent) => agent.state !== 'removed')
  const [name, hint, icon] = environmentLabel[view.environment.kind]
  const providers = [
    ...new Set(view.models.filter((m) => m.available).map((m) => t(providerLabel[m.provider]))),
  ]
  const provider = providers.length
    ? providers.join(' + ')
    : t(view.models.some((m) => m.available === null) ? 'agAvailabilityUnknown' : 'agOurAgent')
  const rules = basics?.topics.reduce((sum, topic) => sum + topic.ruleCount, 0) ?? 0
  const shown = basics?.topics.slice(0, 3).map((topic) => topicTitle(topic, locale)) ?? []
  const more = (basics?.topics.length ?? 0) - shown.length
  return (
    <div className="ac-cards">
      <Panel
        title={t('agWhere')}
        tools={
          view.canManage && (
            <Button
              variant="link"
              icon="right"
              onClick={() => openSite(site, '/action', { action: 'einrichtung' })}
            >
              {t('agChange')}
            </Button>
          )
        }
      >
        <div className="feature-pad stack compact">
          <div className="ac-card-main">
            <span className="tile neutral">
              <Icon name={icon} />
            </span>
            <span className="cell-label">
              <strong>{t(name)}</strong>
              <span className="sub">{t('agAllShare', { count: active.length })}</span>
            </span>
          </div>
          <p className="sub ac-card-foot">
            {provider} · {t(hint)}
          </p>
        </div>
      </Panel>
      <Panel title={t('agTogether')}>
        <div className="feature-pad">
          <ul className="feature-plain ac-ticks">
            <li>
              <Icon name="check" />
              {t('agTogether1')}
            </li>
            <li>
              <Icon name="check" />
              {t('agTogether2')}
            </li>
            <li>
              <Icon name="check" />
              {t('agTogether3')}
            </li>
          </ul>
        </div>
      </Panel>
      <Panel
        title={t('agKnowledge')}
        tools={
          basics && (
            <Button variant="link" icon="right" onClick={() => show({ kind: 'knowledge' })}>
              {t('agTopicsLink')}
            </Button>
          )
        }
      >
        <div className="feature-pad stack compact">
          <div className="ac-card-main">
            <span className="tile neutral">
              <Icon name="book" />
            </span>
            <span className="cell-label">
              <strong>{basics ? t('agTopicCount', { count: basics.topics.length }) : '—'}</strong>
              <span className="sub">
                {basics
                  ? t('agRuleCount', { count: rules }) + ' · ' + t('agKnowledgeUsed')
                  : t('agKnowledgeMissing')}
              </span>
            </span>
          </div>
          <p className="sub ac-card-foot">
            {shown.join(' · ')}
            {more > 0 && ' · ' + t('agMore', { count: more })}
          </p>
        </div>
      </Panel>
      <RepositoryCard />
    </div>
  )
}

function Rights({ agents }: { agents: AgentRow[] }) {
  const { t } = usePage()
  return (
    <div className="panel ac-rights">
      {rightLevels.map((level) => {
        const members = agents.filter((agent) => rightOf(agent) === level)
        return (
          <div key={level}>
            <span className="cell-label">
              <strong>
                <RightsDots level={level} />
                {t(rightLabel[level][0])}
              </strong>
              <span className="sub">
                {members.map((agent) => displayName(t, agent)).join(', ') || '—'}
              </span>
            </span>
            <strong className="ac-rights-count">{members.length}</strong>
          </div>
        )
      })}
    </div>
  )
}

function useAgentChange(agent: AgentRow) {
  const commands = useAgentCommands()
  const command = useCommand('agent-' + agent.agentId)
  const change = (patch: Partial<ConfigureAgent>) =>
    command.run(() => commands.configure({ ...configureOf(agent), ...patch }))
  return { command, change }
}

function CellProblem({ error }: { error: unknown }) {
  const { t } = usePage()
  if (error === undefined) return null
  const refused = refusedState(error)
  return (
    <span className="ac-state bad" role="alert">
      <Icon name="warning" />
      {refused
        ? stateTitle(t, refused.reason)
        : t(error instanceof Missing ? 'awGone' : errorLabel(error))}
    </span>
  )
}

function PaceCell({ agent, view }: { agent: AgentRow; view: View }) {
  const { t } = usePage()
  const { command, change } = useAgentChange(agent)
  if (agent.stopping) return <span className="sub">{t('agStopping')}</span>
  if (agent.state === 'paused' || !view.canManage) return <>{t(paceLabel[agent.pace])}</>
  return (
    <span className="stack compact">
      <Select
        label={t('agPaceOf', { agent: displayName(t, agent) })}
        value={agent.pace}
        change={(pace) => change({ pace })}
        disabled={command.busy}
        options={Pace.options.map((value) => ({ value, label: t(paceLabel[value]) }))}
      />
      <CellProblem error={command.error} />
    </span>
  )
}

// Only these keep one agent back. What concerns all of them stands above the table.
const single = (agent: AgentRow): AgentState | undefined =>
  agent.state === 'paused' ? pauseState(agent) : undefined

// When this agent works next, or what keeps it from that. An agent that can work offers the
// next open task it would take. The dialog names its cost first.
function NextCell({
  agent,
  start,
  source,
  common,
  next,
  show,
  write,
}: {
  agent: AgentRow
  start: AgentStart | undefined
  source: Parameters<ReturnType<typeof useLastStart>>[1]
  common: AgentState | undefined
  next: NextTask
  show: (open: Open) => void
  write: Write
}) {
  const { t, locale, site } = usePage()
  const lastStart = useLastStart()
  const own = useAgentState(agent.agentId).state
  const task = next(agent)
  const at = start ? start.nextStartAt : agent.nextStartAt
  // Without a confirmed schedule the agent works as soon as somebody starts it.
  const byHand = !at && (!start || start.reason === 'off')
  const planned: AgentState | undefined =
    start?.reason && start.reason !== 'off'
      ? { reason: start.reason, agentId: agent.agentId }
      : undefined
  const state = single(agent) ?? (own?.reason === common?.reason ? undefined : own) ?? planned
  const alone = state && state.reason !== common?.reason
  const last =
    lastStart(start?.last ?? null, source) ??
    (agent.lastRunAt && t('agLastRun', { time: when(t, locale, agent.lastRunAt) }))
  return (
    <span className="cell-label ac-next-start">
      {agent.stopping ? (
        <strong>{t('agStopping')}</strong>
      ) : alone ? (
        <AgentStateLine state={state} />
      ) : common ? (
        <span className="sub">{t('awHeld')}</span>
      ) : (
        <strong>{at ? when(t, locale, at) : byHand ? t('awByHand') : '–'}</strong>
      )}
      {last && <span className="sub">{last}</span>}
      {!agent.stopping && !alone && site.canStart && (
        <>
          {task && !common && (
            <Button
              icon="play"
              aria-label={t('agStartOf', { agent: displayName(t, agent) })}
              title={task.title}
              onClick={() => show({ kind: 'start', task })}
            >
              {t('agStart')}
            </Button>
          )}
          {!task && !common && start?.last?.reason !== 'nothing_to_do' && (
            <span className="sub">{t('acNothingToStart')}</span>
          )}
          {/* A task can be written before the agents can start. */}
          {!task && write && (
            <Button
              icon="plus"
              aria-label={t('naNewFor', { agent: displayName(t, agent) })}
              onClick={() => write(agent.agentId)}
            >
              {t('naNew')}
            </Button>
          )}
        </>
      )}
    </span>
  )
}

function ActionsCell({ agent, show }: { agent: AgentRow; show: (open: Open) => void }) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('state-' + agent.agentId)
  const paused = agent.state === 'paused'
  return (
    <span className="stack compact">
      <span className="actions">
        {/* A used up budget offers its change in the same row, going on by hand has no effect. */}
        {!(paused && agent.pausedBy === 'budget') && (
          <Button
            className="icon-only"
            icon={paused ? 'play' : 'clock'}
            aria-label={t(paused ? 'agResume' : 'agPause', { agent: displayName(t, agent) })}
            title={t(paused ? 'agResumeShort' : 'agPauseShort')}
            disabled={command.busy}
            onClick={() =>
              command.run(() =>
                commands.setState(agent.agentId, {
                  state: paused ? 'active' : 'paused',
                  revision: agent.revision,
                }),
              )
            }
          />
        )}
        <Button
          className="icon-only"
          icon="close"
          aria-label={t('agRemoveOf', { agent: displayName(t, agent) })}
          title={t('agRemove')}
          onClick={() => show({ kind: 'remove', agent })}
        />
      </span>
      <CellProblem error={command.error} />
    </span>
  )
}

// The full name of the model and what is new about it. The choice opens in a window.
function ModelCell({
  agent,
  view,
  models,
  disabled,
  show,
}: {
  agent: AgentRow
  view: View
  models: AgentModelsView | undefined
  disabled: boolean
  show: (open: Open) => void
}) {
  const { t } = usePage()
  const line = useModelLine()
  const { model } = agent
  const own = model.policy === 'fixed' ? model.fixedModel : undefined
  const listed = view.models.find((m) => m.provider === own?.provider && m.model === own.model)
  const { name, news, stopped } =
    models && (!own || own.provider === 'crawlfoundry')
      ? line(models, model, agent.type === 'strategist')
      : { name: own ? (listed?.label ?? own.model) : t('agAuto') }
  return (
    <Button className="ac-model" disabled={disabled} onClick={() => show({ kind: 'model', agent })}>
      <span className="am-line">
        <span className="sr">{t('agModelOf', { agent: displayName(t, agent) })}: </span>
        <span>{name}</span>
        {news && (
          <span className="sub" data-tone={stopped ? 'bad' : undefined}>
            {news}
          </span>
        )}
      </span>
    </Button>
  )
}

// Narrow screens show every agent as a block without the head of the table (agents.css),
// so each cell carries the name of its column.
function named(columns: Column<AgentRow>[]): Column<AgentRow>[] {
  return columns.map((column) =>
    column.id === 'agent' || column.id === 'actions'
      ? column
      : {
          ...column,
          display: (agent) => (
            <>
              <span className="ac-cell-name sub">{column.title}</span>
              {column.display(agent)}
            </>
          ),
        },
  )
}

// The list of the installation. An own computer brings its own models.
function useTeamModels(view: View | undefined) {
  const own = !!view && view.environment.kind !== 'crawlfoundry'
  const { data, isLoading } = useAgentModels(!!view && !own)
  return { models: own ? undefined : (data?.models ?? undefined), isLoading }
}

// What keeps every agent of this website back, said once above the table.
function useCommonState(agents: AgentRow[], starts: AgentStart[]): AgentState | undefined {
  const { state } = useAgentState()
  // Every agent has a budget of its own, so its row says when that is used up.
  if (state?.reason === 'agent_budget') return undefined
  if (state) return agents.length > 1 || !state.agentId ? state : undefined
  const reasons = new Set(starts.map((start) => start.reason ?? undefined))
  const [reason] = reasons
  const shared = reasons.size === 1 && agents.length > 1 && agents.every((agent) => !single(agent))
  return shared && reason && reason !== 'off' ? { reason } : undefined
}

function Table({
  view,
  next,
  show,
  write,
}: {
  view: View
  next: NextTask
  show: (open: Open) => void
  write: Write
}) {
  const { models, isLoading } = useTeamModels(view)
  const { t, locale, site } = usePage()
  const agents = view.agents.filter((agent) => agent.state !== 'removed')
  const schedule = useAgentSchedule(view.canManage).data
  const starts = schedule?.starts.filter((row) => row.workspaceId === site.workspaceId) ?? []
  const common = useCommonState(agents, starts)
  return (
    <Panel
      className="ac-agents-table"
      title={t('acAgents')}
      tools={
        view.canManage && (
          <div className="actions">
            <ScheduleButton />
            <AddAgentButton view={view} />
          </div>
        )
      }
    >
      {common && (
        <div className="aw-common">
          <AgentStateNotice state={common} primary />
        </div>
      )}
      <DataTable
        caption={t('acAgents')}
        rows={agents}
        identify={(agent) => agent.agentId}
        empty={null}
        columns={named([
          {
            id: 'agent',
            title: t('agAgent'),
            mobile: true,
            display: (agent) => (
              <span className="ac-agent" data-paused={agent.state === 'paused' || undefined}>
                <span className="ac-mark agent" aria-hidden="true">
                  {initials(displayName(t, agent))}
                </span>
                <span className="cell-label">
                  <strong>{displayName(t, agent)}</strong>
                  <span className="sub">
                    {agent.type === 'custom' ? agent.instructions : t(agentRole[agent.type])}
                  </span>
                </span>
              </span>
            ),
          },
          {
            id: 'rights',
            title: t('agCanDo'),
            display: (agent) => (
              <span className="ac-right">
                <RightsDots level={rightOf(agent)} />
                {t(rightLabel[rightOf(agent)][0])}
              </span>
            ),
          },
          {
            id: 'pace',
            title: t('agHowOften'),
            mobile: true,
            display: (agent) => <PaceCell agent={agent} view={view} />,
          },
          {
            id: 'model',
            title: t('agModel'),
            display: (agent) => (
              <ModelCell
                agent={agent}
                view={view}
                models={models}
                disabled={!view.canManage || isLoading}
                show={show}
              />
            ),
          },
          {
            id: 'budget',
            title: t('agBudget'),
            display: (agent) =>
              view.canManage ? (
                <Button
                  variant="row"
                  className="ac-budget-button"
                  onClick={() => show({ kind: 'budget', agent })}
                >
                  <span className="sr">{t('agBudgetOf', { agent: displayName(t, agent) })}: </span>
                  <Budget agent={agent} />
                </Button>
              ) : (
                <Budget agent={agent} />
              ),
          },
          {
            id: 'next',
            title: t('agNextStart'),
            mobile: true,
            display: (agent) => (
              <NextCell
                agent={agent}
                start={starts.find((row) => row.agentId === agent.agentId)}
                source={schedule?.source ?? null}
                common={common}
                next={next}
                show={show}
                write={write}
              />
            ),
          },
          ...(view.canManage
            ? [
                {
                  id: 'actions',
                  title: t('agActions'),
                  display: (agent: AgentRow) => <ActionsCell agent={agent} show={show} />,
                },
              ]
            : []),
        ])}
      />
      {models && (
        <div className="as-needed">
          <ModelsNeeded
            view={models}
            selection={models.selection}
            team={agents.map((agent) => ({
              id: agent.agentId,
              name: displayName(t, agent),
              model: agent.model,
            }))}
          />
        </div>
      )}
      <p className="data-summary sub">
        {t('agFoot', { count: agents.length })}
        {models?.checkedAt && (
          <>
            {' · '}
            <span data-tone={models.stale ? 'warn' : undefined}>
              {t('amListFrom', { date: displayDate(models.checkedAt, locale) })}
            </span>
          </>
        )}
      </p>
    </Panel>
  )
}

export function AgentsView({ next, write }: { next: NextTask; write: Write }) {
  const { t, site, openSite } = usePage()
  const query = useAgents()
  const [open, show] = useState<Open>()
  const view = query.data?.view ?? undefined
  const agents = view?.agents.filter((agent) => agent.state !== 'removed') ?? []
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  if (!view || !agents.length)
    return (
      <EmptyState
        state={query.isPending ? 'running' : query.isError ? 'failed' : 'start'}
        title={query.isError ? failure.title : t(query.isPending ? 'loading' : 'agNoTeam')}
        {...(query.isError && { fine: failure.fine, reference: failure.reference })}
        action={
          query.isError
            ? failure.action
            : query.isSuccess &&
              view?.canManage && (
                <Button
                  variant="primary"
                  icon="bot"
                  onClick={() => openSite(site, '/action', { action: 'einrichtung' })}
                >
                  {t('agSetUp')}
                </Button>
              )
        }
        backdrop={
          <>
            <GhostTable
              label={t('acAgents')}
              columns={[
                t('agAgent'),
                t('agCanDo'),
                t('agHowOften'),
                t('agModel'),
                t('agBudget'),
                t('agNextStart'),
              ]}
              rows={6}
            />
            <GhostGrid columns="repeat(3, minmax(0, 1fr))">
              <GhostList label={t('agWhere')} rows={2} />
              <GhostList label={t('agTogether')} rows={3} />
              <GhostList label={t('agKnowledge')} rows={2} />
            </GhostGrid>
          </>
        }
      />
    )
  // Another change of the same agent may have been saved while the window was open.
  const edited =
    open?.kind === 'model'
      ? (agents.find((agent) => agent.agentId === open.agent.agentId) ?? open.agent)
      : undefined
  return (
    <div className="stack ac-agents">
      {/* Who can work right now comes first, how they are set up after it. */}
      <Table {...{ view, next, show, write }} />
      <Rights agents={agents} />
      <Cards view={view} show={show} />
      {edited && <ModelWindow agent={edited} close={() => show(undefined)} />}
      {open?.kind === 'budget' && <BudgetDialog agent={open.agent} close={() => show(undefined)} />}
      {open?.kind === 'remove' && <RemoveAgentDialog agent={open.agent} close={() => show(undefined)} />}
      {open?.kind === 'start' && <StartNow {...open.task} close={() => show(undefined)} />}
      {open?.kind === 'knowledge' && <KnowledgeBasics close={() => show(undefined)} />}
    </div>
  )
}
