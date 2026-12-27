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
import { AgentModelSelect, ModelsNeeded, resolveModel } from './agent-models.tsx'
import {
  Button,
  DataTable,
  EmptyState,
  GhostGrid,
  GhostList,
  GhostTable,
  Icon,
  Notice,
  Panel,
  Select,
  Share,
  type Column,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useReadFailure } from './action-failure.tsx'
import { useCommand } from './evidence.tsx'
import { Missing, useAgentCommands, useAgentModels, useAgents, useBasics } from './action-api.ts'
import {
  AddAgent,
  BudgetDialog,
  configureOf,
  displayName,
  ModelDialog,
  RemoveAgentDialog,
  RightsDots,
  rightOf,
} from './agents-dialogs.tsx'
import {
  agentRole,
  environmentLabel,
  initials,
  paceLabel,
  providerLabel,
  rightLabel,
  rightLevels,
  when,
} from './agents-labels.ts'
import { ScheduleButton } from './agents-schedule.tsx'
import { StartNow } from './task-dialogs.tsx'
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
            {providers.length ? providers.join(' + ') : t('agOurAgent')} · {t(hint)}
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
  return (
    <span className="ac-state bad" role="alert">
      <Icon name="warning" />
      {t(error instanceof Missing ? 'acNotReady' : errorLabel(error))}
    </span>
  )
}

function PaceCell({ agent, view }: { agent: AgentRow; view: View }) {
  const { t } = usePage()
  const { command, change } = useAgentChange(agent)
  if (agent.stopping) return <span className="sub">{t('agStopping')}</span>
  if (agent.state === 'paused') return <span className="sub">{t('agPaused')}</span>
  if (!view.canManage) return <>{t(paceLabel[agent.pace])}</>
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

// Starts the next open task this agent would take. The dialog names its cost first.
function StartCell({
  agent,
  next,
  show,
}: {
  agent: AgentRow
  next: NextTask
  show: (open: Open) => void
}) {
  const { t, site } = usePage()
  const task = next(agent)
  if (!site.canStart) return null
  return (
    <Button
      icon="play"
      aria-label={t('agStartOf', { agent: displayName(t, agent) })}
      title={task ? task.title : t('acNothingToStart')}
      disabled={!task || agent.state === 'paused'}
      onClick={() => task && show({ kind: 'start', task })}
    >
      {t('agStart')}
    </Button>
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

// A model outside the selection of the team is offered in the setup only.
function ModelCell({
  agent,
  models,
  disabled,
}: {
  agent: AgentRow
  models: AgentModelsView
  disabled: boolean
}) {
  const { t } = usePage()
  const { command, change } = useAgentChange(agent)
  return (
    <span className="stack compact as-model">
      <AgentModelSelect
        view={models}
        selection={models.selection}
        agent={displayName(t, agent)}
        value={agent.model}
        disabled={disabled || command.busy}
        change={(next) => change({ model: resolveModel(models.selection, next) })}
      />
      <CellProblem error={command.error} />
    </span>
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

function Table({ view, next, show }: { view: View; next: NextTask; show: (open: Open) => void }) {
  const list = useAgentModels().data
  const models = list?.models
  const { t, locale, data, go } = usePage()
  // Without a tested list only the built-in models are on offer.
  const outdated =
    models === null && view.environment.kind === 'crawlfoundry' && !!data.directory?.operator
  const agents = view.agents.filter((agent) => agent.state !== 'removed')
  return (
    <Panel
      className="ac-agents-table"
      title={t('acAgents')}
      tools={
        view.canManage && (
          <>
            <ScheduleButton view={view} />
            <AddAgentButton view={view} />
          </>
        )
      }
    >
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
            display: (agent) =>
              models && view.environment.kind === 'crawlfoundry' ? (
                <ModelCell agent={agent} models={models} disabled={!view.canManage} />
              ) : (
                <Button
                  className="ac-model"
                  icon={agent.model.policy === 'auto' ? 'plus' : 'bot'}
                  disabled={!view.canManage}
                  onClick={() => show({ kind: 'model', agent })}
                >
                  {agent.model.policy === 'auto'
                    ? t('agAuto')
                    : (view.models.find(
                        (m) =>
                          agent.model.policy === 'fixed' &&
                          m.provider === agent.model.fixedModel.provider &&
                          m.model === agent.model.fixedModel.model,
                      )?.label ?? agent.model.fixedModel.model)}
                </Button>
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
              <span className="cell-label ac-next-start">
                <strong data-tone={agent.pausedBy === 'budget' ? 'warn' : undefined}>
                  {agent.stopping
                    ? t('agStopping')
                    : agent.state === 'paused'
                      ? t(agent.pausedBy === 'budget' ? 'agPausedBudget' : 'agPaused')
                      : agent.nextStartAt
                        ? when(t, locale, agent.nextStartAt)
                        : '—'}
                </strong>
                {agent.lastRunAt && (
                  <span className="sub">
                    {t('agLastRun', { time: when(t, locale, agent.lastRunAt) })}
                  </span>
                )}
                <StartCell agent={agent} next={next} show={show} />
              </span>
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
      {models && view.environment.kind === 'crawlfoundry' && (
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
      {outdated && (
        <div className="as-needed">
          <Notice
            icon="bot"
            title={t('atOlder')}
            description={t('atOlderHint')}
            action={
              <Button icon="play" onClick={() => go('/betreiber', { s: 'providers' })}>
                {t('atStart')}
              </Button>
            }
          />
        </div>
      )}
      <p className="data-summary sub">{t('agFoot', { count: agents.length })}</p>
    </Panel>
  )
}

export function AgentsView({ next }: { next: NextTask }) {
  const { t, site, openSite } = usePage()
  const query = useAgents()
  const [open, show] = useState<Open>()
  const view = query.data?.view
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
            <GhostGrid columns="repeat(3, minmax(0, 1fr))">
              <GhostList label={t('agWhere')} rows={2} />
              <GhostList label={t('agTogether')} rows={3} />
              <GhostList label={t('agKnowledge')} rows={2} />
            </GhostGrid>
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
          </>
        }
      />
    )
  return (
    <div className="stack ac-agents">
      <Cards view={view} show={show} />
      <Rights agents={agents} />
      <Table view={view} next={next} show={show} />
      {open?.kind === 'model' && (
        <ModelDialog agent={open.agent} view={view} close={() => show(undefined)} />
      )}
      {open?.kind === 'budget' && <BudgetDialog agent={open.agent} close={() => show(undefined)} />}
      {open?.kind === 'remove' && <RemoveAgentDialog agent={open.agent} close={() => show(undefined)} />}
      {open?.kind === 'start' && <StartNow {...open.task} close={() => show(undefined)} />}
      {open?.kind === 'knowledge' && <KnowledgeBasics close={() => show(undefined)} />}
    </div>
  )
}
