import { amountOf } from './order-money-data.ts'
import { useState, type ReactNode } from 'react'
import {
  agentCatalog,
  agentLimits,
  AgentType,
  type AgentRow,
  type AgentsView,
  type ConfigureAgent,
  type ModelPolicy,
} from '@crawlfoundry/contracts/agents'
import { Button, ChoiceCard, Dialog, Field, Notice, StepDialog, TextArea } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { AgentProblem } from './agent-problem.tsx'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { useCommand } from './evidence.tsx'
import { useAgentCommands } from './action-api.ts'
import { newAgent, type NewAgent } from './agents-draft.ts'
import {
  agentName,
  agentRole,
  displayName,
  euro,
  providerLabel,
  rightLabel,
  rights,
} from './agents-labels.ts'
import { Paged } from './paged.tsx'
import { useBinned } from './trash-api.ts'

export function configureOf(agent: AgentRow): ConfigureAgent {
  return {
    agentId: agent.agentId,
    type: agent.type,
    workspaceId: agent.workspaceId,
    name: agent.name,
    instructions: agent.instructions,
    workTypes: agent.workTypes,
    pace: agent.pace,
    state: agent.state === 'active' ? 'active' : 'paused',
    budgetCents: agent.budgetCents,
    model: agent.model,
    revision: agent.revision,
  }
}

function Actions({ busy, close, children }: { busy: boolean; close: () => void; children: ReactNode }) {
  const { t } = usePage()
  return (
    <div className="actions end">
      <Button disabled={busy} onClick={close}>
        {t('cancel')}
      </Button>
      {children}
    </div>
  )
}

// The catalog of the earlier product: five standard agents, specialists and one
// custom agent with its own name. An agent already in the team stays visible.
// The monthly budget in euros as typed. Null while it is not a valid amount.
export function budgetCents(value: string) {
  const cents = amountOf(value)
  return cents != null && cents <= agentLimits.budgetCents ? cents : null
}
export function BudgetField({ value, change }: { value: string; change: (value: string) => void }) {
  const { t, locale } = usePage()
  return (
    <>
      <Field type="text" label={t('agBudgetMonthEuro')} value={value} change={change} />
      {value.trim() !== '' && budgetCents(value) === null && (
        <p className="sub" role="alert">
          {t('agBudgetInvalid', { max: euro(locale, agentLimits.budgetCents) })}
        </p>
      )}
    </>
  )
}

export function AddAgent({
  view,
  close,
  taken: team,
  add,
}: {
  view: AgentsView
  close: () => void
  // The setup collects the agent and saves it later with the whole team.
  taken?: Set<AgentType>
  add?: (agent: NewAgent) => void
}) {
  const { t } = usePage()
  const [budget, setBudget] = useState('')
  const cents = budgetCents(budget)
  const commands = useAgentCommands()
  const command = useCommand('add-agent')
  const [type, choose] = useState<AgentType>()
  const [name, setName] = useState('')
  const [instructions, write] = useState('')
  const taken =
    team ??
    new Set(view.agents.filter((a) => a.state !== 'removed' && a.type !== 'custom').map((a) => a.type))
  // The setup lists its members itself, so it only offers the others.
  const offered = AgentType.options.filter((option) => !add || !taken.has(option))
  const standard = offered.filter((option) => agentCatalog[option].standard)
  const specialists = offered.filter((option) => !agentCatalog[option].standard && option !== 'custom')
  const custom = type === 'custom'
  const named = name.trim()
  const valid =
    !!type &&
    (!!add || cents !== null) &&
    (!custom || (named.length >= agentLimits.nameMin && named.length <= agentLimits.nameMax))
  const model: ModelPolicy = { policy: 'auto' }
  const option = (value: AgentType) => (
    <ChoiceCard
      key={value}
      name="agent-type"
      title={t(agentName[value]) + (taken.has(value) ? ' · ' + t('agInTeam') : '')}
      description={t(agentRole[value])}
      checked={type === value}
      change={() => choose(value)}
    />
  )
  const groups = [
    { title: t('agStandard'), of: standard },
    { title: t('agSpecialists'), of: specialists },
    { title: t('agOwn'), of: ['custom'] as AgentType[] },
  ]
  const choices = groups.flatMap(({ title, of }) => of.map((value) => ({ title, value })))
  function submit() {
    if (!type || !valid) return
    const agent = {
      ...newAgent(type),
      name: custom ? named : null,
      instructions: instructions.trim(),
    }
    if (add) {
      add(agent)
      close()
      return
    }
    if (cents === null) return
    command.run(
      () =>
        commands.configure({
          ...agent,
          workspaceId: null,
          workTypes: [],
          state: 'active',
          budgetCents: cents,
          model,
        }),
      close,
    )
  }
  return (
    <StepDialog
      title={t('agAdd')}
      closeLabel={t('close')}
      close={close}
      busy={command.busy}
      wide
      steps={[
        {
          id: 'type',
          label: t('evStepChoice'),
          ready: !!type,
          content: (
            <>
              <p className="sub">{t('agAddHint')}</p>
              <Paged items={choices} most={10}>
                {(shown) => (
                  <div className="stack compact">
                    {[...Map.groupBy(shown, ({ title }) => title)].map(([title, some]) => (
                      <fieldset key={title} className="ac-catalog">
                        <legend>{title}</legend>
                        {some.map(({ value }) => option(value))}
                      </fieldset>
                    ))}
                  </div>
                )}
              </Paged>
            </>
          ),
        },
        {
          id: 'details',
          label: t('evStepOptions'),
          content: (
            <>
              {type && <strong>{t(agentName[type])}</strong>}
              {custom && (
                <Field
                  type="text"
                  label={t('agName')}
                  value={name}
                  change={setName}
                  minLength={agentLimits.nameMin}
                  maxLength={agentLimits.nameMax}
                  placeholder={t('agNameHint')}
                />
              )}
              <TextArea
                label={t('agInstructions')}
                value={instructions}
                change={write}
                rows={3}
                maxLength={agentLimits.instructions}
                placeholder={t('agInstructionsHint')}
              />
              {!add && <BudgetField value={budget} change={setBudget} />}
              <AgentProblem error={command.error} />
            </>
          ),
        },
      ]}
      finish={{ label: t('agAdd'), icon: 'plus', ready: valid, run: submit }}
    />
  )
}

export function ModelDialog({
  agent,
  view,
  close,
}: {
  agent: AgentRow
  view: AgentsView
  close: () => void
}) {
  const { t, site, openSite } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('model-' + agent.agentId)
  const current =
    agent.model.policy === 'auto'
      ? 'auto'
      : agent.model.fixedModel.provider + '/' + agent.model.fixedModel.model
  const [value, choose] = useState(current)
  const strategist = agent.type === 'strategist'
  const { state } = useAgentState()
  const here = view.environment.kind === 'crawlfoundry'
  if (view.channel === 'selfhost')
    return (
      <Dialog
        title={t('agModelOf', { agent: displayName(t, agent) })}
        closeLabel={t('close')}
        close={close}
      >
        <div className="stack">
          {here ? (
            // Without a list there is nothing to choose from. The state says why.
            <AgentStateNotice state={state ?? { reason: 'catalog_missing' }} />
          ) : (
            <Notice
              tone="blue"
              title={t('amPlace')}
              action={
                <Button onClick={() => openSite(site, '/action', { action: 'einrichtung' })}>
                  {t('agChangeTeam')}
                </Button>
              }
            />
          )}
        </div>
      </Dialog>
    )
  const keyOf = (model: (typeof view.models)[number]) => model.provider + '/' + model.model
  const models = view.models.filter((model) => model.available)
  const save = () => {
    const picked = view.models.find((model) => keyOf(model) === value)
    const policy: ModelPolicy | undefined =
      value === 'auto'
        ? { policy: 'auto' }
        : picked && {
            policy: 'fixed',
            fixedModel: {
              provider: picked.provider,
              model: picked.model,
              ...(picked.connectionId ? { connectionId: picked.connectionId } : {}),
            },
          }
    if (policy) command.run(() => commands.configure({ ...configureOf(agent), model: policy }), close)
  }
  return (
    <Dialog
      title={t('agModelOf', { agent: displayName(t, agent) })}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <div className="stack">
        {!strategist && <p className="sub">{t('agModelHint')}</p>}
        <fieldset className="ac-models">
          <legend className="sr">{t('agModel')}</legend>
          <ChoiceCard
            name="model"
            title={t('agAutoRecommended')}
            description={t(strategist ? 'agModelStrategist' : 'agAutoHint')}
            checked={value === 'auto'}
            change={() => choose('auto')}
          />
          <Paged
            items={models}
            most={5}
            start={Math.max(
              0,
              models.findIndex((model) => keyOf(model) === current),
            )}
          >
            {(shown) => (
              <div className="ac-models">
                {shown.map((model) => (
                  <ChoiceCard
                    key={keyOf(model)}
                    name="model"
                    title={model.label}
                    description={t(providerLabel[model.provider])}
                    checked={value === keyOf(model)}
                    change={() => choose(keyOf(model))}
                  />
                ))}
              </div>
            )}
          </Paged>
        </fieldset>
        {view.models.some((model) => model.available === null) && (
          <p className="sub">{t('agAvailabilityUnknown')}</p>
        )}
        <p className="sub">{t('agModelFoot')}</p>
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button
            variant="primary"
            icon="check"
            disabled={value === current || command.busy}
            onClick={save}
          >
            {t('save')}
          </Button>
        </Actions>
      </div>
    </Dialog>
  )
}

// The only place with euro amounts on the agents page.
export function BudgetDialog({ agent, close }: { agent: AgentRow; close: () => void }) {
  const { t, locale } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('budget-' + agent.agentId)
  const [value, setValue] = useState(String(agent.budgetCents / 100))
  const cents = budgetCents(value)
  const valid = cents !== null
  return (
    <Dialog
      title={t('agBudgetOf', { agent: displayName(t, agent) })}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (cents === null) return
          // A budget pause ends once the new budget leaves room.
          const resume = agent.pausedBy === 'budget' && cents > (agent.monthUsedCents ?? 0)
          command.run(
            () =>
              commands.configure({
                ...configureOf(agent),
                budgetCents: cents,
                ...(resume ? { state: 'active' as const } : {}),
              }),
            close,
          )
        }}
      >
        <p className="sub">{t('agBudgetHint')}</p>
        <BudgetField value={value} change={setValue} />
        {agent.monthUsedCents !== null && (
          <dl className="ac-rows">
            <div>
              <dt>{t('agUsedMonth')}</dt>
              <dd>{euro(locale, agent.monthUsedCents)}</dd>
            </div>
          </dl>
        )}
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button type="submit" variant="primary" icon="check" disabled={!valid || command.busy}>
            {t('save')}
          </Button>
        </Actions>
      </form>
    </Dialog>
  )
}

export function RemoveAgentDialog({ agent, close }: { agent: AgentRow; close: () => void }) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('remove-' + agent.agentId)
  const binned = useBinned()
  return (
    <Dialog
      title={t('agRemoveTitle', { agent: displayName(t, agent) })}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <div className="stack">
        <p>
          {t('agRemoveText')} {agent.workspaceId && t('agRemoveKept')}
        </p>
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button
            className="danger"
            icon="trash"
            disabled={command.busy}
            onClick={() =>
              command.run(
                () => commands.removeAgent(agent.agentId, { revision: agent.revision }),
                () => {
                  // An agent for all websites belongs to no trash.
                  if (agent.workspaceId)
                    binned({
                      kind: 'actions.agent',
                      items: [agent.agentId],
                      name: displayName(t, agent),
                      at: { site: agent.workspaceId },
                    })
                  close()
                },
              )
            }
          >
            {t('agRemove')}
          </Button>
        </Actions>
      </div>
    </Dialog>
  )
}

export function RightsDots({ level }: { level: 'looks' | 'suggests' | 'asks' }) {
  const [, count] = rightLabel[level]
  return (
    <span className="ac-dots" aria-hidden="true">
      {[1, 2, 3].map((i) => (
        <i key={i} data-on={i <= count} />
      ))}
    </span>
  )
}

export function rightOf(agent: Pick<AgentRow, 'role'>) {
  return rights[agent.role]
}
