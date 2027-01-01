import { useState, type ReactNode } from 'react'
import {
  BarValue,
  CardEmpty,
  DataTable,
  Pager,
  Panel,
  Segments,
  UrlLink,
  type Column,
} from '@crawlfoundry/ui'
import {
  seriesReport,
  type Ranked,
  type TrafficReport,
  type SavedPeriod,
} from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { MeasurementExport } from './measurement-export.tsx'
import { comparedReport } from './compared-report.ts'
import { deliveredWindow } from './monitor-report-data.ts'
import { dimensions, metrics, metricValue } from './analytics-labels.ts'
import type { Measure } from './analytics-data.ts'
import { earlierName, overviewAgainst } from './comparison.ts'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { eventName } from './goals-data.ts'
import type { Label } from './messages.ts'
import { change, sortEntries } from './monitor-report-data.ts'
import { Difference } from './monitor-report-trends.tsx'
import { pagerText } from './overview-pager.ts'
import { defaultStep, periodStep } from './period.ts'
import { groupName, percent } from './visitor-breakdown.tsx'

type View = 'page' | 'channel' | 'referrer' | 'event'
const labels = {
  page: dimensions.page,
  channel: 'glChannels',
  referrer: 'vsSources',
  event: 'vsEvents',
} as const satisfies Record<View, Label>
const usualSize = 10

// Pages, channels, sources and events of the period in one place. All tables lie on each other,
// so the card is as high as the longest one and choosing another moves nothing.
export function VisitorTables({
  source,
  saved,
  data,
  google,
}: {
  source?: Connection | undefined
  saved?: SavedPeriod | undefined
  data: TrafficReport
  // Google Analytics reports its events together with the goals.
  google: boolean
}) {
  const shell = usePage()
  const { t, search, go, path, client, site } = shell
  const against = overviewAgainst(shell)
  const { page, channel, referrer } = data.groups
  const measured = useGoogleEvents(google)
  const events = google ? measured.rows : data.events?.length ? data.events : undefined
  const rows = { page, channel, referrer, event: events }
  const views = (['page', 'channel', 'referrer', 'event'] as const).filter((key) => rows[key])
  const [chosen, choose] = useState<View>()
  const [pageSize, setSize] = useState(usualSize)
  const view = views.find((key) => key === chosen) ?? views[0]
  if (!view) return null
  const turn = (next: number | undefined) =>
    go(path, { ...search, page: next && next > 1 ? next : undefined }, true)
  const paging = { pageSize, setSize }
  const several = views.length > 1
  const goals = view === 'event' && google
  const active = rows[view] ?? []
  const metric = view === 'event' ? 'events' : data.groupMetric
  const count = view === 'event' ? t('vsEventCount') : t(metrics[data.groupMetric])
  const pages = view === 'page' ? pageRows(data, active) : undefined
  async function verify(signal: AbortSignal) {
    if (!source) return false
    const state = await client.source('monitoring', signal)
    const current = state.source
    if (
      state.workspaceId !== site.workspaceId ||
      current?.id !== source.id ||
      current.target !== source.target ||
      current.provider !== source.provider ||
      current.restored ||
      current.failure === 'access'
    )
      return false
    if (goals) {
      const fresh = await client.goalEvents(periodStep(search.zeit) ?? defaultStep, signal)
      return (
        fresh.workspaceId === site.workspaceId &&
        JSON.stringify(fresh) === JSON.stringify(measured.query.data)
      )
    }
    let report = current.snapshot
    if (saved) {
      const history = site.indicators?.traffic?.history
      if (!history || history.previousAccount) return false
      const found = await client.sourcePeriod(
        { feature: 'monitoring', key: history.key, span: saved.span, refresh: false },
        signal,
      )
      if (found.fetchedAt !== saved.at || found.series?.kind !== 'traffic') return false
      report = seriesReport(found.series)
    }
    if (report?.kind !== 'traffic') return false
    const fresh = comparedReport(report, against)
    return (
      fresh.kind === 'traffic' &&
      JSON.stringify([fresh.current, fresh.groupMetric, fresh.groups, fresh.events, fresh.byPage]) ===
        JSON.stringify([data.current, data.groupMetric, data.groups, data.events, data.byPage])
    )
  }
  return (
    <Panel
      className="table-panel mv-card mv-table"
      title={t(several ? 'vsBreakdown' : labels[view])}
      tools={
        <>
          {several ? (
            <Segments
              label={t('vsBreakdown')}
              value={view}
              options={views.map((value) => ({ value, label: t(labels[value]) }))}
              change={(next) => {
                choose(next)
                setSize(usualSize)
                if (search.page) turn(undefined)
              }}
            />
          ) : null}
          {source &&
            !source.restored &&
            source.failure !== 'access' &&
            (!goals || measured.query.data?.period) && (
              <MeasurementExport
                key={view}
                title={t(labels[view])}
                file={'visitors-' + view}
                period={
                  goals ? (measured.query.data?.period ?? undefined) : deliveredWindow(data.current)
                }
                partial={
                  !!data.subjectToThresholding ||
                  !!data.current.availableFrom ||
                  !!data.current.availableTo
                }
                metrics={[
                  [metric, count],
                  ['previous', earlierName(t, against)],
                  ['share_pct', t('msShare') + ' (%)'],
                  ...(pages
                    ? ([
                        ['entry', t('mvEntries')],
                        ['exit', t('mvExits')],
                        ['bounce_pct', t('msBounce') + ' (%)'],
                        ['duration_s', t('msDuration') + ' (s)'],
                      ] as [string, string][])
                    : []),
                ]}
                rows={active.map((r, i) => {
                  const page = pages?.[i]
                  return {
                    name: r.name,
                    values: [
                      r.value,
                      r.before,
                      r.share,
                      ...(page ? [page.entry, page.exit, page.bounce, page.duration] : []),
                    ],
                  }
                })}
                verify={verify}
              />
            )}
        </>
      }
    >
      <div className="mv-views">
        {views.map((key) => (
          <div key={key} className={'mv-view mv-' + key + 's'} inert={key !== view}>
            {key === 'page' ? (
              <Pages data={data} rows={page ?? []} at={search.page ?? 1} turn={turn} {...paging} />
            ) : key === 'event' && google ? (
              <ResultPanel query={measured.query}>
                {({ period }) =>
                  period ? (
                    <Events rows={measured.rows} name={measured.name} {...paging} />
                  ) : (
                    <CardEmpty text={t('vsEventsMissing')} />
                  )
                }
              </ResultPanel>
            ) : key === 'event' ? (
              <Events rows={events ?? []} name={measured.name} {...paging} />
            ) : (
              <Origins kind={key} data={data} rows={data.groups[key] ?? []} {...paging} />
            )}
          </div>
        ))}
      </div>
    </Panel>
  )
}

type Paging = { pageSize: number; setSize: (size: number) => void }
type Entry = Ranked & { movement: number | null }
function Table<Row extends Ranked>({
  rows,
  caption,
  first,
  counted,
  metric,
  name,
  columns = [],
  at,
  turn,
  pageSize,
  setSize,
}: Paging & {
  rows: Row[]
  caption: string
  // Titles of the name and of the number beside its bar.
  first: string
  counted: string
  metric: Measure
  name: (row: Row) => ReactNode
  columns?: Column<Row & Entry>[]
  at: number
  turn: (page: number | undefined) => void
}) {
  const shell = usePage()
  const { t, locale } = shell
  const [order, sort] = useState({ column: 'value', descending: true })
  const sorted = sortEntries(
    rows.map((row) => ({ ...row, movement: change(metric, row.value, row.before) })),
    order,
    locale,
  )
  const max = Math.max(0, ...rows.map((row) => row.value))
  const page = Math.min(at, Math.max(1, Math.ceil(sorted.length / pageSize)))
  return (
    <>
      <DataTable
        caption={caption}
        rows={sorted.slice((page - 1) * pageSize, page * pageSize)}
        identify={(row) => row.name}
        serverSort={{
          ...order,
          change: (column, descending) => {
            sort({ column, descending })
            if (page > 1) turn(undefined)
          },
        }}
        empty={<CardEmpty text={t('msEmptyGroup')} />}
        columns={[
          { id: 'name', title: first, mobile: true, sort: (row) => row.name, display: name },
          {
            id: 'value',
            title: counted,
            mobile: true,
            numeric: true,
            sort: (row) => row.value,
            // The earlier figure sits in the tooltip and in the change.
            display: (row) => (
              <BarValue
                value={row.value}
                max={max}
                label={row.value.toLocaleString(locale)}
                title={
                  row.before !== null
                    ? earlierName(t, overviewAgainst(shell)) + ' · ' + row.before.toLocaleString(locale)
                    : undefined
                }
              />
            ),
          },
          {
            id: 'movement',
            title: t('mvDelta'),
            numeric: true,
            sort: (row) => row.movement ?? -1,
            display: (row) => <Difference metric={metric} now={row.value} previous={row.before} />,
          },
          {
            id: 'share',
            title: t('msShare'),
            numeric: true,
            sort: (row) => row.share ?? -1,
            display: (row) => percent(row.share, locale),
          },
          ...columns,
        ]}
      />
      {rows.length > usualSize && (
        <Pager
          page={page}
          pageSize={pageSize}
          total={rows.length}
          sizes={[10, 25, 50]}
          text={pagerText(t, locale)}
          change={(next) => {
            setSize(next.pageSize)
            turn(next.page)
          }}
        />
      )}
    </>
  )
}

const pageFigures = ['entry', 'exit', 'bounce', 'duration'] as const
type Page = Ranked & Record<(typeof pageFigures)[number], number | null>
function pageRows(data: TrafficReport, rows: Ranked[]) {
  const { entry, exit } = data.groups
  const entries = new Map(entry?.map((row) => [row.name, row.value]))
  const exits = new Map(exit?.map((row) => [row.name, row.value]))
  const details = new Map(data.byPage?.map((row) => [row.path, row]))
  return rows.map((row): Page => ({
    ...row,
    entry: entries.get(row.name) ?? null,
    exit: exits.get(row.name) ?? null,
    bounce: details.get(row.name)?.bounce ?? null,
    duration: details.get(row.name)?.duration ?? null,
  }))
}
// Every measured page with its share, the change and where visits start and end.
function Pages({
  data,
  rows,
  ...paging
}: Paging & {
  data: TrafficReport
  rows: Ranked[]
  at: number
  turn: (page: number | undefined) => void
}) {
  const { t, locale, site } = usePage()
  const { entry, exit } = data.groups
  const metric = data.groupMetric
  const pages = pageRows(data, rows)
  const extra = pageFigures.filter((key) =>
    key === 'entry' ? entry : key === 'exit' ? exit : data.byPage?.length,
  )
  return (
    <Table<Page>
      {...paging}
      rows={pages}
      caption={t(dimensions.page)}
      first={t('msPageOne')}
      counted={t(metrics[metric])}
      metric={metric}
      name={(row) =>
        row.name.startsWith('/') ? (
          <UrlLink url={'https://' + site.domain + row.name} />
        ) : (
          <bdi className="visitor-path">{row.name}</bdi>
        )
      }
      columns={extra.map((key) => ({
        id: key,
        title: t(key === 'entry' ? 'mvEntries' : key === 'exit' ? 'mvExits' : metrics[key]),
        numeric: true,
        sort: (row) => row[key] ?? -1,
        display: (row) =>
          key === 'bounce' || key === 'duration'
            ? metricValue(key, row[key], locale, t)
            : (row[key]?.toLocaleString(locale) ?? '–'),
      }))}
    />
  )
}

function Origins({
  kind,
  data,
  rows,
  ...paging
}: Paging & { kind: 'channel' | 'referrer'; data: TrafficReport; rows: Ranked[] }) {
  const { t, locale } = usePage()
  const [at, turn] = useState<number>()
  const metric = data.groupMetric
  return (
    <Table
      {...{ ...paging, rows, metric, turn }}
      at={at ?? 1}
      caption={t(labels[kind])}
      first={t(kind === 'channel' ? 'glChannel' : 'msSource')}
      counted={t(metrics[metric])}
      name={(row) => <bdi>{groupName(kind, row.name, locale, t)}</bdi>}
    />
  )
}

// The events of the chosen period with the names given to them on this website.
function useGoogleEvents(enabled: boolean) {
  const shell = usePage()
  const { t, client, search } = shell
  const compare = overviewAgainst(shell) === 'previous'
  const span = periodStep(search.zeit) ?? defaultStep
  const query = useSiteQuery(['goal-events', span], (signal) => client.goalEvents(span, signal), enabled)
  const { data } = query
  const found = data?.events.flatMap(({ event, count, before }) =>
    count === null ? [] : [{ name: event, value: count, before: compare ? before : null }],
  )
  const total = found?.reduce((sum, { value }) => sum + value, 0) ?? 0
  const own = new Map(data?.events.map((row) => [row.event, row.ownLabel]))
  return {
    query,
    rows: (found ?? []).map((row): Ranked => ({
      ...row,
      share: total ? (100 * row.value) / total : null,
    })),
    name: enabled ? (event: string) => eventName(t, event, own.get(event)) : undefined,
  }
}
function Events({
  rows,
  name,
  ...paging
}: Paging & { rows: Ranked[]; name: ((event: string) => string) | undefined }) {
  const { t } = usePage()
  const [at, turn] = useState<number>()
  return (
    <Table
      {...{ ...paging, rows, turn }}
      at={at ?? 1}
      metric="views"
      caption={t('vsEvents')}
      first={t('vsEvent')}
      counted={t('vsEventCount')}
      name={(row) =>
        name ? (
          <bdi title={row.name}>{name(row.name)}</bdi>
        ) : (
          <bdi className="visitor-path">{row.name}</bdi>
        )
      }
    />
  )
}
