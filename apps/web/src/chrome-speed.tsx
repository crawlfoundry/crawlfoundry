import { useMemo, useState, type ReactNode } from 'react'
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
  Layers,
  Panel,
  Segments,
  type Column,
} from '@crawlfoundry/ui'
import { useQueryClient } from '@tanstack/react-query'
import { speedLicense, speedState, type ChromeSpeed } from '@crawlfoundry/contracts/chrome-speed'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { coreMetrics } from '@crawlfoundry/contracts/vitals'
import { formatDay } from './analytics-labels.ts'
import { usePerformance } from './audit-performance-lab.tsx'
import {
  perMetric,
  placeOf,
  sinceOf,
  speedBoard,
  speedDevice,
  speedNames,
  type SpeedMetric,
  type SpeedRow,
} from './chrome-speed-data.ts'
import { speedAxis } from './chrome-speed-axis.ts'
import { useSpeedFetch } from './chrome-speed-fetch.tsx'
import { SpeedPagesPanel } from './chrome-speed-pages.tsx'
import { SpeedCards, SpeedDelta, SpeedScale, SpeedState, type SpeedCard } from './chrome-speed-parts.tsx'
import { CompetitorPool } from './competitor-pool.tsx'
import { LineChart } from './competitors-chart.tsx'
import { DomainName } from './competitors-parts.tsx'
import { displayDate, usePage, type Search } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import {
  CompareAgain,
  ComparedSites,
  useSiteComparison,
  type SiteComparisonState,
} from './site-comparison.tsx'

export function useChromeSpeed(active = true) {
  const { client } = usePage()
  return useSiteQuery(['chrome-speed-compare'], (signal) => client.compareChromeSpeed(signal), active)
}
export const speedKnown = (data: ChromeSpeed | undefined) =>
  data?.hosts.some(({ readings }) => readings.length > 0) === true

// What real visitors with Chrome wait on this website, beside its competitors and beside the
// lab. children: the visitors the website measures itself, measured: whether there are any.
export function RealVisitors({
  run,
  measured,
  children,
}: {
  run: AuditSummary | null | undefined
  measured: boolean
  children: ReactNode
}) {
  const { t } = usePage()
  const speed = useChromeSpeed()
  return (
    <div className="stack as-root pf-root rv">
      <ResultPanel query={speed}>
        {(data) => {
          const own = data.hosts.find((host) => host.own)
          if (data.hosts.some(({ readings }) => readings.some(({ weeks }) => weeks.length)))
            return (
              <Board data={data} run={run}>
                {children}
              </Board>
            )
          // The visitors of the website itself come first when only they are known.
          if (!data.ready && measured)
            return (
              <>
                {children}
                <Panel className="pf-quiet" title={t('csTitle')}>
                  <p className="sub">{t('csState_not_set_up')}</p>
                  <SpeedSetUp />
                </Panel>
              </>
            )
          return (
            <>
              <SpeedEmpty
                data={data}
                primary={!run}
                state={speedState(
                  data.ready,
                  own?.readings.find(({ device }) => device === 'all'),
                )}
              />
              {children}
            </>
          )
        }}
      </ResultPanel>
    </div>
  )
}

// Only the operator can store the free key, right here.
function SpeedSetUp() {
  const { t, data } = usePage()
  const cache = useQueryClient()
  const [open, setOpen] = useState(false)
  if (!data.directory?.operator) return null
  return (
    <>
      <Button icon="plug" onClick={() => setOpen(true)}>
        {t('prvSetUp')}
      </Button>
      {open && (
        <ProviderSetUp
          kind="crux"
          close={() => {
            setOpen(false)
            cache
              .invalidateQueries({
                predicate: ({ queryKey }) => queryKey.includes('chrome-speed-compare'),
              })
              .catch(() => undefined)
          }}
        />
      )}
    </>
  )
}

// primary: with a finished crawl the head of the tab holds the main action.
function SpeedEmpty({
  data,
  state,
  primary,
}: {
  data: ChromeSpeed
  state: ReturnType<typeof speedState>
  primary: boolean
}) {
  const { t } = usePage()
  const { fetch, pending, problem, toast } = useSpeedFetch()
  const lock = useLocked(!data.mayRun)
  const open = data.ready && data.mayRun
  return (
    <>
      {problem}
      <EmptyState
        state={
          !data.ready ? 'empty' : !data.mayRun ? 'locked' : state === 'never_read' ? 'start' : 'empty'
        }
        title={t(state === 'too_few_visits' ? 'csFewTitle' : 'csEmpty')}
        note={state === 'never_read' || state === 'measured' ? undefined : t(`csState_${state}`)}
        ask={data.ready ? lock.ask : undefined}
        action={
          !data.ready ? (
            <SpeedSetUp />
          ) : (
            open && (
              <Button
                {...(primary && { variant: 'primary' })}
                icon={pending ? 'loading' : 'refresh'}
                disabled={pending}
                onClick={() => fetch({ all: 'hosts' })}
              >
                {t(pending ? 'csLoading' : 'csLoad')}
              </Button>
            )
          )
        }
        fine={open ? t('csFree') : undefined}
        backdrop={
          <>
            <GhostKpis labels={coreMetrics.map((metric) => metric.toUpperCase())} />
            <GhostGrid columns="1.6fr 1fr">
              <GhostChart label={t('csCourse')} />
              <GhostTable label={t('csCompare')} columns={[t('csWebsite'), 'LCP']} rows={5} />
            </GhostGrid>
          </>
        }
      />
      {toast}
    </>
  )
}

function useLabMedians(run: AuditSummary | null | undefined): Record<SpeedMetric, number | null> {
  const summary = usePerformance(
    run?.auditId ?? ('' as AuditSummary['auditId']),
    { part: 'summary' },
    !!run,
  )
  const lab = summary.data?.summary.lab
  // A lab has no visitors who type or click.
  return { lcp: lab?.lcp.median ?? null, inp: null, cls: lab?.cls.median ?? null }
}

function Board({
  data,
  run,
  children,
}: {
  data: ChromeSpeed
  run: AuditSummary | null | undefined
  children: ReactNode
}) {
  const { t, locale, search, go } = usePage()
  const device = speedDevice(search.device)
  const metric = search.spMetric ?? 'lcp'
  const board = useMemo(() => speedBoard(data, device), [data, device])
  const [focus, setFocus] = useState<string>()
  const lab = useLabMedians(run)
  const compared = useSiteComparison()
  const { own, days, rows } = board
  const set = (next: Partial<Search>) => go('/audit', { ...search, ...next }, true)
  const missing = own?.state === 'measured' ? undefined : own && t(`csShort_${own.state}`)
  const cards = perMetric((name): SpeedCard => {
    const found = own?.metrics[name]
    return {
      value: found?.value ?? null,
      reason: missing,
      lab: lab[name],
      change: found?.change ?? null,
      since: found && sinceOf(days, found.course),
      place: placeOf(board, name),
    }
  })
  const lines = rows
    .map(({ host, side, metrics }) => ({ key: host, side, values: metrics[metric].course }))
    .filter(({ values }) => values.some((value) => value !== null))
  const chosen = lines.some(({ key }) => key === focus) ? focus : undefined
  const checked = Math.max(0, ...rows.map(({ reading }) => reading?.checkedAt ?? 0))
  const period = own?.newest ?? rows.find(({ newest }) => newest)?.newest
  return (
    <>
      <SpeedCards
        cards={cards}
        selected={metric}
        change={(spMetric) => set({ spMetric })}
        labTitle={t('csLabTitle')}
      />
      <div className="rv-top">
        <Panel
          className="rv-chart"
          title={t('csTitle')}
          tools={
            <span className="sub rv-sub">
              {metric.toUpperCase()}, {t(speedNames[metric])}
            </span>
          }
        >
          <LineChart
            days={days}
            lines={lines}
            dayText={(day) => formatDay(day, locale, false)}
            height={355}
            width={620}
            label={t('csCourseOf', { metric: metric.toUpperCase() })}
            active={chosen}
            {...speedAxis(
              metric,
              lines.flatMap(({ values }) => values),
              t,
              locale,
            )}
          />
        </Panel>
        <Comparison
          compared={compared}
          data={data}
          rows={rows}
          metric={metric}
          since={days[0]}
          focus={chosen}
          setFocus={setFocus}
        />
      </div>
      <SpeedPagesPanel days={days} site={own} />
      {children}
      <p className="hint rv-source">
        {checked > 0 && t('csAsOf', { date: displayDate(checked, locale) }) + ' '}
        {period &&
          t('csSpan', { from: formatDay(period.from, locale), to: formatDay(period.to, locale) }) + ' '}
        {compared.query.data?.comparison &&
          t('pgcReadAt', { date: displayDate(compared.query.data.comparison.startedAt, locale) }) + ' '}
        {t('csThreeOfFour')}{' '}
        <a href={speedLicense.url} target="_blank" rel="noreferrer">
          {speedLicense.name}
        </a>
        {', ' + speedLicense.license}
      </p>
    </>
  )
}

// The choice of competitors. Their loading times are free and arrive at once.
function Rivals({ changed }: { changed: () => void }) {
  const { t } = usePage()
  const [state, setState] = useState<'open' | 'changed'>()
  return (
    <>
      <Button icon="plus" onClick={() => setState('open')}>
        {t('csRivals')}
      </Button>
      {state && (
        <Dialog
          title={t('csRivals')}
          closeLabel={t('close')}
          settled
          close={() => {
            setState(undefined)
            if (state === 'changed') changed()
          }}
        >
          <CompetitorPool source="analysis" window changed={() => setState('changed')} />
        </Dialog>
      )}
    </>
  )
}

function Comparison({
  compared,
  data,
  rows,
  metric,
  since,
  focus,
  setFocus,
}: {
  compared: SiteComparisonState
  data: ChromeSpeed
  rows: SpeedRow[]
  metric: SpeedMetric
  since: string | undefined
  focus: string | undefined
  setFocus: (host: string | undefined) => void
}) {
  const { t, locale, search, go } = usePage()
  const { fetch, pending, problem, toast } = useSpeedFetch()
  const [sort, setSort] = useState({ column: 'value', descending: false })
  const view = search.spBeside ?? 'speed'
  const rivals = (
    <Rivals
      changed={() => {
        if (data.ready) fetch({ all: 'hosts' })
        compared.reload()
      }}
    />
  )
  const order = (row: SpeedRow) =>
    sort.column === 'change'
      ? row.metrics[metric].change
      : sort.column === 'value'
        ? (row.metrics[metric].value?.p75 ?? null)
        : row.host
  const sorted = rows.toSorted((a, b) => {
    const [x, y] = [order(a), order(b)]
    if (x === y) return 0
    if (x === null || y === null) return x === null ? 1 : -1
    return x < y === sort.descending ? 1 : -1
  })
  const columns: Column<SpeedRow>[] = [
    {
      id: 'name',
      title: t('csWebsite'),
      mobile: true,
      sort: () => 0,
      display: ({ host, side, state }) => (
        <div className="rv-name">
          <Button
            variant="link"
            aria-pressed={focus === host}
            title={t('csHighlight')}
            disabled={state !== 'measured'}
            onClick={() => setFocus(focus === host ? undefined : host)}
          >
            <DomainName side={side} />
          </Button>
          {state !== 'measured' && <SpeedState>{t(`csShort_${state}`)}</SpeedState>}
        </div>
      ),
    },
    {
      id: 'value',
      title: metric.toUpperCase(),
      mobile: true,
      sort: () => 0,
      display: ({ metrics }) => (
        <SpeedScale metric={metric} value={metrics[metric].value?.p75 ?? null} />
      ),
    },
    {
      id: 'change',
      title: t('csChange'),
      numeric: true,
      mobile: true,
      sort: () => 0,
      sortLabel: t('csChange') + (since ? ' ' + t('csSince', { date: formatDay(since, locale) }) : ''),
      display: ({ metrics }) => (
        <SpeedDelta metric={metric} change={metrics[metric].change} since={since} />
      ),
    },
  ]
  return (
    <Panel
      className="rv-compare"
      title={t('csCompare')}
      tools={
        <span className="feature-row">
          <Segments
            label={t('pgcWhat')}
            value={view}
            options={[
              { value: 'speed', label: t('pgcSpeed') },
              { value: 'pages', label: t('pgcPages') },
            ]}
            change={(next) =>
              go('/audit', { ...search, spBeside: next === 'pages' ? next : undefined }, true)
            }
          />
          {data.mayRun && view === 'pages' && <CompareAgain state={compared} />}
          {data.mayRun && view === 'speed' && (
            <Button
              variant="ghost"
              icon={pending ? 'loading' : 'refresh'}
              className="icon-only"
              disabled={pending || !data.ready}
              aria-label={t('csLoadAll')}
              title={t('csLoadAll')}
              onClick={() => fetch({ all: 'hosts' })}
            />
          )}
          {data.mayRun && rivals}
        </span>
      }
    >
      {problem}
      {compared.problem}
      <div className="rv-scroll">
        <Layers
          at={view}
          of={[
            {
              key: 'speed',
              node: (
                <DataTable
                  caption={t('csCompare')}
                  rows={sorted}
                  columns={columns}
                  identify={({ host }) => host}
                  marked={({ side }) => side.own}
                  empty={null}
                  serverSort={{
                    ...sort,
                    change: (column, descending) => setSort({ column, descending }),
                  }}
                />
              ),
            },
            { key: 'pages', node: <ComparedSites state={compared} rivals={rivals} /> },
          ]}
        />
      </div>
      {toast}
    </Panel>
  )
}
