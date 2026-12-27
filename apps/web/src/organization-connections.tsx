import './connections.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  ConnectionSearch,
  Connections,
  Service,
  SiteConnections,
} from '@crawlfoundry/contracts/connections'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { Provider } from '@crawlfoundry/contracts/sources'
import {
  Button,
  DataTable,
  EmptyState,
  Field,
  GhostTable,
  Icon,
  Notice,
  Pager,
  Panel,
  Segments,
  Select,
  type Column,
  type SymbolName,
} from '@crawlfoundry/ui'
import { CardHead } from './connections.tsx'
import { ConnectionAccounts } from './connection-accounts.tsx'
import { serviceOrder, services, serviceState, useConnectionOverview } from './connection-overview.ts'
import { usePage, type Route, type Search } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useConnect, windowOf } from './connect-visit.ts'
import { IndexNowDialog } from './index-now-connection.tsx'
import { InSite } from './in-site.tsx'
import { RepositoryWindow } from './repository-connect.tsx'
import { SiteQuestion } from './site-question.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { pagerText } from './overview-pager.ts'
import { RefreshReports } from './report-refresh.tsx'

type Filter = 'all' | 'attention' | 'missing'
type Focus = { filter: Filter; service: Service | undefined }

export function OrganizationConnections({ page, owner }: { page: OrganizationPage; owner: boolean }) {
  const { client } = usePage()
  const accounts = useSiteQuery(['connections'], client.connections)
  return (
    <ResultPanel query={accounts}>
      {(data) => <Overview page={page} accounts={data} owner={owner} />}
    </ResultPanel>
  )
}

function Overview({
  page,
  accounts,
  owner,
}: {
  page: OrganizationPage
  accounts: Connections
  owner: boolean
}) {
  const { t } = page
  const { site } = usePage()
  const query = useConnectionOverview(page.view.organization, {})
  const [managing, manage] = useState<GoogleProvider>()
  const [focus, aim] = useState<Focus>({ filter: 'all', service: undefined })
  const start = useStart(page)
  return (
    <ResultPanel query={query}>
      {({ counts, waiting, troubled, providers, found }) => {
        const signedIn = accounts.gsc.length + accounts.ga4.length > 0
        const used = serviceOrder.some((key) => counts[key] || waiting[key] || troubled[key])
        const measures = !!site.modules?.includes('monitoring')
        const searches = !!site.modules?.includes('googleSearch')
        const analytics = providers.ga4 ?? { connected: 0, attention: 0 }
        const without = (key: Service) => found.all - counts[key] - waiting[key] - troubled[key]
        const tiles = (
          <Panel className="services" title={<CardHead title="vbServices" text="vbServicesText" />}>
            <ul className="service-tiles">
              <Tile
                service="gsc"
                name={t('msSearch')}
                used={counts.gsc}
                trouble={troubled.gsc}
                off={!searches}
                start={start.open}
                total={without('gsc')}
                action={accounts.gsc.length > 0 && { label: 'vbManage', run: () => manage('gsc') }}
              />
              <Tile
                service="analytics"
                name="Google Analytics"
                text="vbAnalyticsText"
                used={analytics.connected}
                trouble={analytics.attention}
                off={!measures}
                start={start.open}
                provider="ga4"
                total={without('analytics')}
                action={accounts.ga4.length > 0 && { label: 'vbManage', run: () => manage('ga4') }}
              />
              <Tile
                service="analytics"
                icon="activity"
                name={t('vbVisitors')}
                used={counts.analytics - analytics.connected}
                waiting={waiting.analytics}
                trouble={troubled.analytics - analytics.attention}
                start={start.open}
                off={!measures}
                total={without('analytics')}
              />
              {(['bing', 'indexNow'] as const).map((service) => (
                <Tile
                  key={service}
                  service={service}
                  name={t(services[service].name)}
                  used={counts[service]}
                  waiting={waiting[service]}
                  trouble={troubled[service]}
                  start={start.open}
                  off={service === 'bing' && !searches}
                  total={without(service)}
                />
              ))}
              <Tile
                service="github"
                name={t('gkSection')}
                unit="vbProjects"
                used={counts.github}
                trouble={troubled.github}
                start={start.open}
                total={without('github')}
                action={
                  counts.github > 0 && {
                    label: 'vbManage',
                    to: ['/org/einstellungen', { s: 'github' }],
                  }
                }
              />
              {page.data.directory?.operator && (
                <>
                  <Tile
                    icon="trend"
                    name={t('vbSeo')}
                    text="vbSeoText"
                    action={{ label: 'vbManage', to: ['/betreiber', { s: 'providers' }] }}
                  />
                  <Tile
                    icon="bot"
                    name={t('vbAi')}
                    text="vbAiText"
                    action={{ label: 'vbManage', to: ['/betreiber', { s: 'providers' }] }}
                  />
                </>
              )}
            </ul>
          </Panel>
        )
        return (
          <>
            {signedIn || used ? (
              <>
                {tiles}
                <SiteList page={page} focus={focus} aim={aim} start={start.open} />
              </>
            ) : (
              <>
                <EmptyState
                  state="connect"
                  backdrop={
                    <GhostTable
                      label={t('vbSites')}
                      columns={[t('vbSearchShort'), t('vbVisits'), t('vbBingShort'), t('gkSection')]}
                      rows={6}
                      marks
                    />
                  }
                  title={t('vbNone')}
                  note={t('vbNoneText')}
                  action={
                    searches && (
                      <Button variant="primary" icon="plug" onClick={() => start.open('gsc')}>
                        {t('gcConnect')}
                      </Button>
                    )
                  }
                />
                {tiles}
              </>
            )}
            {managing && (
              <ConnectionAccounts
                provider={managing}
                accounts={accounts[managing]}
                owner={owner}
                add={
                  (managing === 'gsc' ? searches : measures) &&
                  (() => {
                    manage(undefined)
                    start.open(managing === 'gsc' ? 'gsc' : 'analytics', { provider: managing })
                  })
                }
                close={() => manage(undefined)}
              />
            )}
            {start.window}
          </>
        )
      }}
    </ResultPanel>
  )
}

// Every button of this page opens the window of its service right here, for one website or after
// the question for which one.
type Way = { row?: SiteConnections; provider?: Provider; broken?: boolean }
type Start = (service: Service, way?: Way) => void
function useStart(page: OrganizationPage) {
  const { t, data } = page
  const connect = useConnect()
  const [here, set] = useState<{
    service: 'indexNow' | 'github'
    site: WorkspaceId | undefined
    broken: boolean
  }>()
  const open: Start = (service, { row, provider, broken = false } = {}) => {
    const how = { site: row?.workspaceId ?? null, change: broken && !row }
    if (service === 'gsc') connect('google', how)
    else if (service === 'bing') connect('bing', how)
    else if (service === 'analytics') {
      // Whatever already counts there has a window of its own.
      const [word, more] = windowOf(row ? (row.provider ?? 'tracking') : (provider ?? 'tracking'))
      connect(broken && !row ? 'visitors' : word, { ...more, ...how })
    } else if (service !== 'programs') set({ service, site: row?.workspaceId, broken })
  }
  const close = () => set(undefined)
  const site = data.sites.find((item) => item.workspaceId === here?.site)
  const window =
    here && !here.site ? (
      <SiteQuestion
        name={t(services[here.service].name)}
        service={here.service}
        broken={here.broken}
        organization={page.view.organization}
        choose={(next) => set({ ...here, site: next })}
        close={close}
      />
    ) : (
      here &&
      site && (
        <InSite site={site}>
          {here.service === 'github' ? (
            <RepositoryWindow close={close} />
          ) : (
            <IndexNowDialog close={close} />
          )}
        </InSite>
      )
    )
  return { open, window }
}

type Action = { label: Label } & ({ run: () => void } | { to: [Route, Search] })
function Tile({
  service,
  icon = service && services[service].icon,
  name,
  text = service && services[service].text,
  unit = 'vbUsed',
  used = 0,
  waiting = 0,
  trouble = 0,
  total,
  off = false,
  start,
  provider,
  action,
}: {
  service?: Service
  icon?: SymbolName | undefined
  name: string
  text?: Label | undefined
  unit?: 'vbUsed' | 'vbProjects'
  used?: number
  waiting?: number
  trouble?: number
  // Websites this service could still be connected to, each one on its own.
  total?: number
  // The module of this service is switched off for the organization.
  off?: boolean
  start?: Start
  provider?: Provider
  // What the organization manages for this service as a whole.
  action?: Action | false
}) {
  const { t, href, go, site } = usePage()
  const missing = service && start && !off && !!total
  const broken = service && start && !off && trouble > 0
  return (
    <li>
      <span className="service-mark">{icon && <Icon name={icon} />}</span>
      <span className="cell-label">
        <strong>{name}</strong>
        <span className="sub">
          {off ? (
            t('vbOff')
          ) : trouble > 0 ? (
            <span className="service-state" data-tone="bad">
              <Icon name="error" />
              {t('vbTrouble', { count: trouble })}
            </span>
          ) : used ? (
            <span className="service-state" data-tone="good">
              <Icon name="done" />
              {t(unit, { count: used })}
            </span>
          ) : waiting ? (
            t('vbWaits', { count: waiting })
          ) : (
            text && t(text)
          )}
        </span>
      </span>
      {action && 'to' in action ? (
        <Button
          href={href(action.to[0], { ...action.to[1], org: site.organizationId })}
          aria-label={t(action.label === 'vbManage' ? 'vbManageOf' : 'vbConnectOf', { name })}
          onClick={() => go(action.to[0], { ...action.to[1], org: site.organizationId })}
        >
          {t(action.label)}
        </Button>
      ) : action ? (
        <Button
          aria-label={t(action.label === 'vbManage' ? 'vbManageOf' : 'vbConnectOf', { name })}
          onClick={action.run}
        >
          {t(action.label)}
        </Button>
      ) : (
        missing &&
        !broken && (
          <Button
            aria-label={t('vbConnectOf', { name })}
            onClick={() => start(service, { ...(provider && { provider }) })}
          >
            {t('vbConnect')}
          </Button>
        )
      )}
      {broken && (
        <Button
          aria-label={t('vbActionOf', { action: t('vbFix'), name })}
          onClick={() => start(service, { broken: true })}
        >
          {t('vbFix')}
        </Button>
      )}
    </li>
  )
}

const size = 25
const marks = { good: 'done', bad: 'error', open: 'plus' } as const
const columnsOf = [
  ['gsc', 'vbSearchShort'],
  ['analytics', 'vbVisits'],
  ['bing', 'vbBingShort'],
  ['github', 'gkSection'],
  ['programs', 'vbAccess'],
] as const satisfies [Service, Label][]
type Order = { sort: NonNullable<ConnectionSearch['sort']>; descending: boolean }
function SiteList({
  page,
  focus: { filter, service },
  aim,
  start,
}: {
  page: OrganizationPage
  focus: Focus
  aim: (focus: Focus) => void
  start: Start
}) {
  const { t, locale, data } = page
  const org = page.view.organization
  const [text, write] = useState('')
  const [search, find] = useState('')
  const [at, turn] = useState(1)
  const [order, sort] = useState<Order>({
    sort: 'domain',
    descending: false,
  })
  const [open, show] = useState<string>()
  const table = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const timer = setTimeout(() => {
      find(text.trim())
      turn(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [text])
  // A tile above changes the filter as well, and another filter starts at its first page.
  useLayoutEffect(() => turn(1), [filter, service])
  const query = useConnectionOverview(org, {
    ...(search && { search }),
    ...(filter !== 'all' && { filter }),
    ...(service && { service }),
    ...(at > 1 && { page: at }),
    ...((order.sort !== 'domain' || order.descending) && order),
  })
  const close = () => {
    const id = open
    show(undefined)
    requestAnimationFrame(() =>
      table.current?.querySelector<HTMLElement>(`[data-site="${CSS.escape(id ?? '')}"]`)?.focus(),
    )
  }
  return (
    <ResultPanel query={query}>
      {({ items, total, found }) => {
        const row = items.find((item) => item.workspaceId === open)
        const cell = (item: SiteConnections, key: Service) => {
          const { tone, short, long } = serviceState(t, locale, item, key)
          return (
            <span className="service-state" data-tone={tone} title={long}>
              {tone !== 'quiet' && !(tone === 'good' && key === 'programs') && (
                <Icon name={marks[tone]} />
              )}
              {short}
              {(!short || short === '–') && <span className="sr">{long}</span>}
            </span>
          )
        }
        // A phone names the services under the website instead of showing columns.
        const brief = (item: SiteConnections) => (
          <span className="service-brief">
            {columnsOf.slice(0, 4).map(([key, title]) => {
              const { tone, long } = serviceState(t, locale, item, key)
              return (
                <span key={key} className="service-state" data-tone={tone}>
                  <Icon name={tone === 'quiet' ? 'clock' : marks[tone]} />
                  {t(title)}
                  <span className="sr">{long}</span>
                </span>
              )
            })}
          </span>
        )
        const summary = (item: SiteConnections) => {
          const count = (state: string, keys: readonly Service[]) =>
            keys.filter((key) => item.services[key].state === state).length
          const bad = count('attention', serviceOrder)
          const gaps =
            count('disconnected', ['gsc', 'analytics']) + count('pending', ['gsc', 'analytics'])
          return (
            <span className="service-state" data-tone={bad ? 'bad' : gaps ? 'quiet' : 'good'}>
              {!gaps || bad ? <Icon name={bad ? 'error' : 'done'} /> : null}
              {bad ? t('vbIssues', { count: bad }) : gaps ? t('vbOpen', { count: gaps }) : t('vbFine')}
            </span>
          )
        }
        const columns: Column<SiteConnections>[] = [
          {
            id: 'domain',
            title: t('orgWorkspace'),
            mobile: true,
            sort: (item) => item.domain,
            display: (item) => (
              <span className="cell-label">
                <Button
                  variant="link"
                  data-site={item.workspaceId}
                  aria-label={t('vbShow', { domain: item.domain })}
                  aria-expanded={item.workspaceId === open}
                  onClick={() => show(item.workspaceId)}
                >
                  {item.domain}
                </Button>
                <span className="sub">{item.customer ?? t('vbNoCustomer')}</span>
                {brief(item)}
              </span>
            ),
          },
          ...(row
            ? [{ id: 'state', title: t('vbState'), mobile: true, display: summary }]
            : [
                ...columnsOf.map(([key, title]) => ({
                  id: key,
                  title: t(title),
                  sort: () => 0,
                  display: (item: SiteConnections) => cell(item, key),
                })),
              ]),
        ]
        const sites = items.flatMap(
          (item) => data.sites.find((site) => site.workspaceId === item.workspaceId) ?? [],
        )
        return (
          <Panel
            className="site-services"
            title={<CardHead title="vbSites" text="vbSitesText" />}
            tools={<RefreshReports page={page} sites={sites} />}
          >
            <div className="service-tools">
              <Segments
                label={t('vbFilter')}
                value={filter}
                options={[
                  { value: 'all', label: t('vbAll', { count: found.all }) },
                  { value: 'attention', label: t('vbAttention', { count: found.attention }) },
                  { value: 'missing', label: t('vbMissing', { count: found.missing }) },
                ]}
                change={(next) => aim({ filter: next, service })}
              />
              <Select
                label={t('vbService')}
                value={service ?? ''}
                options={[
                  { value: '', label: t('vbEvery') },
                  ...serviceOrder.map((key) => ({ value: key, label: t(services[key].name) })),
                ]}
                change={(next) => aim({ filter, service: next || undefined })}
              />
              <Field
                type="search"
                label={t('vbSearch')}
                value={text}
                change={write}
                maxLength={100}
                autoComplete="off"
              />
            </div>
            <div className="service-split" data-open={!!row}>
              <div ref={table}>
                <DataTable<SiteConnections>
                  caption={t('vbSites')}
                  rows={items}
                  identify={(item) => item.workspaceId}
                  columns={columns}
                  marked={(item) => item.workspaceId === row?.workspaceId}
                  pick={(item) => show(item.workspaceId)}
                  serverSort={{
                    column: order.sort,
                    descending: order.descending,
                    change: (column, descending) => {
                      sort({ sort: column as Order['sort'], descending })
                      turn(1)
                    },
                  }}
                  empty={
                    <Notice
                      title={t(
                        search || filter === 'all'
                          ? 'noHits'
                          : filter === 'attention'
                            ? 'vbNoTrouble'
                            : 'vbNoGap',
                      )}
                      action={
                        <Button
                          onClick={() => {
                            aim({ filter: 'all', service: undefined })
                            write('')
                          }}
                        >
                          {t('vbClear')}
                        </Button>
                      }
                    />
                  }
                />
                {total > size && (
                  <Pager
                    page={at}
                    pageSize={size}
                    sizes={[size]}
                    total={total}
                    change={({ page: next }) => turn(next)}
                    text={pagerText(t, locale)}
                  />
                )}
              </div>
              {row && (
                <SiteDetail key={row.workspaceId} page={page} row={row} start={start} close={close} />
              )}
            </div>
          </Panel>
        )
      }}
    </ResultPanel>
  )
}

// Every connection of one website beside the list. A phone shows it instead of the list.
function SiteDetail({
  page,
  row,
  start,
  close,
}: {
  page: OrganizationPage
  row: SiteConnections
  start: Start
  close: () => void
}) {
  const { t, locale, href, data, openSite, go } = page
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  const site = data.sites.find((item) => item.workspaceId === row.workspaceId)
  const org = page.view.organization
  // Who works on a website is no service to connect, so this one leads to its own page.
  const programs: [Route, Search] = ['/einstellungen', { site: row.workspaceId, s: 'access' }]
  const visit = ([route, search]: [Route, Search]) => {
    if (search.site && site) openSite(site, route, search)
    else go(route, search)
  }
  const all: [Route, Search] = ['/einstellungen', { site: row.workspaceId, s: 'connections' }]
  return (
    <section
      className="service-detail"
      aria-label={row.domain}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close()
      }}
    >
      <header>
        <Button variant="link" className="service-back" icon="left" onClick={close}>
          {t('vbBack')}
        </Button>
        <div>
          <h3 ref={heading} tabIndex={-1}>
            {row.domain}
          </h3>
          <span className="sub">{row.customer ?? t('vbNoCustomer')}</span>
        </div>
        <Button
          variant="ghost"
          className="icon-only"
          icon="close"
          aria-label={t('close')}
          title={t('close')}
          onClick={close}
        />
      </header>
      <ul>
        {serviceOrder.map((key) => {
          const state = serviceState(t, locale, row, key)
          const { icon, name } = services[key]
          const off = row.services[key].state === 'off'
          const label = t(
            state.tone === 'bad' ? 'vbFix' : state.tone === 'open' ? 'vbConnect' : 'vbManage',
          )
          const about = t('vbActionOf', { action: label, name: t(name) })
          return (
            <li key={key}>
              <span className="service-mark">
                <Icon name={icon} />
              </span>
              <span className="cell-label">
                <strong>{t(name)}</strong>
                <span className="service-state" data-tone={state.tone === 'bad' ? 'bad' : 'quiet'}>
                  {state.long}
                </span>
              </span>
              {off || !site
                ? null
                : key === 'programs'
                  ? org.role === 'owner' && (
                      <Button
                        variant="link"
                        aria-label={about}
                        href={href(...programs)}
                        onClick={() => visit(programs)}
                      >
                        {label}
                      </Button>
                    )
                  : site.canManage && (
                      <Button variant="link" aria-label={about} onClick={() => start(key, { row })}>
                        {label}
                      </Button>
                    )}
            </li>
          )
        })}
      </ul>
      {site && (
        <footer>
          <Button
            title={t('vbGoTip', { domain: row.domain })}
            href={href(...all)}
            onClick={() => visit(all)}
          >
            {t('vbGo')}
          </Button>
        </footer>
      )}
    </section>
  )
}
