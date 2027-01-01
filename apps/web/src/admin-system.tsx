import { useContext, useState } from 'react'
import { Check, Notice, Panel } from '@crawlfoundry/ui'
import { BackupPanel } from './admin-backup.tsx'
import { UpdateGuide } from './admin-desk-panes.tsx'
import { AdminModules } from './admin-modules.tsx'
import { Row, Stamp, useEventText } from './admin-parts.tsx'
import { ServicesPanel } from './admin-services.tsx'
import type { Admin } from './admin-state.ts'
import { errorLabel } from './api.ts'
import { displayDate, PageContext, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { directoryApi } from './organization-api.ts'
import { useCapabilities } from './server-command.tsx'

function CreationPolicy() {
  const { t, data, feed } = useSessionPage()
  // What is being saved. The box shows it at once and keeps the focus.
  const [wish, want] = useState<boolean>()
  const [error, setError] = useState<Label>()
  async function allow(enabled: boolean) {
    if (wish !== undefined) return
    want(enabled)
    setError(undefined)
    try {
      await feed.own(() => directoryApi.allow(data.identity.session, enabled))
    } catch (e) {
      setError(errorLabel(e))
    } finally {
      want(undefined)
    }
  }
  return (
    <li className="ad-choice">
      <Check
        label={t('orgCreationAllow')}
        checked={wish ?? !!data.directory?.canCreate}
        change={(enabled) => {
          allow(enabled).catch(feed.fail)
        }}
      />
      <span className="sub" role="status">
        {wish !== undefined && t('ssSaving')}
      </span>
      {error && <Notice alert title={t(error)} />}
    </li>
  )
}

export function AdminSystem({ admin }: { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const website = useContext(PageContext)
  const { status } = admin
  const named = useEventText()
  const release = useCapabilities().data?.release
  const { recoveredAt, sourceBackupAt } = status?.diagnostics ?? {}
  return (
    <>
      <BackupPanel admin={admin} />
      <ServicesPanel admin={admin} />
      {status?.update && 'target' in status.update && (
        <Panel title={t('obUpdate', { version: status.update.target })}>
          <UpdateGuide offer={status.update} />
        </Panel>
      )}
      <Panel title={t('instance')}>
        <ul className="ad-rows">
          {release && (
            <Row top={t('adVersion')} sub={t('adVersionText')}>
              {release}
            </Row>
          )}
          {recoveredAt && (
            <Row
              top={t('syRestored')}
              sub={sourceBackupAt && t('syRestoredText', { at: displayDate(sourceBackupAt, locale) })}
            >
              <Stamp at={recoveredAt} />
            </Row>
          )}
          {website?.site.modules && <AdminModules />}
          <CreationPolicy />
        </ul>
      </Panel>
      {!!status?.events.length && (
        <Panel title={t('adEvents')}>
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
        </Panel>
      )}
    </>
  )
}
