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
import type { Ranked, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { dimensions, metrics, metricValue } from './analytics-labels.ts'
import type { Measure } from './analytics-data.ts'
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
  data,
  google,
}: {
  data: TrafficReport
  // Google Analytics reports its events together with the goals.
  google: boolean
}) {
  const { t, search, go, path } = usePage()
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
  return (
    <Panel
      className="table-panel mv-card mv-table"
      title={t(several ? 'vsBreakdown' : labels[view])}
      tools={
        several ? (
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
        ) : null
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
  const { t, locale } = usePage()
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
                    ? t('msPrevious') + ' · ' + row.before.toLocaleString(locale)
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
  const entries = new Map(entry?.map((row) => [row.name, row.value]))
  const exits = new Map(exit?.map((row) => [row.name, row.value]))
  const details = new Map(data.byPage?.map((row) => [row.path, row]))
  const pages = rows.map((row): Page => ({
    ...row,
    entry: entries.get(row.name) ?? null,
    exit: exits.get(row.name) ?? null,
    bounce: details.get(row.name)?.bounce ?? null,
    duration: details.get(row.name)?.duration ?? null,
  }))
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
  const { t, client, search } = usePage()
  const span = periodStep(search.zeit) ?? defaultStep
  const query = useSiteQuery(['goal-events', span], (signal) => client.goalEvents(span, signal), enabled)
  const { data } = query
  const found = data?.events.flatMap(({ event, count, before }) =>
    count ? [{ name: event, value: count, before }] : [],
  )
  const total = found?.reduce((sum, { value }) => sum + value, 0) ?? 0
  const own = new Map(data?.events.map((row) => [row.event, row.ownLabel]))
  return {
    query,
    rows: (found ?? []).map((row): Ranked => ({ ...row, share: (100 * row.value) / total })),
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
