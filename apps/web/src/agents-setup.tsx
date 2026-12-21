import { useState } from 'react'
import { agentCatalog, AgentType, type AgentId, type Environment } from '@crawlfoundry/contracts/agents'
import { Button, Check, Icon, PageHeader, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { useAgentCommands, useAgents } from './action-api.ts'
import { AiPlans } from './agents-connections.tsx'
import {
  AgentProblem,
  BudgetField,
  budgetCents,
  EnvironmentChoice,
  environmentLabel,
  useBudgetInput,
} from './agents-dialogs.tsx'
import { agentName, agentRole } from './agents-labels.ts'
import type { Label } from './messages.ts'

const steps = [
  ['agWhere', 'agStepWhere'],
  ['agConnectAi', 'agStepAi'],
  ['agYourTeam', 'agStepTeam'],
] as const satisfies [Label, Label][]
const standard = AgentType.options.filter((type) => agentCatalog[type].standard)

// Three steps: where the agents work, which AI they use and who is in the team.
// GitHub joins as a step once agents may change code (phase B).
export function AgentSetup() {
  const { t, site, openSite } = usePage()
  const agents = useAgents()
  const commands = useAgentCommands()
  const command = useCommand('agent-setup')
  const view = agents.data?.view
  const [step, setStep] = useState(0)
  const [budget, setBudget] = useBudgetInput()
  const cents = budgetCents(budget)
  const [kind, setKind] = useState<Environment>()
  const environment = kind ?? view?.environment.kind ?? 'crawlfoundry'
  const existing = new Set(view?.agents.filter((a) => a.state !== 'removed').map((a) => a.type))
  const [team, setTeam] = useState<Set<AgentType>>(() => new Set(standard))
  const picked = standard.filter((type) => team.has(type) && !existing.has(type))
  const fixed = view?.models.find((model) => model.available)
  const back = () => openSite(site, '/action', { action: 'agenten' })
  async function start() {
    if (view && environment !== view.environment.kind)
      await commands.environment({ kind: environment, revision: view.environment.revision })
    for (const type of picked) {
      // The strategist needs a fixed model. Without one it joins later.
      if (type === 'strategist' && !fixed) continue
      await commands.configure({
        agentId: crypto.randomUUID() as AgentId,
        type,
        workspaceId: null,
        name: null,
        instructions: '',
        workTypes: [],
        pace: type === 'strategist' || type === 'reviewer' ? 'weekly' : 'daily',
        state: 'active',
        budgetCents: cents ?? 0,
        model:
          type === 'strategist' && fixed
            ? {
                policy: 'fixed',
                fixedModel: {
                  provider: fixed.provider,
                  model: fixed.model,
                  ...(fixed.connectionId ? { connectionId: fixed.connectionId } : {}),
                },
              }
            : { policy: 'auto' },
      })
    }
  }
  const summary = [
    t(environmentLabel[environment][0]),
    t('agOurAgent'),
    t('agTeamCount', { count: picked.length + existing.size }),
  ]
  return (
    <div className="stack ac-center ac-setup">
      <PageHeader
        lead={
          <Button
            icon="left"
            variant="ghost"
            className="icon-only"
            aria-label={t('acAgents')}
            title={t('acAgents')}
            onClick={back}
          />
        }
        title={t('agSetUpTitle')}
        actions={
          step === steps.length - 1 &&
          site.canStart && (
            <Button
              variant="primary"
              icon="check"
              disabled={
                command.busy ||
                (!picked.length && environment === view?.environment.kind) ||
                (picked.length > 0 && cents === null)
              }
              onClick={() => command.run(start, back)}
            >
              {t('agStart')}
            </Button>
          )
        }
      />
      <ol className="panel ac-steps-bar">
        {steps.map(([label], i) => (
          <li key={label} data-step={i < step ? 'done' : i === step ? 'current' : 'next'}>
            <Button
              variant="row"
              onClick={() => setStep(i)}
              aria-current={i === step ? 'step' : undefined}
            >
              <span className="ac-dot" aria-hidden="true">
                {i < step ? <Icon name="check" /> : i + 1}
              </span>
              <span className="cell-label">
                <strong>{t(label)}</strong>
                <span className="sub">{summary[i]}</span>
              </span>
            </Button>
          </li>
        ))}
      </ol>
      <Panel
        className="ac-step"
        title={
          <>
            <span className="ac-step-number">{step + 1}</span> {t(steps[step]![0])}{' '}
            <span className="sub">{t('agStepOf', { step: step + 1, total: steps.length })}</span>
          </>
        }
      >
        <div className="feature-pad stack">
          <p className="sub">{t(steps[step]![1])}</p>
          {step === 0 ? (
            <EnvironmentChoice value={environment} change={setKind} />
          ) : step === 1 ? (
            <AiPlans view={view} />
          ) : (
            <fieldset className="ac-team">
              <legend className="sr">{t('agYourTeam')}</legend>
              {standard.map((type) => (
                <div key={type} className="ac-team-row">
                  <Check
                    label={t(agentName[type])}
                    checked={existing.has(type) || team.has(type)}
                    disabled={existing.has(type)}
                    change={(on) =>
                      setTeam((current) => {
                        const next = new Set(current)
                        if (on) next.add(type)
                        else next.delete(type)
                        return next
                      })
                    }
                  />
                  <span className="sub">{existing.has(type) ? t('agInTeam') : t(agentRole[type])}</span>
                </div>
              ))}
              {team.has('strategist') && !existing.has('strategist') && !fixed && (
                <p className="sub">{t('agStrategistLater')}</p>
              )}
              {picked.length > 0 && <BudgetField value={budget} change={setBudget} />}
            </fieldset>
          )}
          <AgentProblem error={command.error} />
        </div>
        <footer className="ac-step-foot">
          <Button icon="left" disabled={step === 0} onClick={() => setStep(step - 1)}>
            {t('back')}
          </Button>
          {step < steps.length - 1 ? (
            <Button icon="right" onClick={() => setStep(step + 1)}>
              {t('next')}
            </Button>
          ) : (
            <span className="sub">{t('agSameInSettings')}</span>
          )}
        </footer>
      </Panel>
    </div>
  )
}
