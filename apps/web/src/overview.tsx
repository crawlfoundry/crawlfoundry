import { measuredWindow } from './monitor-report-data.ts'
import { previousAccount } from './source-measurement.ts'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Badge, Button, Heading, Loading, Notice, Tabs } from '@crawlfoundry/ui'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { exampleTraffic, exampleGoogle } from './analytics-examples.ts'
import { useSourceWindow } from './window-report.tsx'
import { MonitorReport } from './monitor-report.tsx'
import { VisibilityList } from './visibility.tsx'
import { Summary } from './audit.tsx'
import { Progress, Start, useStartState } from './start.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSource, useOverviewData } from './overview-sources.ts'
import { OverviewCards } from './overview-cards.tsx'
import { range } from './analytics-labels.ts'
import { ResultPanel } from './feature-state.tsx'
import { GooglePicker } from './google-picker.tsx'
import { SourcePicker } from './source-picker.tsx'
import { InstallScript, SourceTools, RemoveSource } from './source-install.tsx'
import { GoogleIndex } from './google-index.tsx'
import { BehaviorPanel } from './behavior.tsx'

function Header({
  sample = false,
  period,
  actions,
}: {
  sample?: boolean
  period?: string | undefined
  actions?: ReactNode
}) {
  const { t, site, go } = usePage()
  return (
    <Heading
      title={t('overview')}
      subtitle={
        <span className="ov-subtitle">
          <span>
            {site.displayName ? site.displayName + ' · ' + site.domain : site.domain}
            {sample ? ' · ' + t('msRecent') : period ? ' · ' + period : null}
          </span>
          {sample && (
            <Badge icon="eye" tone="blue">
              {t('msExampleSite')}
            </Badge>
          )}
        </span>
      }
      actions={
        <>
          <Button className="ov-jobs" icon="jobs" onClick={() => go('/dashboard', { ansicht: 'jobs' })}>
            {t('allJobs')}
          </Button>
          {actions}
        </>
      }
    />
  )
}

function Board({ tabs }: { tabs: ReactNode }) {
  const { site, t, locale } = usePage()
  const native = useOverviewData()
  const trafficWindow = useSourceWindow('monitoring', native.traffic, true)
  const searchWindow = useSourceWindow('googleSearch', native.search, true)
  const data = { ...native, traffic: trafficWindow.source, search: searchWindow.source }
  const start = useStartState()
  const current = site.operations[0]
  const problem = data.problem
  const traffic = data.traffic?.snapshot && measuredWindow(data.traffic.snapshot.current)
  const search = data.search?.snapshot && measuredWindow(data.search.snapshot.current)
  const period = traffic ?? search
  const different = traffic && search && (traffic.from !== search.from || traffic.to !== search.to)
  return (
    <div className="stack">
      <Header
        sample={data.sample}
        period={
          different
            ? [
                t('googleSearch') + ' ' + range(t, locale, search),
                t('monitoring') + ' ' + range(t, locale, traffic),
              ].join(' · ')
            : period
              ? range(t, locale, period)
              : undefined
        }
        actions={<Start state={start} />}
      />
      {tabs}
      {current && <Progress job={current} />}
      {trafficWindow.controls && (
        <div>
          <strong>{t('monitoring')}</strong>
          {trafficWindow.controls}
        </div>
      )}
      {searchWindow.controls && (
        <div>
          <strong>{t('googleSearch')}</strong>
          {searchWindow.controls}
        </div>
      )}
      {problem && <LoadProblem error={problem.error} retry={data.retry} />}
      {data.loading ? <Loading label={t('loading')} /> : <OverviewCards data={data} />}
      {site.latest && <Summary result={site.latest} />}
    </div>
  )
}
type Popup =
  | { kind: 'choose' | 'install'; state: SourceState }
  | { kind: 'remove'; state: SourceState; source: Connection }
function Analysis({ kind, tabs }: { kind: 'search' | 'traffic'; tabs: ReactNode }) {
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
  } = useSourceWindow(google ? 'googleSearch' : 'monitoring', state?.source, state?.canRefresh === true)
  const tools = useRef<HTMLDivElement>(null)
  const compact =
    state?.source?.snapshot &&
    !state?.source?.failure &&
    !state?.source?.restored &&
    !previousAccount(state?.source)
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
  return (
    <div className="stack">
      <Header
        sample={state?.source === null}
        period={report && range(t, locale, measuredWindow(report.current))}
        actions={
          compact ? (
            <Button
              variant="ghost"
              icon="link"
              onClick={() => {
                tools.current?.focus({ preventScroll: true })
                tools.current?.scrollIntoView({ block: 'center' })
              }}
            >
              {t('vsSettings')}
            </Button>
          ) : (
            setup
          )
        }
      />
      {tabs}
      <ResultPanel query={query}>
        {(state) => {
          const { source } = state
          if (!source) return <MonitorReport data={google ? exampleGoogle : exampleTraffic} sample />
          const emptySearch = google && !source.snapshot && source.failure === 'empty'
          const controls = (
            <SourceTools
              state={state}
              source={source}
              show={() => set({ kind: 'install', state })}
              remove={() => set({ kind: 'remove', state, source })}
              renew={() => set({ kind: 'choose', state })}
            />
          )
          return (
            <>
              {!compact && controls}
              {periodTools}
              {report ? (
                <MonitorReport
                  key={report.current.period.from}
                  data={report}
                  source={source}
                  saved={saved}
                  canRefresh={state.canRefresh === true && !previousAccount(source)}
                />
              ) : alternate ? null : source.loading ? (
                <Loading label={t('scFirst')} />
              ) : emptySearch ? (
                <Notice icon="search" title={t('giReady')} description={t('giNoWeb')} />
              ) : (
                <Notice title={t('scWaiting')} />
              )}
              {compact && (
                <div ref={tools} tabIndex={-1} className="visitor-controls stack compact">
                  {controls}
                </div>
              )}
              {!alternate && source.provider === 'tracking' && !source.restored && source.receivedAt && (
                <BehaviorPanel id={source.id} />
              )}
            </>
          )
        }}
      </ResultPanel>
      {google && <GoogleIndex state={state} />}
      {returning && !popup && (
        <GooglePicker
          provider={google ? 'gsc' : 'ga4'}
          close={close}
          complete={close}
          state={returning}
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
  const tabs = (
    <Tabs
      selected={selected}
      label={t('overview')}
      items={items}
      change={(id) => openSite(site, '/uebersicht', { tab: id === 'overview' ? undefined : id })}
    />
  )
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
      <Header />
      {tabs}
      {selected === 'ki' && visibility ? (
        <VisibilityList overview />
      ) : (
        <Notice title={t('notAvailable')} />
      )}
    </div>
  )
}
