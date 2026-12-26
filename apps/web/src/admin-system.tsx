import { useContext, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Notice, PageHeader, Panel, State } from '@crawlfoundry/ui'
import { backupOf } from './admin-checks.ts'
import { AdminModules } from './admin-modules.tsx'
import { Fold, Refresh, Row, Stamp, StateText, useEventText } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import { api, errorLabel } from './api.ts'
import { displayDate, PageContext, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { directoryApi } from './organization-api.ts'

const commands = [
  'node dist/cf.mjs status --home "$HOME/crawl/instance"',
  'node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"',
  'node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"',
]
const hints = {
  verified: 'opVerifiedHint',
  older_than_a_day: 'backupAction',
  missing: 'backupAction',
  unverified: 'opVerifyHint',
  failed: 'opFailureHint',
} as const satisfies Record<ReturnType<typeof backupOf>, Label>

type Status = NonNullable<Admin['status']>

function Services({ status, admin }: { status: Status; admin: Admin }) {
  const { t } = useSessionPage()
  const { diagnostics } = status
  const ready = (available: boolean) => (
    <span className={'state-text ' + (available ? 'teal' : 'red')}>
      {t(available ? 'readyService' : 'adSilent')}
    </span>
  )
  const { services } = admin.checks
  return (
    <Fold
      top={t('adServices')}
      sub={t(services.tone === 'teal' ? 'adServicesReady' : 'adServicesSilent')}
      end={<StateText check={services} />}
      open={services.tone !== 'teal'}
    >
      <dl className="facts">
        <dt>{t('workerService')}</dt>
        <dd>{ready(status.worker)}</dd>
        <dt>{t('browserService')}</dt>
        <dd>
          {status.worker ? (
            ready(status.browser)
          ) : (
            <StateText check={{ state: 'adUnread', tone: 'amber' }} />
          )}
        </dd>
        {diagnostics && (
          <>
            <dt>{t('opHttp')}</dt>
            <dd>{diagnostics.http ? ready(true) : t('opHttpUnavailable')}</dd>
            <dt>{t('opHeartbeat')}</dt>
            <dd>
              {diagnostics.heartbeatAt ? (
                <Stamp at={diagnostics.heartbeatAt} />
              ) : (
                t('opHeartbeatMissing')
              )}
            </dd>
          </>
        )}
        <dt>{t('opUpdated')}</dt>
        <dd>
          <Stamp at={diagnostics?.observedAt ?? admin.now} />
        </dd>
      </dl>
    </Fold>
  )
}

function Backup({ status, admin }: { status: Status; admin: Admin }) {
  const { t, locale } = useSessionPage()
  const { diagnostics, backupAt, verifiedAt } = status
  const state = backupOf(status, admin.now)
  return (
    <Fold
      top={t('opBackup')}
      sub={backupAt ? t('adLastBackup', { at: displayDate(backupAt, locale) }) : t('adBackupMissing')}
      end={<StateText check={admin.checks.backup} />}
      open={state !== 'verified'}
    >
      <p className="ad-say">{t(hints[state])}</p>
      <dl className="facts">
        <dt>{t('lastBackup')}</dt>
        <dd>{backupAt ? <Stamp at={backupAt} /> : t('noBackup')}</dd>
        <dt>{t('lastVerified')}</dt>
        <dd>{verifiedAt ? <Stamp at={verifiedAt} /> : t('noBackup')}</dd>
        {diagnostics?.recoveredAt && (
          <>
            {diagnostics.sourceBackupAt && (
              <>
                <dt>{t('opSource')}</dt>
                <dd>
                  <Stamp at={diagnostics.sourceBackupAt} />
                </dd>
              </>
            )}
            <dt>{t('opRecovered')}</dt>
            <dd>
              <Stamp at={diagnostics.recoveredAt} />
            </dd>
          </>
        )}
      </dl>
      {diagnostics?.recoveredAt && !backupAt && <p className="ad-say">{t('opRecoveryHint')}</p>}
      <details className="ad-more">
        <summary>{t('adCommands')}</summary>
        <div className="feature-pad stack compact">
          <p className="sub">{t('opHelpText')}</p>
          {commands.map((command) => (
            <code key={command}>{command}</code>
          ))}
        </div>
      </details>
    </Fold>
  )
}

function CreationPolicy() {
  const { t, data, feed } = useSessionPage()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  async function allow(enabled: boolean) {
    setBusy(true)
    setError(undefined)
    try {
      await directoryApi.allow(data.identity.session, enabled)
      feed.refresh()
    } catch (e) {
      setError(errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="ad-choice">
      <Check
        label={t('orgCreationAllow')}
        checked={!!data.directory?.canCreate}
        change={(enabled) => {
          allow(enabled).catch(feed.fail)
        }}
        disabled={busy}
      />
      {error && <Notice alert title={t(error)} />}
    </li>
  )
}

export function AdminSystem({ admin }: { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const website = useContext(PageContext)
  const { status } = admin
  const named = useEventText()
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  const latest = status?.events[0]
  return (
    <>
      <PageHeader title={t('adSystem')} actions={<Refresh admin={admin} />} />
      <Panel title={t('instance')}>
        {!status && <State kind="error" title={t('opUnconfirmed')} description={t('adPartlyText')} />}
        <ul className="ad-rows ad-system">
          {status && (
            <>
              <Services status={status} admin={admin} />
              <Backup status={status} admin={admin} />
            </>
          )}
          {capabilities.data && (
            <Row top={t('adVersion')} sub={t('adVersionText')}>
              {capabilities.data.release}
            </Row>
          )}
          {website?.site.modules && <AdminModules />}
          <CreationPolicy />
          {latest && (
            <Fold
              top={t('adEvents')}
              sub={t('adLatestEvent', { event: named(latest), at: displayDate(latest.at, locale) })}
            >
              <ul className="ad-rows">
                {status.events.map((record, index) => (
                  <li key={index}>
                    <span>{named(record)}</span>
                    <span className="ad-end sub">
                      <Stamp at={record.at} />
                    </span>
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </ul>
      </Panel>
    </>
  )
}
