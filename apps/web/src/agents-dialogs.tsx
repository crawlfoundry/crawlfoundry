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
import { Button, ChoiceCard, Dialog, Field, Notice, TextArea } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { OwnLimit } from './team-spending-request.tsx'
import { usePage, useSessionPage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { Missing, useAgentCommands } from './action-api.ts'
import { newAgent, type NewAgent } from './agents-draft.ts'
import { agentName, agentRole, euro, providerLabel, rightLabel, rights } from './agents-labels.ts'
import { useBinned } from './trash-api.ts'

export function AgentProblem({ error }: { error: unknown }) {
  const { t } = useSessionPage()
  if (error === undefined) return null
  return (
    <OwnLimit error={error}>
      <Notice
        tone={error instanceof Missing ? 'amber' : 'red'}
        alert
        title={t(error instanceof Missing ? 'acNotReady' : errorLabel(error))}
      />
    </OwnLimit>
  )
}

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

export function displayName(t: ReturnType<typeof usePage>['t'], agent: Pick<AgentRow, 'name' | 'type'>) {
  return agent.name ?? t(agentName[agent.type])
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
  const cents = Math.round(Number(value.trim().replace(',', '.')) * 100)
  return value.trim() !== '' && Number.isFinite(cents) && cents >= 0 && cents <= agentLimits.budgetCents
    ? cents
    : null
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
  const fixed = view.models.find((model) => model.available)
  // The strategist needs one fixed model. It takes the first available one.
  const model: ModelPolicy | undefined =
    type === 'strategist'
      ? fixed && {
          policy: 'fixed',
          fixedModel: {
            provider: fixed.provider,
            model: fixed.model,
            ...(fixed.connectionId ? { connectionId: fixed.connectionId } : {}),
          },
        }
      : { policy: 'auto' }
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
  return (
    <Dialog title={t('agAdd')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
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
          if (!model || cents === null) return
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
        }}
      >
        <p className="sub">{t('agAddHint')}</p>
        {standard.length > 0 && (
          <fieldset className="ac-catalog">
            <legend>{t('agStandard')}</legend>
            {standard.map(option)}
          </fieldset>
        )}
        <fieldset className="ac-catalog">
          <legend>{t('agSpecialists')}</legend>
          {specialists.map(option)}
        </fieldset>
        <fieldset className="ac-catalog">
          <legend>{t('agOwn')}</legend>
          {option('custom')}
        </fieldset>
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
        {type && (
          <TextArea
            label={t('agInstructions')}
            value={instructions}
            change={write}
            rows={2}
            maxLength={agentLimits.instructions}
            placeholder={t('agInstructionsHint')}
          />
        )}
        {type && !add && <BudgetField value={budget} change={setBudget} />}
        {type === 'strategist' && !add && !fixed && <Notice tone="amber" title={t('agNeedsModel')} />}
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button
            type="submit"
            variant="primary"
            icon="plus"
            disabled={!valid || (!add && !model) || command.busy}
          >
            {t('agAdd')}
          </Button>
        </Actions>
      </form>
    </Dialog>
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
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('model-' + agent.agentId)
  const current =
    agent.model.policy === 'auto'
      ? 'auto'
      : agent.model.fixedModel.provider + '/' + agent.model.fixedModel.model
  const [value, choose] = useState(current)
  const strategist = agent.type === 'strategist'
  const save = () => {
    const picked = view.models.find((model) => model.provider + '/' + model.model === value)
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
        <p className="sub">{t(strategist ? 'agModelStrategist' : 'agModelHint')}</p>
        <fieldset className="ac-models">
          <legend className="sr">{t('agModel')}</legend>
          {!strategist && (
            <ChoiceCard
              name="model"
              title={t('agAutoRecommended')}
              description={t('agAutoHint')}
              checked={value === 'auto'}
              change={() => choose('auto')}
            />
          )}
          {view.models.map((model) =>
            model.available ? (
              <ChoiceCard
                key={model.provider + model.model}
                name="model"
                title={model.label}
                description={t(providerLabel[model.provider])}
                checked={value === model.provider + '/' + model.model}
                change={() => choose(model.provider + '/' + model.model)}
              />
            ) : (
              <div key={model.provider + model.model} className="choice-card off" aria-disabled="true">
                <span className="choice-card-text">
                  <strong>{model.label}</strong>
                  <span className="sub">{t('agNotConnected')}</span>
                </span>
              </div>
            ),
          )}
        </fieldset>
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
  const cents = Math.round(Number(value.trim().replace(',', '.')) * 100)
  const valid =
    value.trim() !== '' && Number.isFinite(cents) && cents >= 0 && cents <= agentLimits.budgetCents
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
