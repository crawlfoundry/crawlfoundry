import { useState } from 'react'
import { Badge, Button, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import type { Connections, RemoveConnection } from '@crawlfoundry/contracts/connections'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import { usePage, displayDate } from './context.ts'
import { sourceName } from './source-info.tsx'
import { GooglePicker } from './google-picker.tsx'
import { useSiteQuery, useCommand, ResultPanel } from './feature-state.tsx'

const pairs = [
  ['googleSearch', 'gsc'],
  ['monitoring', 'ga4'],
] as const
type Removal = { label: string; request: RemoveConnection }
function SettingsConnections({
  organization,
  data,
  owner,
}: {
  organization: boolean
  data: Connections
  owner: boolean
}) {
  const { t, site, client, locale, openSite, go } = usePage()
  const [removing, remove] = useState<Removal>()
  const [provider, manage] = useState<GoogleProvider>()
  const { run, pending, problem } = useCommand()
  const show = (feature: SourceFeature) =>
    openSite(site, '/uebersicht', { tab: feature === 'googleSearch' ? 'google' : 'besucher' })
  const items = pairs.flatMap(([feature, service]) => {
    const linked = data.sites.find((v) => v.feature === feature)
    const accounts = data[service]
    const enabled = site.modules?.includes(feature)
    if (!enabled && !(organization ? accounts.length : linked)) return []
    if (organization)
      return [
        <Panel
          key={service}
          title={sourceName(t, service)}
          tools={
            enabled ? (
              <Button icon="link" onClick={() => manage(service)}>
                {t(accounts.length ? 'gcManage' : 'gcCreate')}
              </Button>
            ) : (
              <Badge>{t('gcDisabled')}</Badge>
            )
          }
        >
          <div className="feature-pad stack compact">
            {!accounts.length && <p className="sub">{t('gcNoAccount')}</p>}
            {accounts.map((account) => (
              <div key={account.id} className="feature-row split">
                <div>
                  <strong className="url-path">{account.label}</strong>
                  <div className="sub">
                    {displayDate(account.createdAt, locale)} ·{' '}
                    {t(account.shared ? 'gcShared' : 'gcPrivate')}
                  </div>
                </div>
                {account.inUse ? (
                  <Badge tone="teal">{t('gcBound')}</Badge>
                ) : (
                  (account.own || (account.shared && owner)) && (
                    <Button
                      icon="trash"
                      variant="ghost"
                      onClick={() =>
                        remove({
                          label: account.label,
                          request: { kind: 'account', provider: service, account: account.id },
                        })
                      }
                    >
                      {t('gcRemove')}
                    </Button>
                  )
                )}
              </div>
            ))}
          </div>
        </Panel>,
      ]
    return [
      <Panel
        key={feature}
        title={t(feature)}
        tools={enabled ? undefined : <Badge>{t('gcDisabled')}</Badge>}
      >
        <div className="feature-pad stack compact">
          {linked ? (
            <div className="feature-row">
              <Badge tone={enabled ? 'teal' : 'neutral'} icon="link">
                {sourceName(t, linked.provider)}
              </Badge>
              <bdi className="url-path">{linked.label}</bdi>
            </div>
          ) : (
            <p className="sub">{t(feature === 'monitoring' ? 'gcAnalyticsHint' : 'gcPropertyHint')}</p>
          )}
          <div className="feature-row split">
            {enabled && (
              <Button icon={linked ? 'chart' : 'link'} onClick={() => show(feature)}>
                {t(linked ? 'gcOpen' : feature === 'monitoring' ? 'msMonitorSetup' : 'msSearchSetup')}
              </Button>
            )}
            {linked && (
              <Button
                variant="ghost"
                icon="offline"
                onClick={() =>
                  remove({ label: linked.label, request: { kind: 'website', feature, id: linked.id } })
                }
              >
                {t('scDrop')}
              </Button>
            )}
          </div>
        </div>
      </Panel>,
    ]
  })
  const account = removing?.request.kind === 'account'
  return (
    <>
      <div className="feature-row split">
        <p className="sub">
          {organization
            ? t('gcOrgHint', { name: site.organization })
            : t('gcConnectHint', { domain: site.domain })}
        </p>
        {!organization && (
          <Button
            variant="link"
            icon="org"
            onClick={() =>
              go('/org/einstellungen', {
                org: site.organizationId,
                site: site.workspaceId,
                s: 'connections',
              })
            }
          >
            {t('gcOrganization')}
          </Button>
        )}
      </div>
      {items.length ? items : <Notice title={t('gcNoneEnabled')} icon="offline" />}
      {provider && <GooglePicker provider={provider} close={() => manage(undefined)} />}
      {removing && (
        <Dialog
          title={t(account ? 'gcRemove' : 'scDrop')}
          closeLabel={t('close')}
          close={() => {
            if (!pending) remove(undefined)
          }}
        >
          <div className="stack">
            <strong className="url-path">{removing.label}</strong>
            <p>
              {account
                ? t('gcRemoveHint', { name: removing.label })
                : t('scDropHint', { domain: site.domain })}
            </p>
            {removing.request.kind === 'website' &&
              data.sites.some(
                (v) =>
                  v.provider === 'tracking' && 'id' in removing.request && v.id === removing.request.id,
              ) && <p>{t('scRemoveTag')}</p>}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => remove(undefined)}>
                {t('cancel')}
              </Button>
              <Button
                disabled={pending}
                icon="trash"
                onClick={() =>
                  run(
                    () => client.removeConnection(removing.request),
                    () => remove(undefined),
                  )
                }
              >
                {t(account ? 'gcRemove' : 'scDrop')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

export function ConnectionPanel({
  organization = false,
  owner,
}: {
  organization?: boolean
  owner: boolean
}) {
  const { client } = usePage()
  const query = useSiteQuery(['connections'], client.connections)
  return (
    <ResultPanel query={query}>
      {(data) => <SettingsConnections data={data} organization={organization} owner={owner} />}
    </ResultPanel>
  )
}
