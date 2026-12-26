import { useState } from 'react'
import { runMaximumCents, type AgentSchedule, type AgentsView } from '@crawlfoundry/contracts/agents'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { useAgentCommands, useAgentSchedule } from './action-api.ts'
import { displayName } from './agents-dialogs.tsx'
import { euro, paceLabel, when } from './agents-labels.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import type { Label } from './messages.ts'

// Agents start by themselves only after somebody confirmed what they may cost.

const payer = {
  cloud: 'asWallet',
  connect: 'asConnect',
  own_key: 'asProvider',
} as const satisfies Record<NonNullable<AgentSchedule['source']>, Label>
const blocked = {
  no_agent: 'asNoAgent',
  payer: 'asNoPayer',
  spending: 'asSpending',
} as const satisfies Record<NonNullable<AgentSchedule['blockedBy']>, Label>

function ScheduleDialog({
  schedule,
  view,
  reload,
  close,
}: {
  schedule: AgentSchedule
  view: AgentsView
  reload: () => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('schedule')
  const { active, revision, stamp, monthCents, source, place } = schedule
  const own = place !== 'crawlfoundry'
  const team = view.agents.filter((agent) => agent.state === 'active')
  const next = (id: string) =>
    schedule.starts.flatMap((row) => (row.agentId === id && row.nextStartAt) || []).sort()[0]
  // The team changed since it was shown. Only a new look at it can be confirmed.
  const outdated = command.error instanceof RequestError && command.error.code === 'conflict'
  const save = (body: Parameters<typeof commands.setSchedule>[0]) =>
    command.run(() => commands.setSchedule(body), close)
  return (
    <Dialog title={t('asTitle')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack">
        <p>{t(active ? 'asActive' : 'asText')}</p>
        <dl className="ac-rows">
          {team.map((agent) => {
            const start = next(agent.agentId)
            return (
              <div key={agent.agentId}>
                <dt>{displayName(t, agent)}</dt>
                <dd>
                  {t(paceLabel[agent.pace])}
                  {!own && ' · ' + t('asRun', { price: euro(locale, runMaximumCents[agent.role]) })}
                  {active && start && ' · ' + when(t, locale, start)}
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
        {schedule.blockedBy && !active && <Notice tone="amber" title={t(blocked[schedule.blockedBy])} />}
        {command.error !== undefined && (
          <Notice
            tone={outdated ? 'amber' : 'red'}
            alert
            title={t(outdated ? 'asChanged' : errorLabel(command.error))}
            action={
              outdated && (
                <Button
                  icon="refresh"
                  onClick={() => {
                    command.dismiss()
                    reload()
                  }}
                >
                  {t('acOfferRenew')}
                </Button>
              )
            }
          />
        )}
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          {active ? (
            <Button
              className="danger"
              icon="close"
              disabled={command.busy}
              onClick={() => save({ active: false, revision })}
            >
              {t('asStop')}
            </Button>
          ) : (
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
    </Dialog>
  )
}

export function ScheduleButton({ view }: { view: AgentsView }) {
  const { t } = usePage()
  const query = useAgentSchedule()
  const [open, show] = useState(false)
  const schedule = query.data
  if (!schedule) return null
  return (
    <>
      <Button icon="clock" onClick={() => show(true)}>
        {t(schedule.active ? 'asTitle' : 'asConfirm')}
      </Button>
      {open && (
        <ScheduleDialog
          schedule={schedule}
          view={view}
          reload={() => {
            query.refetch().catch(() => undefined)
          }}
          close={() => show(false)}
        />
      )}
    </>
  )
}
