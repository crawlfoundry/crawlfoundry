import './connections.css'
import { useState, type ReactNode } from 'react'
import { Button, Panel } from '@crawlfoundry/ui'
import type { ConnectionOverview, Connections } from '@crawlfoundry/contracts/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import { ProviderRow, ServiceMark } from './agents-connections.tsx'
import { BingConnection, BingReturn } from './bing-connection.tsx'
import { RemovalDialog } from './connection-accounts.tsx'
import { services, serviceState, useConnectionOverview } from './connection-overview.ts'
import { usePage, type Route, type Search } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { IndexNowConnection } from './index-now-connection.tsx'
import { useConnections } from './program-api.ts'
import { isUnfinished } from './program-list.tsx'
import { clientAt, reaches, reachOf, treeOf } from './program-reach.ts'
import { sourceName } from './source-info.tsx'

export function CardHead({ title, text }: { title: Label; text: Label }) {
  const { t } = usePage()
  return (
    <span className="card-head">
      {t(title)}
      <span className="sub">{t(text)}</span>
    </span>
  )
}

// Where the numbers of one website come from, and who works on it. `more` adds the rows
// that only the settings show.
function SiteConnections({ data, more }: { data: Connections; more?: ReactNode }) {
  const { t, site, client, openSite, go } = usePage()
  const [removing, remove] = useState<Connections['sites'][number]>()
  const show = (feature: SourceFeature) =>
    openSite(site, '/uebersicht', { tab: feature === 'googleSearch' ? 'google' : 'besucher' })
  const items = (['googleSearch', 'monitoring'] as const).flatMap((feature) => {
    const linked = data.sites.find((v) => v.feature === feature)
    const enabled = site.modules?.includes(feature)
    if (!enabled && !linked) return []
    return [
      <ProviderRow
        key={feature}
        mark={<ServiceMark icon={feature === 'monitoring' ? 'chart' : 'search'} />}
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
                className="icon-only"
                icon="offline"
                aria-label={t('scDrop')}
                title={t('scDrop')}
                onClick={() => remove(linked)}
              />
            )}
            {enabled && (
              <Button
                aria-label={
                  linked
                    ? t('vbActionOf', { action: t('vbView'), name: t(feature) })
                    : t('vbConnectOf', { name: t(feature) })
                }
                onClick={() => show(feature)}
              >
                {t(linked ? 'vbView' : 'vbConnect')}
              </Button>
            )}
          </span>
        }
      />,
    ]
  })
  return (
    <>
      <BingReturn />
      <Panel
        className="cn-sources"
        title={<CardHead title="vbSite" text="vbSiteText" />}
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
            {more}
          </ul>
        </div>
      </Panel>
      {removing && (
        <RemovalDialog
          title={t('scDrop')}
          label={removing.label}
          text={t('scDropHint', { domain: site.domain })}
          hint={removing.provider === 'tracking' ? t('scRemoveTag') : undefined}
          request={{ kind: 'website', feature: removing.feature, id: removing.id }}
          send={client.removeConnection}
          close={() => remove(undefined)}
        />
      )}
    </>
  )
}

// The project and the programs of this website. Both belong to the organization.
export function SiteServices({ org }: { org: Organization }) {
  const { site } = usePage()
  const query = useConnectionOverview(org, { search: site.domain })
  const row = query.data?.items.find((item) => item.workspaceId === site.workspaceId)
  if (!row) return null
  return (
    <>
      <ServiceRow
        row={row}
        service="github"
        text="vbGithubText"
        place={['/org/einstellungen', { org: org.organizationId, site: site.workspaceId, s: 'github' }]}
      />
      {org.role === 'owner' ? (
        <NamedPrograms org={org} row={row} />
      ) : (
        <ServiceRow row={row} service="programs" text="vbWorkingText" />
      )}
    </>
  )
}
// Only owners see which programs work here.
function NamedPrograms({ org, row }: { org: Organization; row: SiteRow }) {
  const { t, site } = usePage()
  const { data } = useConnections(org)
  const tree = data ? treeOf(data.customers, undefined) : []
  const names = data?.connections
    .filter((c) => !isUnfinished(c))
    .filter((c) => reaches(reachOf(c, tree), clientAt(tree, site.workspaceId), site.workspaceId))
    .map(({ label }) => label)
    .sort((a, b) => a.localeCompare(b))
  const shown = names?.slice(0, 4) ?? []
  const more = (names?.length ?? 0) - shown.length
  return (
    <ServiceRow
      row={row}
      service="programs"
      text="vbWorkingText"
      names={[...shown, ...(more > 0 ? [t('agMore', { count: more })] : [])].join(', ')}
      place={['/einstellungen', { site: site.workspaceId, s: 'access' }]}
    />
  )
}

type SiteRow = ConnectionOverview['items'][number]
function ServiceRow({
  row,
  service,
  text,
  names,
  place,
}: {
  row: SiteRow
  service: 'github' | 'programs'
  text: Label
  names?: string
  place?: [Route, Search]
}) {
  const { t, locale, href, go } = usePage()
  const name = t(service === 'programs' ? 'vbWorking' : services[service].name)
  const { tone, long } = serviceState(t, locale, row, service)
  const linked = tone === 'good' || tone === 'bad'
  return (
    <ProviderRow
      mark={<ServiceMark icon={services[service].icon} />}
      name={name}
      by={tone === 'bad' ? long : names || t(text)}
      state={
        service === 'programs' && linked
          ? t('vbProgramCount', { count: row.programCount })
          : t(linked ? 'gcLinked' : 'agNotConnected')
      }
      note={tone === 'good' && long !== t('vbOn') ? long : undefined}
      tone={tone === 'good' ? 'good' : 'quiet'}
      action={
        place && (
          <Button
            href={href(...place)}
            aria-label={t(linked ? 'vbManageOf' : 'vbConnectOf', { name })}
            onClick={() => go(...place)}
          >
            {t(linked ? 'vbManage' : 'vbConnect')}
          </Button>
        )
      }
    />
  )
}

export function ConnectionPanel({ more }: { more?: ReactNode }) {
  const { client } = usePage()
  const query = useSiteQuery(['connections'], client.connections)
  return <ResultPanel query={query}>{(data) => <SiteConnections data={data} more={more} />}</ResultPanel>
}
