import { offersMonitoring, previousAccount } from './source-measurement.ts'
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
  ToolButton,
  type Compare,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { useSourceWindow } from './window-report.tsx'
import { MonitorReport } from './monitor-report.tsx'
import { SearchBeside, useBingBeside } from './search-beside.tsx'
import { LoadProblem } from './evidence.tsx'
import { OverviewAi } from './overview-ai.tsx'
import { Goals } from './goals.tsx'
import { useSource, useOverviewData } from './overview-sources.ts'
import { OverviewCards } from './overview-cards.tsx'
import { useOwnProfile } from './overview-profile.tsx'
import { ResultPanel } from './feature-state.tsx'
import { useConnect, windowOf } from './connect-visit.ts'
import {
  InstallScript,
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
import { overviewAgainst } from './comparison.ts'
import { useOverviewCompare } from './overview-comparison.tsx'

// The period of all tabs. A longer one shows what is stored and loads the rest.
function OverviewPeriod({ compare }: { compare: Compare }) {
  const { t, search, go, path } = usePage()
  return (
    <SpanPicker
      t={t}
      label={search.tab ? 'gpWindow' : 'prLabel'}
      value={search.zeit}
      compare={compare}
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
  const { t, go, search, site } = usePage()
  const { compare, told } = useOverviewCompare()
  const shown = period ?? showsOverviewPeriod({ search, site })
  return (
    <>
      <PageHeader
        title={t('overview')}
        tabs={tabs}
        period={shown && <OverviewPeriod compare={compare} />}
        actions={
          <>
            {actions}
            <ToolButton
              icon="jobs"
              data-help="jobs"
              label={t('allJobs')}
              onClick={() => go('/dashboard', { ansicht: 'jobs' })}
            />
          </>
        }
      />
      {shown && told}
    </>
  )
}

function Board({ tabs }: { tabs: OverviewTabs }) {
  const page = usePage()
  const { t } = page
  const against = overviewAgainst(page)
  const native = useOverviewData()
  const trafficWindow = useSourceWindow('monitoring', native.traffic, true, true, against)
  const searchWindow = useSourceWindow('googleSearch', native.search, true, true, against)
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
type Popup = { kind: 'install' | 'connection'; state: SourceState }
function Analysis({ kind, tabs }: { kind: 'search' | 'traffic'; tabs: OverviewTabs }) {
  const page = usePage()
  const { t, locale, go, path, search } = page
  const against = overviewAgainst(page)
  const google = kind === 'search'
  const query = useSource(google ? 'googleSearch' : 'monitoring')
  const [popup, set] = useState<Popup>()
  const connect = useConnect()
  const close = () => set(undefined)
  const state = query.isSuccess ? query.data : undefined
  const {
    report,
    controls: periodTools,
    loading,
    saved,
    alternate,
    partial,
  } = useSourceWindow(
    google ? 'googleSearch' : 'monitoring',
    state?.source,
    state?.canRefresh === true,
    true,
    against,
  )
  const bing = useBingBeside(google, state?.canManage === true)
  const sync = useSourceRefresh(state, state?.source)
  const connected = state?.source
  const setup =
    state && !state.source && state.canManage && (google || offersMonitoring(state)) ? (
      <Button variant="primary" icon="link" onClick={() => connect(google ? 'google' : 'visitors')}>
        {t(google ? (state.providers.length ? 'gcConnect' : 'gcSetup') : 'msMonitorSetup')}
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
    if (alternate) {
      if (periodTools) return null
      if (loading) return <Loading label={t('loading')} />
      return (
        <Notice
          title={t('vsWindowMissing')}
          description={t('vsWindowHelp')}
          action={
            <Button onClick={() => go(path, { ...search, zeit: '30', page: undefined })}>
              {t('vsMonth')}
            </Button>
          }
        />
      )
    }
    if (source.loading) return <Loading label={t('scFirst')} />
    if (google && !source.snapshot && source.failure === 'empty')
      return <Notice icon="search" title={t('giReady')} description={t('giNoWeb')} />
    return <Notice title={t('scWaiting')} />
  }
  // Another comparison changes the earlier figures only. It stays the source's own report,
  // so its tables stay too.
  const compared = (source: Connection) =>
    alternate || !report ? source : { ...source, snapshot: report }
  function besideGoogle(state: SourceState, waiting: ReactNode) {
    if (!bing.shown) return null
    const source = state.source && compared(state.source)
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
      {bing.query.isError && <LoadProblem query={bing.query} />}
      <ResultPanel query={query}>
        {(state) => {
          const { source } = state
          if (google && bing.query.isPending) return <Loading label={t('loading')} />
          const empty = <SourceEmpty google={google} setup={setup} state={state} />
          if (!source && !bing.shown) return empty
          if (!source) return besideGoogle(state, empty)
          return (
            <>
              <SourceStatus
                state={state}
                source={source}
                install={state.canManage ? () => set({ kind: 'install', state }) : undefined}
                fix={state.canManage ? () => connect(...windowOf(source.provider)) : undefined}
              />
              {sync.problem}
              {periodTools}
              {bing.shown ? (
                besideGoogle(state, waiting(source))
              ) : report ? (
                <MonitorReport
                  key={report.current.period.from}
                  data={report}
                  source={compared(source)}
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
      {popup?.kind === 'connection' && state?.source && (
        <SourceConnection
          state={state}
          source={state.source}
          sync={sync}
          show={() => set({ kind: 'install', state })}
          manage={() => {
            close()
            if (connected) connect(...windowOf(connected.provider))
          }}
          close={close}
        />
      )}
      {popup?.kind === 'install' && state?.source && state.source.id === popup.state.source?.id && (
        <InstallScript key={state.install?.proof} initial={state} close={close} />
      )}
    </div>
  )
}
// No source yet: the report's shape with the connection as the one step.
function SourceEmpty({
  google,
  setup,
  state,
}: {
  google: boolean
  setup: ReactNode
  state: SourceState
}) {
  const { t } = usePage()
  const manages = state.canManage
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
      fine={setup && !state.connect ? t('esFree') : undefined}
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
  const selected: Tab =
    !search.tab || search.tab === 'agenten' || search.tab === 'budget' ? 'overview' : search.tab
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
