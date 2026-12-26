import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  approvedFeatures,
  MeasurementFeature,
  type AccessRequest,
  type Reader,
} from '@crawlfoundry/contracts/settings'
import { Button, Dialog, Loading, Notice } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useDeadlines } from './evidence.tsx'
import type { Label } from './messages.ts'
import { SettingsSection } from './site-settings-form.tsx'

const measurementLabel = {
  googleSearch: 'readerSearch',
  monitoring: 'readerTraffic',
  visibility: 'readerVisibility',
  content: 'readerContent',
} as const satisfies Record<MeasurementFeature, Label>

function ReaderScope({ value }: { value: Pick<Reader | AccessRequest, 'scope' | 'measurements'> }) {
  const { t } = usePage()
  const { measurements, scope } = value
  const features = Array.isArray(measurements)
    ? MeasurementFeature.options.filter((name) => measurements.includes(name))
    : approvedFeatures(measurements ?? {})
  return [
    t(scope === 'audit:read' ? 'readerAuditScope' : 'readerMarketScope'),
    ...features.map((name) => t(measurementLabel[name])),
  ].join(' · ')
}

// Keys from before "Connected agents". They stay valid until somebody revokes them,
// new programs connect in the settings of the organization.
export function ReadersPanel() {
  const { client, site, t, locale, generation, feed, go, href } = usePage()
  const [pending, setPending] = useState<Reader>()
  const [busy, setBusy] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const agents = { org: site.organizationId, s: 'agents' as const }
  const list = useQuery({
    queryKey: ['readers', generation, site.workspaceId, site.accessRevision, site.revision],
    queryFn: ({ signal }) => client.readers(signal),
    gcTime: 0,
    retry: false,
  })
  const oauthList = useQuery({
    queryKey: ['oauth-connections', generation, site.workspaceId, site.accessRevision, site.revision],
    queryFn: ({ signal }) => client.oauthConnections(signal),
    gcTime: 0,
    retry: false,
  })
  const oauthMap = new Map((oauthList.data?.connections ?? []).map((item) => [item.grantId, item]))
  const readers = list.data?.readers ?? []
  const now = useDeadlines(readers.flatMap((item) => (item.expires === null ? [] : [item.expires])))
  const active = readers.filter((item) => item.expires === null || item.expires > now)
  const pendingOAuth = pending ? oauthMap.get(pending.id) : undefined
  const pendingDisplay = pendingOAuth?.clientName ?? pending?.client
  const close = () => {
    if (!busy) setPending(undefined)
  }
  const confirm = async () => {
    if (!pending || busy) return
    setBusy(true)
    setFailure(undefined)
    setRevoked(false)
    try {
      await client.revokeReader(pending.id)
      setRevoked(true)
      feed.refresh()
    } catch (error) {
      setFailure(error)
      list.refetch().catch(() => undefined)
      oauthList.refetch().catch(() => undefined)
    } finally {
      setBusy(false)
      setPending(undefined)
    }
  }
  return (
    <>
      <SettingsSection
        title={t('vaOldKeys')}
        subtitle={t('vaOldKeysText')}
        tools={
          <Button
            icon="bot"
            href={href('/org/einstellungen', agents)}
            onClick={() => go('/org/einstellungen', agents)}
          >
            {t('vaTitle')}
          </Button>
        }
      >
        {failure !== undefined && <Notice tone="red" alert title={t(errorLabel(failure))} />}
        {revoked && <Notice tone="teal" icon="done" title={t('revokedKey')} />}
        {list.isError ? (
          <LoadProblem query={list} />
        ) : !list.data ? (
          <Loading label={t('loading')} />
        ) : !active.length ? (
          <p className="toolbar">{t('vaOldKeysNone')}</p>
        ) : (
          active.map((item) => {
            const oauthInfo = oauthMap.get(item.id)
            const displayClient = oauthInfo ? oauthInfo.clientName : item.client
            return (
              <div className="setting-item" key={item.id}>
                <div className="stack compact">
                  <strong>
                    <bdi>{displayClient}</bdi> · {item.kind.toUpperCase()}
                    {oauthInfo ? ' · OAuth' : ''}
                  </strong>
                  <span className="sub">
                    <ReaderScope value={item} />
                  </span>
                  <span className="sub">
                    {t('lastUsed')}{' '}
                    {item.lastUsed === null ? t('neverUsed') : displayDate(item.lastUsed, locale)}
                    {item.expires !== null &&
                      ' · ' + t('validUntil') + ' ' + displayDate(item.expires, locale)}
                  </span>
                </div>
                <Button
                  aria-label={t('revokeKey') + ' · ' + displayClient}
                  onClick={() => setPending(item)}
                >
                  {t('revokeKey')}
                </Button>
              </div>
            )
          })
        )}
      </SettingsSection>
      {pending && (
        <Dialog title={t('revokeTitle')} close={close} closeLabel={t('close')}>
          <div className="stack">
            <dl>
              <dt>{t('organization')}</dt>
              <dd>{site.organization}</dd>
              <dt>{t('site')}</dt>
              <dd>{site.domain}</dd>
              <dt>{t('clientName')}</dt>
              <dd>
                {pendingDisplay} · {pending.kind.toUpperCase()}
                {pendingOAuth ? ' · OAuth' : ''}
              </dd>
              <dt>{t('access')}</dt>
              <dd>
                <ReaderScope value={pending} />
              </dd>
              <dd>{t('grantScope')}</dd>
              <dt>{t('keyLifetime')}</dt>
              <dd>
                {pending.expires === null ? t('untilRevoked') : displayDate(pending.expires, locale)}
              </dd>
            </dl>
            <p>{t('revokeHelp')}</p>
            <div className="actions">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  confirm().catch(setFailure)
                }}
              >
                {t('revokeKey')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
