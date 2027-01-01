import { Suspense, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { AgentRow } from '@crawlfoundry/contracts/agents'
import { Button, Icon, Notice } from '@crawlfoundry/ui'
import { useAgentCommands, useAgents, useReadiness } from './action-api.ts'
import { names, useComputerView } from './agent-computer-api.ts'
import {
  computerReason,
  helperOf,
  reasonOf,
  refusedState,
  slotsTaken,
  stateText,
  type AgentState,
  type Fix,
} from './agent-reasons.ts'
import { displayName, pauseEnd, when } from './agents-labels.ts'
import { errorLabel } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { ProblemReference, useCommand } from './evidence.tsx'
import type { Label } from './messages.ts'
import { SupplierLink } from './provider-link.tsx'
import { TopUpButton } from './top-up.tsx'
import { screenModule } from './screen-module.tsx'

// The windows show this state themselves, so their code comes with the first click.
const FixWindow = screenModule(() => import('./agent-fixes.tsx').then((m) => m.FixWindow))

// Whether the team, or one agent of it, can work right now. `state` is missing as long as
// nothing known stands in the way.
export function useAgentState(agentId?: string) {
  const { site } = usePage()
  const agents = useAgents()
  const view = agents.data?.view
  const team = view?.agents.some((agent) => agent.state !== 'removed')
  const check = useReadiness(!!team)
  const own = view?.environment.kind === 'own_computer'
  const device = useComputerView(own).data?.view
  const readiness = check.data?.readiness
  const refused = refusedState(agents.error) ?? refusedState(check.error)
  const reason = reasonOf(readiness, agentId)
  // The computer reports more often than the readiness is read.
  const reported = own && device ? computerReason[device.computer?.state ?? 'none'] : undefined
  const now =
    reported === undefined ? reason : (reported ?? (reason?.startsWith('device_') ? null : reason))
  const first = readiness?.checks?.[0]
  const about = agentId ?? (first?.reason && first.reason === reason ? first.agentId : undefined)
  const state: AgentState | undefined =
    refused ??
    (!site.canStart && site.archived
      ? { reason: 'archived' }
      : now
        ? {
            reason: now,
            ...(about ? { agentId: about } : {}),
            ...(readiness?.place.lastSeenAt ? { at: readiness.place.lastSeenAt } : {}),
          }
        : undefined)
  return {
    state,
    // No wait for an answer that does not come.
    checking: agents.isPending || (!!team && check.isPending),
    waiting: !state && slotsTaken(readiness),
  }
}

// Who may use a button of the table, so that nobody gets one that leads nowhere.
export function useHelper() {
  const { data, site } = usePage()
  const view = useAgents().data?.view
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const operator = !!data.directory?.operator
  const admin = !!org && org.role !== 'member'
  const can = {
    anyone: true,
    work: site.canStart,
    team: view ? view.canManage : managesSite(data, site),
    member: org?.role === 'member',
    admin,
    operator,
  }
  const allowed = (fix: Fix) => {
    if (fix === 'cap') return !!view?.siteCaps?.some((row) => row.workspaceId === site.workspaceId)
    if (fix === 'funds') return !!org?.billing && (admin || operator)
    if (fix === 'spending') return !!org && org.role !== 'owner'
    return can[helperOf[fix]]
  }
  const others = {
    anyone: 'awByTeam',
    work: 'awByWork',
    team: 'awByTeam',
    member: 'awByAdmin',
    admin: 'awByAdmin',
    operator: view?.channel === 'cloud' ? 'awByCloud' : 'awByOperator',
  } as const satisfies Record<keyof typeof can, Label>
  return { org, allowed, other: (fix: Fix) => others[helperOf[fix]] }
}

export type StateActions = Partial<Record<Fix, () => void>>
export type StateTask = { packageId: PackageId; title: string }
type Place = {
  // The task the reason is about, for its own page or a new start.
  task?: StateTask | undefined
  // What the surrounding view does itself, such as reading the price again.
  act?: StateActions | undefined
  topUp?: { open: boolean; back: () => void }
  primary?: boolean | undefined
}

// The texts and the one button of a state, for a notice, an empty view or a row of a table.
export function useStateView(state: AgentState | undefined, place: Place = {}) {
  const { t, locale, data } = usePage()
  const { allowed, other } = useHelper()
  const agents = useAgents().data?.view?.agents
  const computer = useComputerView(!!state?.reason.startsWith('device_')).data?.view?.computer
  if (!state) return undefined
  const text = stateText(state.reason)
  const agent = agents?.find((row) => row.agentId === state.agentId)
  const words = {
    agent: agent ? displayName(t, agent) : t('awThisAgent'),
    ...(computer
      ? names(computer.program)
      : { program: t('awYourProgram'), maker: t('awYourProvider') }),
  }
  const day = state.reason === 'agent_budget' && pauseEnd(locale, agent?.budgetPauseUntil)
  const title = day ? t('awBudgetPause', { day }) : t(text.title, words)
  if ('then' in text) {
    const until = state.reason === 'device_limit' && computer?.until
    const note = until ? t('pcLimitUntil', { time: when(t, locale, until) }) : t(text.then, words)
    return { title, about: '', note, tone: 'blue' as const }
  }
  const may = allowed(text.fix)
  const silent = state.reason === 'service_silent' || state.reason === 'device_silent'
  const seen = silent && (computer?.lastSeenAt ?? state.at)
  const facts = [
    text.hint && t(text.hint, words),
    (state.reason === 'service_silent' || state.reason === 'service_never') && !may && t('awSoonThen'),
    seen && t('awLastSeen', { time: when(t, locale, seen) }) + '.',
  ]
  const who = may
    ? text.how
      ? t(text.how, words)
      : helperOf[text.fix] === 'operator' && data.directory?.operator
        ? t('awByYouOperator')
        : facts.some(Boolean)
          ? undefined
          : t('awByYou')
    : t(other(text.fix))
  return {
    title,
    // A row names its agent already, a notice does not.
    about: day ? t(text.title, words) + '. ' : '',
    note: [...facts, who].filter(Boolean).join(' '),
    tone: 'amber' as const,
    action: may ? (
      <FixButton
        key={state.reason + (state.agentId ?? '')}
        fix={text.fix}
        label={text.button}
        agent={agent}
        {...place}
      />
    ) : undefined,
  }
}

// The state as a block of its own. Nothing is shown for an agent that can work.
export function AgentStateNotice({
  state,
  error,
  alert = error !== undefined,
  children,
  ...place
}: Place & {
  state: AgentState | undefined
  // The refused request, for its reference.
  error?: unknown
  // Something changed while somebody works here, so it is read out.
  alert?: boolean
  children?: ReactNode
}) {
  const view = useStateView(state, place)
  const { t } = usePage()
  if (!state || !view) return null
  return (
    <Notice
      tone={view.tone}
      icon={view.tone === 'blue' ? 'clock' : 'warning'}
      alert={alert}
      title={view.title}
      description={
        <>
          {view.about}
          {view.note} {children}
          {state.reason === 'acceptance_unknown' && state.runId && (
            <code className="aw-run">{t('awRunId', { id: state.runId })}</code>
          )}
          <ProblemReference error={error} />
        </>
      }
      action={view.action}
    />
  )
}

// The same in a row of a table: the reason and its button, the rest in the tooltip.
export function AgentStateLine({ state, ...place }: Place & { state: AgentState }) {
  const view = useStateView(state, place)
  if (!view) return null
  return (
    <span className="aw-line">
      <span className={'ac-state ' + (view.tone === 'blue' ? 'info' : 'warn')} title={view.note}>
        <Icon name={view.tone === 'blue' ? 'clock' : 'warning'} />
        {view.title}
      </span>
      {view.action ?? <span className="sub">{view.note}</span>}
    </span>
  )
}

function FixButton({
  fix,
  label,
  agent,
  task,
  act,
  primary,
  topUp,
}: Place & { fix: Fix; label: Label; agent: AgentRow | undefined }) {
  const { t, site, go, openSite } = usePage()
  const cache = useQueryClient()
  const commands = useAgentCommands()
  const command = useCommand('fix-' + fix)
  const [open, setOpen] = useState(false)
  const org = { org: site.organizationId }
  const center = (action: 'plan' | 'vorschlaege' | 'laeufe' | 'agenten' | 'einrichtung') => () =>
    openSite(site, '/action', { action })
  const toTeam = center('agenten')
  // Undefined opens a window right here (FixWindow).
  const steps: Partial<Record<Fix, (() => void) | undefined>> = {
    setup: center('einrichtung'),
    model: agent ? undefined : toTeam,
    budget: agent ? undefined : toTeam,
    resume: agent
      ? () =>
          command.run(() =>
            commands.setState(agent.agentId, { state: 'active', revision: agent.revision }),
          )
      : toTeam,
    task: task ? () => openSite(site, '/action', { task: task.packageId }) : center('plan'),
    restore: task ? () => command.run(() => commands.restore(task.packageId)) : center('plan'),
    start: task ? undefined : center('plan'),
    price: task ? undefined : center('plan'),
    plan: center('plan'),
    modules: () => go('/org/einstellungen', { ...org, s: 'modules' }),
    archive: () => go('/org/einstellungen', { ...org, s: 'archive' }),
    members: () => go('/org/team', org),
    funds: () => go('/org/guthaben', org),
    providers: () => go('/betreiber', { s: 'providers' }),
    connect: () => go('/betreiber', { s: 'connect' }),
    system: () => go('/betreiber', { s: 'system' }),
    runs: center('laeufe'),
    work: center('vorschlaege'),
  }
  if (fix === 'credits' || fix === 'account')
    return <SupplierLink supplier="openrouter" need={fix} label={label} />
  const run = act?.[fix] ?? steps[fix] ?? (() => setOpen(true))
  if (fix === 'funds' && topUp) return <StartTopUp topUp={topUp} funds={run} />
  return (
    <>
      <span className="aw-fix">
        <Button variant={primary ? 'primary' : 'plain'} disabled={command.busy} onClick={run}>
          {t(label)}
        </Button>
        {command.error !== undefined && (
          <Notice
            tone="red"
            alert
            title={t(errorLabel(command.error))}
            description={<ProblemReference error={command.error} />}
          />
        )}
      </span>
      {open && (
        <Suspense fallback={null}>
          <FixWindow
            t={t}
            fix={fix}
            agent={agent}
            task={task}
            close={() => {
              setOpen(false)
              // The provider and the computer change outside of these queries.
              cache.invalidateQueries({ queryKey: ['feature'] }).catch(() => undefined)
            }}
          />
        </Suspense>
      )}
    </>
  )
}

function StartTopUp({ topUp, funds }: { topUp: NonNullable<Place['topUp']>; funds: () => void }) {
  const page = usePage()
  const { org } = useHelper()
  return (
    org && (
      <TopUpButton {...page} view={{ organization: org }} inPlace={topUp} variant="primary">
        <Button onClick={funds}>{page.t('orgFunds')}</Button>
      </TopUpButton>
    )
  )
}
