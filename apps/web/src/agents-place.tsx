import './agents.css'
import type { AgentsView, Environment } from '@crawlfoundry/contracts/agents'
import { ChoiceCard } from '@crawlfoundry/ui'
import { AgentStateNotice, useStateView, type StateActions } from './agent-state.tsx'
import type { AgentState } from './agent-reasons.ts'
import { environmentLabel } from './agents-labels.ts'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

// The one question: where the team works. An own server stays only where it was
// already chosen, because there the team works on the server of the installation.
export function PlaceChoice({
  view,
  value,
  change,
}: {
  view: AgentsView
  value: Environment
  change: (value: Environment) => void
}) {
  const { t } = usePage()
  const options: Environment[] = ['crawlfoundry', 'own_computer']
  if (view.environment.kind === 'own_server') options.push('own_server')
  const hint = {
    crawlfoundry: view.channel === 'cloud' ? 'agPlaceCloud' : 'agPlaceInstallation',
    own_computer: 'agPlaceComputer',
    own_server: 'agEnvServerHint',
  } as const satisfies Record<Environment, Label>
  return (
    <fieldset className="as-two">
      <legend className="sr">{t('agWhere')}</legend>
      {options.map((option) => (
        <ChoiceCard
          key={option}
          name="environment"
          icon={environmentLabel[option][2]}
          title={t(environmentLabel[option][0])}
          description={t(hint[option])}
          checked={value === option}
          change={() => change(option)}
        />
      ))}
    </fieldset>
  )
}

// What keeps the team from starting at the chosen place. It can be saved all the same.
export function PlaceProblem({ state, act }: { state: AgentState; act: StateActions }) {
  const { t } = usePage()
  // The first step offers to connect it.
  if (state.reason === 'device_never') return null
  return (
    <div className="panel as-problem">
      <AgentStateNotice state={state} act={act} alert={state.reason.startsWith('device_')}>
        {t('agBlockSave')}
      </AgentStateNotice>
    </div>
  )
}

export function PlaceSummary({ place, state }: { place: Environment; state: AgentState | undefined }) {
  const { t } = usePage()
  const view = useStateView(state)
  return (
    <span className="as-both">
      {t(environmentLabel[place][0])}
      {view && <span className="ac-state warn">{view.title}</span>}
    </span>
  )
}
