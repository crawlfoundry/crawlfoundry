import { useState, type ReactNode } from 'react'
import {
  agentCatalog,
  agentLimits,
  AgentType,
  Environment,
  type AgentId,
  type AgentRow,
  type AgentsView,
  type ConfigureAgent,
  type ModelPolicy,
} from '@crawlfoundry/contracts/agents'
import { Button, ChoiceCard, Dialog, Field, Notice, TextArea } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { suggestedBudgetCents } from './action-data.ts'
import { Missing, useAgentCommands } from './action-api.ts'
import { agentName, agentRole, euro, providerLabel, rightLabel, rights } from './agents-labels.ts'
import type { Label } from './messages.ts'

export function AgentProblem({ error }: { error: unknown }) {
  const { t } = usePage()
  if (error === undefined) return null
  return (
    <Notice
      tone={error instanceof Missing ? 'amber' : 'red'}
      alert
      title={t(error instanceof Missing ? 'acNotReady' : errorLabel(error))}
    />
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
export function useBudgetInput(cents = suggestedBudgetCents) {
  return useState(cents === null ? '' : String(cents / 100))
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

export function AddAgent({ view, close }: { view: AgentsView; close: () => void }) {
  const { t } = usePage()
  const [budget, setBudget] = useBudgetInput()
  const cents = budgetCents(budget)
  const commands = useAgentCommands()
  const command = useCommand('add-agent')
  const [type, choose] = useState<AgentType>()
  const [name, setName] = useState('')
  const [instructions, write] = useState('')
  const taken = new Set(
    view.agents.filter((a) => a.state !== 'removed' && a.type !== 'custom').map((a) => a.type),
  )
  const standard = AgentType.options.filter((option) => agentCatalog[option].standard)
  const specialists = AgentType.options.filter(
    (option) => !agentCatalog[option].standard && option !== 'custom',
  )
  const custom = type === 'custom'
  const named = name.trim()
  const valid =
    !!type &&
    cents !== null &&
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
          if (!type || !valid || !model || cents === null) return
          command.run(
            () =>
              commands.configure({
                agentId: crypto.randomUUID() as AgentId,
                type,
                workspaceId: null,
                name: custom ? named : null,
                instructions: instructions.trim(),
                workTypes: [],
                pace: type === 'strategist' || type === 'reviewer' ? 'weekly' : 'daily',
                state: 'active',
                budgetCents: cents,
                model,
              }),
            close,
          )
        }}
      >
        <p className="sub">{t('agAddHint')}</p>
        <fieldset className="ac-catalog">
          <legend>{t('agStandard')}</legend>
          {standard.map(option)}
        </fieldset>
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
        {type && <BudgetField value={budget} change={setBudget} />}
        {type === 'strategist' && !fixed && <Notice tone="amber" title={t('agNeedsModel')} />}
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button
            type="submit"
            variant="primary"
            icon="plus"
            disabled={!valid || !model || command.busy}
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
  return (
    <Dialog
      title={t('agRemoveTitle', { agent: displayName(t, agent) })}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <div className="stack">
        <p>{t('agRemoveText')}</p>
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button
            className="danger"
            icon="trash"
            disabled={command.busy}
            onClick={() =>
              command.run(() => commands.removeAgent(agent.agentId, { revision: agent.revision }), close)
            }
          >
            {t('agRemove')}
          </Button>
        </Actions>
      </div>
    </Dialog>
  )
}

export const environmentLabel = {
  crawlfoundry: ['agEnvCloud', 'agEnvCloudHint', 'shield'],
  own_computer: ['agEnvComputer', 'agEnvComputerHint', 'user'],
  own_server: ['agEnvServer', 'agEnvServerHint', 'plug'],
} as const satisfies Record<Environment, [Label, Label, 'shield' | 'user' | 'plug']>

export function EnvironmentChoice({
  value,
  change,
}: {
  value: Environment
  change: (value: Environment) => void
}) {
  const { t } = usePage()
  return (
    <fieldset className="ac-catalog">
      <legend className="sr">{t('agWhere')}</legend>
      {Environment.options.map((option) => (
        <ChoiceCard
          key={option}
          name="environment"
          icon={environmentLabel[option][2]}
          title={t(environmentLabel[option][0])}
          description={t(environmentLabel[option][1])}
          checked={value === option}
          change={() => change(option)}
        />
      ))}
    </fieldset>
  )
}

export function EnvironmentDialog({ view, close }: { view: AgentsView; close: () => void }) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('environment')
  const [kind, choose] = useState(view.environment.kind)
  return (
    <Dialog title={t('agWhere')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack">
        <EnvironmentChoice value={kind} change={choose} />
        <AgentProblem error={command.error} />
        <Actions busy={command.busy} close={close}>
          <Button
            variant="primary"
            icon="check"
            disabled={kind === view.environment.kind || command.busy}
            onClick={() =>
              command.run(
                () => commands.environment({ kind, revision: view.environment.revision }),
                close,
              )
            }
          >
            {t('save')}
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
