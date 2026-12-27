import { useState } from 'react'
import {
  runMaximumCents,
  type AgentSchedule,
  type AgentStart,
  type AgentsView,
} from '@crawlfoundry/contracts/agents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Button, Dialog, Loading, Notice, Select } from '@crawlfoundry/ui'
import { useAgentCommands, useAgents, useAgentSchedule } from './action-api.ts'
import { AgentProblem } from './agent-problem.tsx'
import { attemptReason, pauseState, refusedState, stateTitle, type AgentState } from './agent-reasons.ts'
import { AgentStateNotice, useAgentState, useStateView } from './agent-state.tsx'
import { displayName, euro, paceLabel, when } from './agents-labels.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import type { Label } from './messages.ts'

// Agents start by themselves only after somebody confirmed what they may cost.

const payer = {
  cloud: 'asWallet',
  connect: 'asConnect',
  own_key: 'asProvider',
} as const satisfies Record<NonNullable<AgentSchedule['source']>, Label>

// The last planned start and what came of it.
export function useLastStart() {
  const { t, locale } = usePage()
  return (last: AgentStart['last'], source: AgentSchedule['source']) => {
    if (!last) return undefined
    const reason = attemptReason(last, source)
    return t('asLast', {
      time: when(t, locale, last.checkedAt),
      result: reason ? stateTitle(t, reason) : t('asStarted'),
    })
  }
}

// Only a new confirmation settles these.
const again = (reason: AgentStart['reason']) => reason === 'changed' || reason === 'approver'

// Why nobody can confirm it right now.
function useObstacle(schedule: AgentSchedule, view: AgentsView): AgentState | undefined {
  const { state } = useAgentState()
  if (schedule.blockedBy === 'no_agent') {
    const paused = view.agents.find((agent) => agent.state === 'paused')
    return paused ? pauseState(paused) : { reason: 'no_agent' }
  }
  if (schedule.blockedBy === 'spending') return { reason: 'spending' }
  if (schedule.blockedBy === 'payer') return state ?? { reason: 'costs_forbidden' }
  return schedule.canConfirm ? undefined : { reason: 'costs_forbidden' }
}

function Team({
  schedule,
  view,
  site,
}: {
  schedule: AgentSchedule
  view: AgentsView
  site: WorkspaceId
}) {
  const { t, locale } = usePage()
  const lastStart = useLastStart()
  const { active, monthCents, source, place } = schedule
  const own = place !== 'crawlfoundry'
  return (
    <dl className="ac-rows">
      {view.agents
        .filter((agent) => agent.state === 'active')
        .map((agent) => {
          const start = schedule.starts.find(
            (row) => row.agentId === agent.agentId && row.workspaceId === site,
          )
          const last = start && lastStart(start.last, source)
          return (
            <div key={agent.agentId}>
              <dt>{displayName(t, agent)}</dt>
              <dd>
                {t(paceLabel[agent.pace])}
                {!own && ' · ' + t('asRun', { price: euro(locale, runMaximumCents[agent.role]) })}
                {active && start && (
                  <span className="sub">
                    {start.nextStartAt
                      ? t('asNext', { time: when(t, locale, start.nextStartAt) })
                      : start.reason && stateTitle(t, start.reason, displayName(t, agent))}
                    {last && ' · ' + last}
                  </span>
                )}
              </dd>
            </div>
          )
        })}
      {!own && monthCents !== null && (
        <div>
          <dt>{t('asMonth')}</dt>
          <dd>{t('acUpTo', { price: euro(locale, monthCents) })}</dd>
        </div>
      )}
      <div>
        <dt>{t('asPaidBy')}</dt>
        <dd>{own ? t('asOwnAccess') : source ? t(payer[source]) : '–'}</dd>
      </div>
    </dl>
  )
}

function Schedule({
  schedule,
  view,
  reload,
  close,
  command,
}: {
  schedule: AgentSchedule
  view: AgentsView
  reload: () => void
  close: () => void
  command: ReturnType<typeof useCommand>
}) {
  const { t, data, site } = usePage()
  const commands = useAgentCommands()
  const obstacle = useObstacle(schedule, view)
  const { active, revision, stamp, starts } = schedule
  const sites = data.sites.filter((s) => starts.some((row) => row.workspaceId === s.workspaceId))
  const [picked, pick] = useState<WorkspaceId>(site.workspaceId)
  const shown = sites.some((s) => s.workspaceId === picked) ? picked : (sites[0]?.workspaceId ?? picked)
  const renew = active ? starts.find((row) => again(row.reason))?.reason : undefined
  const ended = useStateView(renew ? { reason: renew } : undefined)
  // The team changed since it was shown. Only a new look at it can be confirmed.
  const outdated = again(refusedState(command.error)?.reason)
  const save = (body: Parameters<typeof commands.setSchedule>[0]) =>
    command.run(() => commands.setSchedule(body), close)
  return (
    <div className="stack">
      <p>{t(active ? 'asActive' : 'asText')}</p>
      {active && sites.length > 1 && (
        <Select
          label={t('site')}
          value={shown}
          change={pick}
          options={sites.map((s) => ({ value: s.workspaceId, label: s.domain }))}
        />
      )}
      <Team schedule={schedule} view={view} site={shown} />
      {!active && <AgentStateNotice state={obstacle} />}
      {ended && <Notice tone="amber" title={ended.title} description={ended.note} />}
      <AgentProblem
        error={command.error}
        act={{
          schedule: () => {
            command.dismiss()
            reload()
          },
        }}
      />
      <div className="actions end">
        <Button disabled={command.busy} onClick={close}>
          {t(active ? 'close' : 'cancel')}
        </Button>
        {active && (
          <Button
            className="danger"
            icon="close"
            disabled={command.busy}
            onClick={() => save({ active: false, revision })}
          >
            {t('asStop')}
          </Button>
        )}
        {(!active || (renew && schedule.canConfirm)) && (
          <Button
            variant="primary"
            icon="check"
            disabled={!schedule.canConfirm || !!schedule.blockedBy || outdated || command.busy}
            onClick={() => save({ active: true, revision, stamp })}
          >
            {t('asConfirm')}
          </Button>
        )}
      </div>
    </div>
  )
}

export function ScheduleWindow({ close }: { close: () => void }) {
  const { t } = usePage()
  const query = useAgentSchedule()
  const view = useAgents().data?.view
  const command = useCommand('schedule')
  const reload = () => void query.refetch().catch(() => undefined)
  return (
    <Dialog title={t('asTitle')} closeLabel={t('close')} close={() => !command.busy && close()}>
      {query.data && view ? (
        <Schedule schedule={query.data} view={view} reload={reload} close={close} command={command} />
      ) : query.isError ? (
        <AgentProblem error={query.error} retry={reload} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Dialog>
  )
}

export function ScheduleButton() {
  const { t } = usePage()
  const query = useAgentSchedule()
  const [open, show] = useState(false)
  return (
    <>
      <Button icon="clock" disabled={query.isPending} onClick={() => show(true)}>
        {t(query.data?.active === false ? 'asConfirm' : 'asTitle')}
      </Button>
      {open && <ScheduleWindow close={() => show(false)} />}
    </>
  )
}
