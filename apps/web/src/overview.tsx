import { previousAccount } from './source-measurement.ts'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import {
  Badge,
  Button,
  Loading,
  Notice,
  PageHeader,
  PeriodPicker,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import { reportSpans } from '@crawlfoundry/contracts/monitoring'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { exampleTraffic, exampleGoogle } from './analytics-examples.ts'
import { useSourceWindow } from './window-report.tsx'
import { MonitorReport } from './monitor-report.tsx'
import { VisibilityList } from './visibility.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSource, useOverviewData } from './overview-sources.ts'
import { OverviewCards } from './overview-cards.tsx'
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
import { periodName } from './dashboard-periods.tsx'
import { selectedSpan, showsOverviewPeriod } from './period.ts'

const shortSpans = {
  7: 'ovSpan7',
  30: 'ovSpan30',
  60: 'ovSpan60',
  90: 'ovSpan90',
  180: 'ovSpan180',
  365: 'ovSpan365',
  480: 'ovSpan480',
} as const

// The period of all three tabs. A longer one shows what is stored and loads the rest.
function OverviewPeriod() {
  const { t, search, site, go, path } = usePage()
  if (!showsOverviewPeriod({ search, site })) return null
  const span = selectedSpan(search.zeit)
  return (
    <PeriodPicker
      label={t(search.tab ? 'gpWindow' : 'dbRange')}
      value={String(reportSpans.find((n) => n === span) ?? 30) as `${(typeof reportSpans)[number]}`}
      shortFold
      options={reportSpans.map((n) => ({
        value: `${n}` as const,
        label: t(shortSpans[n]),
        title: periodName(t, n),
      }))}
      // Paging belongs to one period.
      change={(zeit) => go(path, { ...search, zeit, page: undefined })}
    />
  )
}

type OverviewTabs = HeaderTabs<Tab>
function Header({
  sample = false,
  actions,
  tabs,
}: {
  sample?: boolean
  actions?: ReactNode
  tabs: OverviewTabs
}) {
  const { t, go } = usePage()
  return (
    <PageHeader
      title={t('overview')}
      tabs={tabs}
      context={
        sample ? (
          <Badge icon="eye" tone="blue">
            {t('msExampleSite')}
          </Badge>
        ) : (
          <OverviewPeriod />
        )
      }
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
  const data = { ...native, traffic: trafficWindow.source, search: searchWindow.source }
  const problem = data.problem
  return (
    <div className="stack">
      <Header sample={data.sample} tabs={tabs} />
      {trafficWindow.controls}
      {searchWindow.controls}
      {problem && <LoadProblem error={problem.error} retry={data.retry} />}
      {data.loading ? <Loading label={t('loading')} /> : <OverviewCards data={data} />}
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
  const [returned, arrive] = useState<SourceState>()
  const returning = search.google ? returned : undefined
  useLayoutEffect(() => {
    if (search.google && query.data?.canManage && !returned) arrive(query.data)
  }, [search.google, query.data, returned])
  const close = () => {
    set(undefined)
    if (search.google) go('/uebersicht', { site: site.workspaceId, tab: search.tab }, true)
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
  const sync = useSourceRefresh(state, state?.source)
  const connected = state?.source
  const setup =
    state && !state.source && state.canManage && (google || state.providers.length > 0) ? (
      <Button
        variant={popup || returning || !state.providers.length ? 'plain' : 'primary'}
        icon="link"
        onClick={() => set({ kind: 'choose', state })}
      >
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
  return (
    <div className="stack">
      <Header sample={state?.source === null} actions={connection ?? setup} tabs={tabs} />
      <ResultPanel query={query}>
        {(state) => {
          const { source } = state
          if (!source) return <MonitorReport data={google ? exampleGoogle : exampleTraffic} sample />
          const emptySearch = google && !source.snapshot && source.failure === 'empty'
          return (
            <>
              <SourceStatus
                state={state}
                source={source}
                install={state.canManage ? () => set({ kind: 'install', state }) : undefined}
              />
              {sync.problem}
              {periodTools}
              {report ? (
                <MonitorReport
                  key={report.current.period.from}
                  data={report}
                  source={source}
                  saved={saved}
                  partial={partial}
                  canRefresh={state.canRefresh === true && !previousAccount(source)}
                />
              ) : alternate ? (
                <Loading label={t('loading')} />
              ) : source.loading ? (
                <Loading label={t('scFirst')} />
              ) : emptySearch ? (
                <Notice icon="search" title={t('giReady')} description={t('giNoWeb')} />
              ) : (
                <Notice title={t('scWaiting')} />
              )}
              {!alternate && source.provider === 'tracking' && !source.restored && source.receivedAt && (
                <BehaviorPanel id={source.id} />
              )}
            </>
          )
        }}
      </ResultPanel>
      {google && <GoogleIndex state={state} compact />}
      {returning && !popup && (
        <GooglePicker
          provider={google ? 'gsc' : 'ga4'}
          close={close}
          complete={close}
          state={returning}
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
type Tab = 'overview' | 'besucher' | 'google' | 'ki'
export function Overview() {
  const { t, site, openSite, search } = usePage()
  const selected = search.tab === 'agenten' ? 'overview' : (search.tab ?? 'overview')
  const items: { id: Tab; label: string }[] = [{ id: 'overview', label: t('overviewTab') }]
  const visitors = site.modules?.includes('monitoring')
  const google = site.modules?.includes('googleSearch')
  const visibility = site.modules?.includes('visibility')
  if (visitors) items.push({ id: 'besucher', label: t('monitoring') })
  if (google) items.push({ id: 'google', label: t('googleSearch') })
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
        key={[selected, search.google, site.accessRevision].join('/')}
        kind={selected === 'google' ? 'search' : 'traffic'}
        tabs={tabs}
      />
    )
  }
  return (
    <div className="stack">
      <Header tabs={tabs} />
      {selected === 'ki' && visibility ? (
        <VisibilityList overview />
      ) : (
        <Notice title={t('notAvailable')} />
      )}
    </div>
  )
}
