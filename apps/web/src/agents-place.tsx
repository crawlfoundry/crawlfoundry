import './agents.css'
import type { AgentsView, Environment } from '@crawlfoundry/contracts/agents'
import { Button, ChoiceCard, Notice } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useAgents, useReadiness, type Readiness } from './action-api.ts'
import { ComputerProblem, useComputer } from './agent-computer.tsx'
import { environmentLabel } from './agents-labels.ts'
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

type Block = 'computer' | 'unconnected' | 'device' | 'released' | 'connect' | 'service' | 'model'
export const blockText = {
  computer: ['agBlockComputer', 'agBlockComputerHint', 'agStateOperator'],
  unconnected: ['agBlockUnconnected', 'agBlockUnconnectedHint', 'pcMissing'],
  device: ['agBlockDevice', 'agBlockUnconnectedHint', 'agStateDevice'],
  released: ['agBlockReleased', 'agBlockReleasedHint', 'agStateLocked'],
  connect: ['agBlockConnect', 'agBlockOperator', 'agStateConnect'],
  service: ['agBlockService', 'agBlockOperator', 'agStateService'],
  model: ['agBlockModel', 'agBlockOperator', 'agStateModel'],
} as const satisfies Record<Block, [Label, Label, Label]>
function blockOf(code: string): Block {
  if (code === 'not_released') return 'released'
  if (code.startsWith('service_')) return 'service'
  if (code === 'device_never') return 'computer'
  if (code.startsWith('device_')) return 'device'
  return code.startsWith('key_') || code === 'operator_only' ? 'model' : 'connect'
}

type OwnComputer = ReturnType<typeof useComputer>
// Why the team cannot start at a place yet. Undefined means nothing known stands
// in the way. A server without the readiness route only tells about its models.
export function placeBlock(
  view: AgentsView,
  place: Environment,
  readiness: Readiness | null | undefined,
  own?: OwnComputer,
): Block | undefined {
  // The computer reports its own state. Without that route it cannot connect.
  if (place === 'own_computer' && own && (own.pending || own.computer)) {
    if (own.ready) return undefined
    return own.computer?.computer ? 'device' : 'unconnected'
  }
  if (readiness) {
    const same = readiness.place.kind === place
    const codes = [
      ...(place === 'crawlfoundry'
        ? (readiness.source.options.find((option) => option.kind === readiness.source.kind)?.blockedBy ??
          [])
        : []),
      ...(same ? readiness.place.blockedBy : []),
    ]
    if (codes[0]) return blockOf(codes[0])
    return same || place === 'crawlfoundry' ? undefined : 'computer'
  }
  if (place === 'own_computer') return 'computer'
  // The models of our own agents are only known while the team works there.
  if (place === 'crawlfoundry' && view.environment.kind === place)
    return view.models.some((model) => model.available)
      ? undefined
      : view.channel === 'cloud'
        ? 'released'
        : 'model'
  return undefined
}

// Why this team cannot start, if the server says so.
export function useBlock() {
  const view = useAgents().data?.view
  const readiness = useReadiness(!!view)
  const own = useComputer(view?.environment.kind === 'own_computer')
  const block = view && placeBlock(view, view.environment.kind, readiness.data?.readiness, own)
  return { block, checking: readiness.isLoading }
}

export function PlaceProblem({ block }: { block: Block }) {
  const { t, data, go } = usePage()
  const operator = !!data.directory?.operator
  // The first step offers to connect it, and the computer names its own problem.
  if (block === 'unconnected') return null
  if (block === 'device') return <ComputerProblem />
  const setUp = operator && (block === 'model' || block === 'connect')
  const [title, hint] = blockText[block]
  return (
    <div className="panel as-problem">
      <Notice
        icon={block === 'service' ? 'warning' : 'shield'}
        tone="amber"
        title={t(title)}
        description={
          t(hint === 'agBlockOperator' && operator ? 'agBlockYou' : hint) + ' ' + t('agBlockSave')
        }
        action={
          setUp && (
            <Button icon="plug" onClick={() => go('/betreiber')}>
              {t('agOpenProviders')}
            </Button>
          )
        }
      />
    </div>
  )
}

export function PlaceSummary({
  place,
  block,
  status,
}: {
  place: Environment
  block: Block | undefined
  // What the own computer reports.
  status?: string
}) {
  const { t } = usePage()
  return (
    <span className="as-both">
      {t(environmentLabel[place][0])}
      {block && <span className="ac-state warn">{status ?? t(blockText[block][2])}</span>}
    </span>
  )
}
