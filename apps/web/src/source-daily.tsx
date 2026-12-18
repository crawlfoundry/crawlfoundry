import { useEffect } from 'react'
import type { Connection, SourceFeature, DailyState } from '@crawlfoundry/contracts/sources'
import { Badge, Button, Icon, Notice } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery, ResultPanel } from './feature-state.tsx'
import { sourceIssue } from './source-info.tsx'

function time(row: DailyState) {
  const n = row.utcMinute
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0') + ' UTC'
}
type Props = { feature: SourceFeature; source: Connection; allowed: boolean }
export function useDailyState(feature: SourceFeature, source: Connection) {
  const { client } = usePage()
  const query = useSiteQuery(['source-plan', feature, source.id], (signal) =>
    client.sourceSchedule({ feature, id: source.id, action: 'status' }, signal),
  )
  const plan = query.data
  const { refetch } = query
  useEffect(() => {
    if (!plan?.startedAt || plan.finishedAt || plan.interrupted) return
    const timeout = setTimeout(
      () => {
        refetch().catch(() => undefined)
      },
      Math.max(1000, Math.min(92000, plan.startedAt + 91000 - Date.now())),
    )
    return () => clearTimeout(timeout)
  }, [plan, refetch])
  return query
}
// The daily fetch inside the connection dialog: the product's schedule row
// (clock, rhythm, state) and its switch, without a dialog of its own.
export function DailySchedule({ source, feature, allowed }: Props) {
  const { t } = usePage()
  const query = useDailyState(feature, source)
  const plan = query.data
  if (!allowed && plan?.mode === 'off') return null
  return (
    <section className="source-schedule" aria-label={t('drTitle')}>
      <ResultPanel query={query}>{(row) => <Details row={row} allowed={allowed} />}</ResultPanel>
    </section>
  )
}
function Details({ row, allowed }: Pick<Props, 'allowed'> & { row: DailyState }) {
  const { t, locale, client } = usePage()
  const { run, pending, problem } = useCommand()
  const change = (action: 'enable' | 'pause') =>
    run(() => client.sourceSchedule({ id: row.id, feature: row.feature, version: row.version, action }))
  const on = row.mode === 'on'
  const localTime = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
  const last = row.interrupted
    ? t('drInterrupted')
    : row.failure
      ? t(sourceIssue[row.failure])
      : row.finishedAt
        ? t('drApplied', { date: localTime.format(row.finishedAt) })
        : row.startedAt
          ? t('drRunning')
          : t('drNever')
  return (
    <div className="stack compact">
      <div className="feature-row split">
        <span className="source-schedule-name">
          <Icon name="clock" />
          <strong>{t('drTitle')}</strong>
          <span className="sub">{t('drTime', { time: time(row) })}</span>
        </span>
        <Badge tone={on ? 'teal' : row.mode === 'blocked' ? 'amber' : 'neutral'}>
          {t(on ? 'drOn' : 'drOff')}
        </Badge>
      </div>
      <dl className="confirmation">
        {row.nextAt && (
          <>
            <dt>{t('drNext')}</dt>
            <dd>
              {row.nextAt <= Date.now()
                ? t('drAwaiting', { date: localTime.format(row.nextAt) })
                : localTime.format(row.nextAt)}
            </dd>
          </>
        )}
        {row.mode !== 'off' && (
          <>
            <dt>{t('drRecent')}</dt>
            <dd>{last}</dd>
          </>
        )}
      </dl>
      {!allowed ? (
        <Notice tone="amber" icon="shield" title={t('drAccess')} />
      ) : row.mode === 'blocked' ? (
        <Notice tone="amber" icon="warning" title={t('drBlocked')} />
      ) : null}
      {!on && allowed && <p className="sub">{t('drConsent')}</p>}
      {problem}
      <div className="feature-row">
        {row.mode !== 'off' && (
          <Button disabled={pending} onClick={() => change('pause')}>
            {t('drPause')}
          </Button>
        )}
        {!on && allowed && (
          <Button variant="primary" icon="clock" disabled={pending} onClick={() => change('enable')}>
            {t('drEnable')}
          </Button>
        )}
      </div>
    </div>
  )
}
