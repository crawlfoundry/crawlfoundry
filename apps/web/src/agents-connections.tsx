import './connections.css'
import { useState, type ReactNode } from 'react'
import type { AgentsView, ModelProvider } from '@crawlfoundry/contracts/agents'
import { Button, Icon, Loading, Panel, type SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useAgents, useBasics } from './action-api.ts'
import { AgentProblem } from './agent-problem.tsx'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { environmentLabel } from './agents-labels.ts'
import { KnowledgeBasics } from './knowledge-basics.tsx'
import type { Label } from './messages.ts'

// Own AI plans arrive in phase C. Until then the cloud names what is coming.
// A self-hosted installation connects them like any other plan, and only a
// plan the server already reports as available shows as connected.
const plans = [
  ['anthropic', 'agClaude', 'Anthropic', 'agComingSoon', 'C'],
  ['openai', 'agChatGpt', 'OpenAI', 'agSelfHostOnly', 'C'],
  ['google', 'agGemini', 'Google', 'agSelfHostOnly', 'G'],
] as const satisfies [Exclude<ModelProvider, 'crawlfoundry'>, Label, string, Label, string][]

// One row of a settings card: mark, name with its detail, state and action.
// Agents and measurement sources share it, so every connection reads alike.
export function ProviderRow({
  mark,
  name,
  by,
  state,
  note,
  tone = 'quiet',
  action,
}: {
  mark: ReactNode
  name: string
  by: string
  state: string
  note?: string | undefined
  tone?: 'good' | 'quiet'
  action?: ReactNode
}) {
  return (
    <li className="ac-provider">
      {mark}
      <span className="cell-label">
        <strong>{name}</strong>
        <span className="sub">{by}</span>
      </span>
      <span className="ac-provider-state">
        <strong data-tone={tone}>{state}</strong>
        {note && <span className="sub">{note}</span>}
      </span>
      {action}
    </li>
  )
}

// The framed sign of a service, the same wherever services are listed.
export const ServiceMark = ({ icon }: { icon: SymbolName }) => (
  <span className="service-mark">
    <Icon name={icon} />
  </span>
)

export function AiPlans({ view }: { view: AgentsView | null | undefined }) {
  const { t } = usePage()
  const connected = (provider: ModelProvider) =>
    !!view?.models.some((model) => model.provider === provider && model.available)
  // Unknown until the view loads. Then only cloud and connect show the labels.
  const hosted = view != null && view.channel !== 'selfhost'
  return (
    <div className="stack compact">
      <ul className="feature-plain">
        <li className="ac-provider ac-provider-default">
          <span className="ac-logo cf" aria-hidden="true">
            F
          </span>
          <span className="cell-label">
            <strong>{t('agOurAgent')}</strong>
            <span className="sub">
              {t(view?.channel === 'selfhost' ? 'agOurAgentOwn' : 'agOurAgentHint')}
            </span>
          </span>
          <span className="ac-provider-state">
            <strong data-tone="quiet">
              {t(view?.models.some((m) => m.available === null) ? 'agAvailabilityUnknown' : 'agDefault')}
            </strong>
          </span>
        </li>
      </ul>
      <h3 className="sub ac-optional">{t('agOptionalPlan')}</h3>
      <ul className="feature-plain ac-providers">
        {plans.map(([provider, name, by, later, letter]) => (
          <ProviderRow
            key={provider}
            mark={
              <span className={'ac-logo ' + provider} aria-hidden="true">
                {letter}
              </span>
            }
            name={t('agPlanOf', { name: t(name) })}
            by={by}
            state={t(connected(provider) ? 'agConnected' : hosted ? later : 'agNoPlan')}
            tone={connected(provider) ? 'good' : 'quiet'}
          />
        ))}
      </ul>
    </div>
  )
}

// Settings → Connections: the AI of the agents and where they work.
export function AgentConnections() {
  const { t, site, openSite } = usePage()
  const agents = useAgents()
  const basics = useBasics()
  const [dialog, show] = useState<'knowledge'>()
  const view = agents.data?.view
  const team = view?.agents.filter((agent) => agent.state !== 'removed').length ?? 0
  const active = view?.agents.filter((agent) => agent.state === 'active').length ?? 0
  const { state, checking } = useAgentState()
  const topics = basics.data?.basics?.topics
  const rules = topics?.reduce((sum, topic) => sum + topic.ruleCount, 0) ?? 0
  return (
    <div className="ac-connections">
      <Panel
        title={
          <>
            {t('agAiForAgents')} <span className="sub">{t('agAiForAgentsHint')}</span>
          </>
        }
      >
        <div className="feature-pad">
          {agents.isPending ? <Loading label={t('loading')} /> : <AiPlans view={view} />}
        </div>
      </Panel>
      <Panel
        title={
          <>
            {t('agAgentsAndCode')} <span className="sub">{t('agAgentsAndCodeHint')}</span>
          </>
        }
      >
        <div className="feature-pad stack">
          {agents.isError ? (
            <AgentProblem
              error={agents.error}
              retry={() => void agents.refetch().catch(() => undefined)}
            />
          ) : (
            // The missing team is said by its row.
            state?.reason !== 'no_agent' && <AgentStateNotice state={state} />
          )}
          <ul className="feature-plain ac-providers">
            <ProviderRow
              mark={<ServiceMark icon="shield" />}
              name={t('agEnvironment')}
              by={
                view
                  ? t(environmentLabel[view.environment.kind][0]) +
                    ' · ' +
                    t('agAllShare', { count: team })
                  : agents.isSuccess
                    ? t('agNotSetUp')
                    : '–'
              }
              state={
                checking || agents.isError
                  ? '–'
                  : t(!team ? 'agNotSetUp' : state ? 'awHeld' : active ? 'awReady' : 'agPaused')
              }
              tone={team && active && !state && !checking && !agents.isError ? 'good' : 'quiet'}
              action={
                view?.canManage ? (
                  <Button onClick={() => openSite(site, '/action', { action: 'einrichtung' })}>
                    {t('agChange')}
                  </Button>
                ) : (
                  agents.isSuccess &&
                  !view && (
                    <Button onClick={() => openSite(site, '/action', { action: 'einrichtung' })}>
                      {t('agSetUp')}
                    </Button>
                  )
                )
              }
            />
            <ProviderRow
              mark={<ServiceMark icon="team" />}
              name={t('agTeamwork')}
              by={t('agTeamworkHint')}
              state={agents.isSuccess ? t(active ? 'agOn' : 'agOff') : '–'}
              tone={active ? 'good' : 'quiet'}
              action={
                <Button onClick={() => openSite(site, '/action', { action: 'agenten' })}>
                  {t('acAgents')}
                </Button>
              }
            />
            <ProviderRow
              mark={<ServiceMark icon="book" />}
              name={t('agKnowledge')}
              by={
                topics
                  ? t('agKnowledgeCount', { topics: topics.length, rules })
                  : t('agKnowledgeMissing')
              }
              state={t(topics ? 'agActive' : 'agOff')}
              tone={topics ? 'good' : 'quiet'}
              action={topics && <Button onClick={() => show('knowledge')}>{t('agOpen')}</Button>}
            />
          </ul>
        </div>
      </Panel>
      {dialog === 'knowledge' && <KnowledgeBasics close={() => show(undefined)} />}
    </div>
  )
}
