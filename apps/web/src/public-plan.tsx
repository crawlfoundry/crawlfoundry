import { Fragment, useState } from 'react'
import { Field, Notice, Select } from '@crawlfoundry/ui'
import { publicInterval, type PublicCadence } from '@crawlfoundry/contracts/fetch'
import type { PublicStatus } from '@crawlfoundry/contracts/audit'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'

type Approval = NonNullable<PublicStatus['approval']>
const cadenceLabels = { hourly: 'faPlanHourly', daily: 'faPlanDaily', weekly: 'faPlanWeekly' } as const
const states = {
  scheduled: 'faPlanDue',
  checking: 'faPlanChecking',
  missed: 'faPlanMissed',
  stopped: 'faPlanStopped',
} as const
const issues = {
  expired: 'faPublicExpired',
  capacity: 'faPlanLimit',
  authority: 'faPublicBlocked',
  offline: 'faPublicOffline',
  proof: 'faPlanDenied',
  unavailable: 'faPlanUnavailable',
  timeout: 'faPlanTimeout',
} as const

export function usePublicPlan(approval: Approval | null, reset: () => void) {
  const { locale } = usePage()
  const [start, setStart] = useState(() => new Date(Date.now() + 180_000).toISOString().slice(0, 16))
  const [runs, setRuns] = useState(2)
  const firstAt = Date.parse(start + 'Z')
  const expired = useExpired(
    approval?.cadence && !approval.schedule && Number.isFinite(firstAt) ? firstAt : Infinity,
  )
  const interval = approval?.cadence ? publicInterval[approval.cadence] : 0
  const lastAt = firstAt + (runs - 1) * interval
  const valid =
    !!approval && !expired && firstAt % 60_000 === 0 && lastAt <= approval.expiresAt - 300_000
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  })
  return {
    start,
    runs,
    firstAt,
    lastAt,
    valid,
    utc: (ms: number) => format.format(ms) + ' UTC',
    setStart: (next: string) => {
      reset()
      setStart(next)
    },
    setRuns: (next: string) => {
      reset()
      setRuns(Number(next))
    },
  }
}

export function PublicPlan({
  approval,
  cadence,
  plan,
  editable,
  busy,
  recheck,
}: {
  approval: Approval
  cadence: PublicCadence
  plan: ReturnType<typeof usePublicPlan>
  editable: boolean
  busy: boolean
  recheck: boolean
}) {
  const { t } = usePage()
  const saved = approval.schedule
  return (
    <>
      <strong>{t(cadenceLabels[cadence])}</strong>
      {saved ? (
        <dl className="confirmation">
          {saved.slots.map(({ plannedAt, state, reason }) => (
            <Fragment key={plannedAt}>
              <dt>{plan.utc(plannedAt)}</dt>
              <dd>
                {t(
                  state === 'scheduled' ||
                    state === 'checking' ||
                    state === 'missed' ||
                    state === 'stopped'
                    ? states[state]
                    : state,
                )}
                {reason && <span className="sub"> {t(issues[reason])}</span>}
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : recheck ? (
        <Notice tone="amber" title={t('faPlanRecheck')} />
      ) : (
        editable && (
          <>
            <Field
              label={t('faPlanFirst')}
              type="datetime-local"
              value={plan.start}
              change={plan.setStart}
              disabled={busy}
            />
            <div className="field">
              <span>{t('faPlanRuns')}</span>
              <Select
                label={t('faPlanRuns')}
                value={String(plan.runs)}
                change={plan.setRuns}
                disabled={busy}
                options={Array.from({ length: cadence === 'weekly' ? 3 : 6 }, (_, i) => ({
                  label: String(i + 2),
                  value: String(i + 2),
                }))}
              />
            </div>
            {plan.valid ? (
              <strong>{t('faPlanLast', { date: plan.utc(plan.lastAt) })}</strong>
            ) : (
              <Notice tone="amber" title={t('faPlanWindow')} />
            )}
          </>
        )
      )}
      {editable && <p>{t(approval.method === 'file' ? 'faPublicFileInfo' : 'faPublicInfo')}</p>}
      <p className="sub">{t('faPlanTerms')}</p>
    </>
  )
}
