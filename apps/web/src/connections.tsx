import { useState } from 'react'
import { Badge, Button, Dialog, Icon, Notice, Panel } from '@crawlfoundry/ui'
import type { Connections, RemoveConnection } from '@crawlfoundry/contracts/connections'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { WebsiteSources } from './data-sources.tsx'
import { sourceName } from './source-info.tsx'
import { GooglePicker } from './google-picker.tsx'
import { AccountEditor } from './google-account.tsx'
import { accountName, type GoogleAccount } from './google-match.ts'
import { ProviderRow } from './agents-connections.tsx'
import { BingConnection, BingReturn } from './bing-connection.tsx'
import { IndexNowConnection } from './index-now-connection.tsx'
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
  const [editing, edit] = useState<{ provider: GoogleProvider; account: GoogleAccount }>()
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
          className="cn-sources"
          title={
            <>
              {sourceName(t, service)} <span className="sub">{t('gcOrgHintShort')}</span>
            </>
          }
          tools={
            enabled ? (
              <Button icon="plus" onClick={() => manage(service)}>
                {t('gcCreate')}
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
                  <strong className="url-path">{accountName(account, accounts, locale)}</strong>
                  <div className="sub">
                    {t(account.shared ? 'gcShared' : 'gcPrivate')}
                    {account.inUse && ' · ' + t('gcBound')}
                  </div>
                </div>
                <span className="actions">
                  {account.own && (
                    <Button
                      icon="edit"
                      variant="ghost"
                      onClick={() => edit({ provider: service, account })}
                    >
                      {t('gcEdit')}
                    </Button>
                  )}
                  {!account.inUse && (account.own || (account.shared && owner)) && (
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
                  )}
                </span>
              </div>
            ))}
          </div>
        </Panel>,
      ]
    return [
      <ProviderRow
        key={feature}
        mark={<Icon name={feature === 'monitoring' ? 'chart' : 'search'} />}
        name={t(feature)}
        by={
          linked
            ? sourceName(t, linked.provider) + ' · ' + linked.label
            : t(feature === 'monitoring' ? 'gcAnalyticsHint' : 'gcPropertyHint')
        }
        state={t(!enabled ? 'gcDisabled' : linked ? 'gcLinked' : 'agNotConnected')}
        tone={enabled && linked ? 'good' : 'quiet'}
        action={
          <span className="actions">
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
            {enabled && (
              <Button icon={linked ? 'chart' : 'link'} onClick={() => show(feature)}>
                {t(linked ? 'gcOpen' : feature === 'monitoring' ? 'msMonitorSetup' : 'msSearchSetup')}
              </Button>
            )}
          </span>
        }
      />,
    ]
  })
  const account = removing?.request.kind === 'account'
  // The hint lives in the card head, never as a loose line between cards.
  const head = (
    <>
      {t('gcSources')} <span className="sub">{t('gcConnectHint', { domain: site.domain })}</span>
    </>
  )
  return (
    <>
      {organization ? (
        <>{items.length ? items : <Notice title={t('gcNoneEnabled')} icon="offline" />}</>
      ) : (
        <>
          <BingReturn />
          <WebsiteSources site={site} />
          <Panel
            className="cn-sources"
            title={head}
            tools={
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
            }
          >
            <div className="feature-pad">
              <ul className="feature-plain ac-providers">
                {items}
                {site.modules?.includes('googleSearch') && <BingConnection />}
                <IndexNowConnection />
              </ul>
            </div>
          </Panel>
        </>
      )}
      {provider && <GooglePicker provider={provider} close={() => manage(undefined)} />}
      {editing && <AccountEditor {...editing} close={() => edit(undefined)} />}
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
