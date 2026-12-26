import { previousAccount } from './source-measurement.ts'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
  Loading,
  Notice,
  PageHeader,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { useSourceWindow } from './window-report.tsx'
import { MonitorReport } from './monitor-report.tsx'
import { SearchBeside, useBingBeside } from './search-beside.tsx'
import { BingReturn } from './bing-connection.tsx'
import { LoadProblem } from './evidence.tsx'
import { OverviewAi } from './overview-ai.tsx'
import { Goals } from './goals.tsx'
import { useSource, useOverviewData } from './overview-sources.ts'
import { OverviewCards } from './overview-cards.tsx'
import { useOwnProfile } from './overview-profile.tsx'
import { ResultPanel } from './feature-state.tsx'
import { GooglePicker } from './google-picker.tsx'
import { SourcePicker } from './source-picker.tsx'
import {
  InstallScript,
  RemoveSource,
  SourceConnection,
  SourceStatus,
  sourceNeedsAttention,
  sourceSummary,
  useSourceRefresh,
} from './source-install.tsx'
import { GoogleIndex } from './google-index.tsx'
import { BehaviorPanel } from './behavior.tsx'
import { SpanPicker } from './period-header.tsx'
import { showsOverviewPeriod } from './period.ts'

// The period of all tabs. A longer one shows what is stored and loads the rest.
function OverviewPeriod({ shown }: { shown?: boolean | undefined }) {
  const { t, search, site, go, path } = usePage()
  if (!(shown ?? showsOverviewPeriod({ search, site }))) return null
  return (
    <SpanPicker
      t={t}
      label={search.tab ? 'gpWindow' : 'prLabel'}
      value={search.zeit}
      // Paging and a chosen part belong to one period.
      change={(zeit) =>
        go(path, {
          ...{ ...search, zeit, page: undefined },
          ...{ glFrom: undefined, glTo: undefined, glUnit: undefined },
        })
      }
    />
  )
}

type OverviewTabs = HeaderTabs<Tab>
function Header({
  actions,
  tabs,
  period,
}: {
  actions?: ReactNode
  tabs: OverviewTabs
  // Set by a tab that knows itself whether there is something to choose a period for.
  period?: boolean
}) {
  const { t, go } = usePage()
  return (
    <PageHeader
      title={t('overview')}
      tabs={tabs}
      context={<OverviewPeriod shown={period} />}
      actions={
        <>
          <Button
            className="icon-only"
            icon="jobs"
            data-help="jobs"
            aria-label={t('allJobs')}
            title={t('allJobs')}
            onClick={() => go('/dashboard', { ansicht: 'jobs' })}
          />
          {actions}
        </>
      }
    />
  )
}

function Board({ tabs }: { tabs: OverviewTabs }) {
  const { t } = usePage()
  const native = useOverviewData()
  const trafficWindow = useSourceWindow('monitoring', native.traffic, true, true)
  const searchWindow = useSourceWindow('googleSearch', native.search, true, true)
  const profile = useOwnProfile()
  const data = { ...native, traffic: trafficWindow.source, search: searchWindow.source }
  return (
    <div className="stack">
      <Header tabs={tabs} />
      {trafficWindow.controls}
      {searchWindow.controls}
      {data.loading || profile.loading ? (
        <Loading label={t('loading')} />
      ) : (
        <OverviewCards data={data} profile={profile.figures} />
      )}
    </div>
  )
}
type Popup =
  | { kind: 'choose' | 'install' | 'connection'; state: SourceState }
  | { kind: 'remove'; state: SourceState; source: Connection }
function Analysis({ kind, tabs }: { kind: 'search' | 'traffic'; tabs: OverviewTabs }) {
  const { t, site, search, go, locale } = usePage()
  const google = kind === 'search'
  const query = useSource(google ? 'googleSearch' : 'monitoring')
  const [popup, set] = useState<Popup>()
  // A refresh emits a new site revision before the connect request may return.
  // Keep the dialog alive until the mutation settles, within this access grant.
  const [returning, arrive] = useState<{ state: SourceState; consent: string }>()
  // The consent return is taken from the address once. A reload, or a remount after
  // the connection changed the access scope, then cannot open it again.
  const consent = search.google
  const data = query.data
  useLayoutEffect(() => {
    if (!consent || !data) return
    if (data.canManage) arrive((open) => open ?? { state: data, consent })
    go('/uebersicht', { site: site.workspaceId, tab: search.tab }, true)
  }, [consent, data, go, site.workspaceId, search.tab])
  const close = () => {
    set(undefined)
    arrive(undefined)
  }
  const state = query.isSuccess ? query.data : undefined
  const {
    report,
    controls: periodTools,
    saved,
    alternate,
    partial,
  } = useSourceWindow(
    google ? 'googleSearch' : 'monitoring',
    state?.source,
    state?.canRefresh === true,
    true,
  )
  const bing = useBingBeside(google, state?.canManage === true)
  const sync = useSourceRefresh(state, state?.source)
  const connected = state?.source
  const setup =
    state && !state.source && state.canManage && (google || state.providers.length > 0) ? (
      <Button variant="primary" icon="link" onClick={() => set({ kind: 'choose', state })}>
        {t(google ? (state.providers.length ? 'msSearchSetup' : 'gcSetup') : 'msMonitorSetup')}
      </Button>
    ) : undefined
  // The connection lives behind one icon: its tooltip names the source and its
  // last report, the dialog holds the daily fetch and every action.
  const connection =
    state && connected ? (
      <Button
        className={
          'icon-only source-link' + (sourceNeedsAttention(state, connected) ? ' attention' : '')
        }
        icon={sync.pending ? 'loading' : 'link'}
        aria-label={t('drConnection') + ' · ' + sourceSummary(t, locale, connected)}
        title={t('drConnection') + ' · ' + sourceSummary(t, locale, connected)}
        onClick={() => set({ kind: 'connection', state })}
      />
    ) : undefined
  // What stands there while a connected source has no report.
  function waiting(source: Connection) {
    if (alternate) return <Loading label={t('loading')} />
    if (source.loading) return <Loading label={t('scFirst')} />
    if (google && !source.snapshot && source.failure === 'empty')
      return <Notice icon="search" title={t('giReady')} description={t('giNoWeb')} />
    return <Notice title={t('scWaiting')} />
  }
  function besideGoogle(state: SourceState, waiting: ReactNode) {
    if (!bing.shown) return null
    const { source } = state
    return (
      <SearchBeside
        bing={bing.shown}
        manages={state.canManage}
        report={report?.kind === 'search' ? report : undefined}
        source={source ?? undefined}
        saved={saved}
        partial={partial}
        canRefresh={state.canRefresh === true && !!source && !previousAccount(source)}
        waiting={waiting}
      >
        <GoogleIndex state={state} compact />
      </SearchBeside>
    )
  }
  return (
    <div className="stack">
      <Header actions={connection} tabs={tabs} {...(bing.connected ? { period: true } : {})} />
      {google && <BingReturn />}
      {bing.query.isError && <LoadProblem query={bing.query} />}
      <ResultPanel query={query}>
        {(state) => {
          const { source } = state
          if (google && bing.query.isPending) return <Loading label={t('loading')} />
          const empty = <SourceEmpty google={google} setup={setup} manages={state.canManage} />
          if (!source && !bing.shown) return empty
          if (!source) return besideGoogle(state, empty)
          return (
            <>
              <SourceStatus
                state={state}
                source={source}
                install={state.canManage ? () => set({ kind: 'install', state }) : undefined}
              />
              {sync.problem}
              {periodTools}
              {bing.shown ? (
                besideGoogle(state, waiting(source))
              ) : report ? (
                <MonitorReport
                  key={report.current.period.from}
                  data={report}
                  source={source}
                  saved={saved}
                  partial={partial}
                  canRefresh={state.canRefresh === true && !previousAccount(source)}
                />
              ) : (
                waiting(source)
              )}
              {!alternate && source.provider === 'tracking' && !source.restored && source.receivedAt && (
                <BehaviorPanel id={source.id} />
              )}
            </>
          )
        }}
      </ResultPanel>
      {google && !bing.shown && <GoogleIndex state={state} compact />}
      {returning && !popup && (
        <GooglePicker
          provider={google ? 'gsc' : 'ga4'}
          close={close}
          complete={close}
          state={returning.state}
          consent={returning.consent}
        />
      )}
      {popup?.kind === 'connection' && state?.source && (
        <SourceConnection
          state={state}
          source={state.source}
          sync={sync}
          show={() => set({ kind: 'install', state })}
          renew={() => set({ kind: 'choose', state })}
          remove={() => state.source && set({ kind: 'remove', state, source: state.source })}
          close={close}
        />
      )}
      {popup?.kind === 'choose' && (
        <SourcePicker
          state={popup.state}
          close={close}
          complete={(state) => {
            if (state.install) set({ kind: 'install', state })
            else close()
          }}
        />
      )}
      {popup?.kind === 'install' && <InstallScript initial={popup.state} close={close} />}
      {popup?.kind === 'remove' && (
        <RemoveSource state={popup.state} source={popup.source} close={close} />
      )}
    </div>
  )
}
// No source yet: the report's shape with the connection as the one step.
function SourceEmpty({
  google,
  setup,
  manages,
}: {
  google: boolean
  setup: ReactNode
  manages: boolean
}) {
  const { t } = usePage()
  const lock = useLocked(!setup && !manages, 'settings')
  const values = google
    ? [t('msClicks'), t('msImpressions'), t('dbCTR'), t('msPosition')]
    : [t('msVisitors'), t('msViews'), t('dbBounce'), t('dbDuration')]
  return (
    <EmptyState
      state={setup ? 'connect' : 'locked'}
      backdrop={
        <>
          <GhostKpis labels={values} />
          <GhostChart label={google ? t('dbSearch') : t('msVisitors')} />
          <GhostGrid columns="1fr 1fr">
            <GhostTable
              label={google ? t('ovGhostQueries') : t('ovGhostSources')}
              columns={[google ? t('ovGhostQueries') : t('ovGhostSources'), values[0] ?? '']}
              rows={4}
            />
            <GhostTable
              label={t('ovGhostPages')}
              columns={[t('ovGhostPages'), values[0] ?? '']}
              rows={4}
            />
          </GhostGrid>
        </>
      }
      title={t(google ? 'ovEsSearch' : 'ovEsTraffic')}
      // With the right to connect, only a source of the installation is missing.
      ask={!setup && manages ? <p className="es-note">{t('esProviderOperator')}</p> : lock.ask}
      action={setup}
      fine={setup ? t('esFree') : undefined}
    />
  )
}
type Tab = 'overview' | 'besucher' | 'ziele' | 'google' | 'ki'
export function Overview() {
  const { t, site, openSite, search, go } = usePage()
  // The agents moved into the Action Center. An old link opens them there.
  const agents = search.tab === 'agenten'
  useLayoutEffect(() => {
    if (agents) go('/action', { site: site.workspaceId, action: 'agenten' }, true)
  }, [agents, go, site.workspaceId])
  const selected: Tab = !search.tab || search.tab === 'agenten' ? 'overview' : search.tab
  const items: { id: Tab; label: string }[] = [{ id: 'overview', label: t('overviewTab') }]
  const visitors = site.modules?.includes('monitoring')
  const google = site.modules?.includes('googleSearch')
  const visibility = site.modules?.includes('visibility')
  if (visitors)
    items.push({ id: 'besucher', label: t('monitoring') }, { id: 'ziele', label: t('goals') })
  if (google) items.push({ id: 'google', label: t('sbTab') })
  if (visibility) items.push({ id: 'ki', label: t('visibility') })
  const tabs: OverviewTabs = {
    selected,
    label: t('overview'),
    items,
    change: (id) => openSite(site, '/uebersicht', { tab: id === 'overview' ? undefined : id }),
  }
  if (selected === 'overview') return <Board tabs={tabs} />
  if ((selected === 'google' && google) || (selected === 'besucher' && visitors)) {
    return (
      <Analysis
        key={[selected, site.accessRevision].join('/')}
        kind={selected === 'google' ? 'search' : 'traffic'}
        tabs={tabs}
      />
    )
  }
  if (selected === 'ziele' && visitors)
    return <Goals key={site.accessRevision} head={(period) => <Header tabs={tabs} period={period} />} />
  if (selected === 'ki' && visibility)
    return (
      <OverviewAi key={site.accessRevision} head={(period) => <Header tabs={tabs} period={period} />} />
    )
  return (
    <div className="stack">
      <Header tabs={tabs} />
      <Notice title={t('notAvailable')} />
    </div>
  )
}
