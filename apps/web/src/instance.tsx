import { useQuery } from '@tanstack/react-query'
import { backupHealth } from '@crawlfoundry/contracts/session'
import { Badge, Button, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { InstanceMail } from './instance-mail.tsx'
import { InstanceProviders } from './instance-providers.tsx'

const help = [
  'node dist/cf.mjs status --home "$HOME/crawl/instance"',
  'node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"',
  'node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"',
]

const backupLabels = {
  verified: ['opVerified', 'teal'],
  older_than_a_day: ['opOutdated', 'amber'],
  missing: ['opMissing', 'amber'],
  unverified: ['opUnverified', 'amber'],
  failed: ['opFailed', 'red'],
} as const

export function Instance() {
  const { t, locale, connected, data, generation } = useSessionPage()
  const session = data.identity.session
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  const status = useQuery({
    queryKey: ['operator', session, generation],
    queryFn: ({ signal }) => api.status(session, signal),
    refetchInterval: 15000,
    retry: false,
    gcTime: 0,
    enabled: !!data.directory?.operator,
  })
  const refresh = (
    <Button
      icon="refresh"
      disabled={status.isFetching}
      onClick={() => {
        status.refetch().catch(() => undefined)
      }}
    >
      {t('opReload')}
    </Button>
  )
  if (!data.directory?.operator) return null
  if (status.isLoading) return <Loading label={t('loading')} />
  if (status.error instanceof RequestError && status.error.code === 'not_found')
    return <Notice title={t('notAvailable')} />
  if (status.isError || status.fetchStatus === 'paused' || !status.data)
    return (
      <Notice
        alert
        title={t('opUnconfirmed')}
        description={t(status.isError ? errorLabel(status.error) : 'offline')}
        action={refresh}
      />
    )
  const details = status.data
  const diagnostic = details.diagnostics
  const failure = details.events.find((e) => e.event === 'backup_failed')
  const backup = backupHealth(
    { ...details, failedAt: failure?.at ?? null },
    diagnostic?.observedAt ?? status.dataUpdatedAt,
  )
  const [label, tone] = backupLabels[backup.status]
  function stamp(at: number) {
    return <time dateTime={new Date(at).toISOString()}>{displayDate(at, locale)}</time>
  }
  function ready(available: boolean) {
    return (
      <Badge tone={available ? 'teal' : 'amber'}>{t(available ? 'readyService' : 'checkService')}</Badge>
    )
  }
  return (
    <>
      <Panel title={t('instance')} tools={refresh} className="operator-diagnostics">
        <dl className="facts">
          {capabilities.data && (
            <>
              <dt>{t('opRelease')}</dt>
              <dd>{capabilities.data.release}</dd>
            </>
          )}
          <dt>{t('opUpdated')}</dt>
          <dd>{stamp(diagnostic?.observedAt ?? status.dataUpdatedAt)}</dd>
          <dt>{t('opActivity')}</dt>
          <dd>
            <Badge tone={connected ? 'teal' : 'neutral'}>{t(connected ? 'live' : 'opPeriodic')}</Badge>
          </dd>
          <dt>{t('workerService')}</dt>
          <dd>{ready(details.worker)}</dd>
          <dt>{t('browserService')}</dt>
          <dd>{ready(details.browser)}</dd>
          {diagnostic && (
            <>
              <dt>{t('opHttp')}</dt>
              <dd>{diagnostic.http ? ready(true) : <Badge>{t('opHttpUnavailable')}</Badge>}</dd>
              <dt>{t('opHeartbeat')}</dt>
              <dd>{diagnostic.heartbeatAt ? stamp(diagnostic.heartbeatAt) : t('opHeartbeatMissing')}</dd>
            </>
          )}
        </dl>
        <p className="sub">{t('opServiceWindow')}</p>
      </Panel>
      <Panel
        title={t('opBackup')}
        tools={<Badge tone={tone}>{t(label)}</Badge>}
        className="operator-diagnostics"
      >
        <dl className="facts">
          <dt>{t('lastBackup')}</dt>
          <dd>{details.backupAt ? stamp(details.backupAt) : t('noBackup')}</dd>
          <dt>{t('lastVerified')}</dt>
          <dd>{details.verifiedAt ? stamp(details.verifiedAt) : t('noBackup')}</dd>
          {diagnostic?.recoveredAt && (
            <>
              {diagnostic.sourceBackupAt && (
                <>
                  <dt>{t('opSource')}</dt>
                  <dd>{stamp(diagnostic.sourceBackupAt)}</dd>
                </>
              )}
              <dt>{t('opRecovered')}</dt>
              <dd>{stamp(diagnostic.recoveredAt)}</dd>
            </>
          )}
        </dl>
        {diagnostic?.recoveredAt && !details.backupAt && <p className="sub">{t('opRecoveryHint')}</p>}
        <p role="status">
          {backup.status === 'failed'
            ? t('opFailureHint')
            : backup.status === 'verified'
              ? t('opVerifiedHint')
              : backup.status === 'unverified'
                ? t('opVerifyHint')
                : (backup.status === 'older_than_a_day' ? t('staleBackup') + ' ' : '') +
                  t('backupAction')}
        </p>
        <details>
          <summary>{t('opHelp')}</summary>
          <div className="feature-pad stack compact">
            <p className="sub">{t('opHelpText')}</p>
            {help.map((command) => (
              <code key={command}>{command}</code>
            ))}
          </div>
        </details>
      </Panel>
      <Panel title={t('operatorLog')}>
        <ul className="system-events">
          {details.events.map((record, index) => (
            <li key={index}>
              <span>{t(record.event)}</span>
              {stamp(record.at)}
            </li>
          ))}
        </ul>
      </Panel>
      <InstanceProviders />
      <InstanceMail />
    </>
  )
}
