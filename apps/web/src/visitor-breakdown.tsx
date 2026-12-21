import { useState } from 'react'
import {
  BarValue,
  CardEmpty,
  DataTable,
  Pager,
  Panel,
  Segments,
  ShareList,
  ShareStack,
  UrlLink,
  Values,
  type Column,
} from '@crawlfoundry/ui'
import type { Ranked, Rankings, RealTime, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { dimensions, formatDay, metrics, metricValue } from './analytics-labels.ts'
import { change, sortEntries } from './monitor-report-data.ts'
import { Difference } from './monitor-report-trends.tsx'
import { pagerText } from './overview-pager.ts'
import type { useVisitorLive } from './visitor-live.ts'

type Group = keyof Rankings
type Metric = TrafficReport['groupMetric']

export function groupName(group: Group, raw: string, locale: Locale, t: Translate) {
  if (group === 'country' && /^[a-z]{2}$/i.test(raw))
    return (
      new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' }).of(raw.toUpperCase()) ?? raw
    )
  if (group === 'language' && /^[a-z]{2,3}(-[a-z]{2})?$/i.test(raw))
    return new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' }).of(raw) ?? raw
  if (group === 'device') {
    switch (raw.toLowerCase()) {
      case 'desktop':
        return 'Desktop'
      case 'laptop':
        return 'Laptop'
      case 'mobile':
        return t('vsMobile')
      case 'tablet':
        return 'Tablet'
    }
  }
  if (group === 'channel' || group === 'referrer') {
    switch (raw.toLowerCase()) {
      case 'organicsearch':
        return t('vsOrganic')
      case 'referral':
        return t('vsReferral')
      case 'paidads':
        return t('vsAds')
      case 'organicsocial':
        return t('vsSocial')
      case 'paidsocial':
        return t('vsPaidSocial')
      case 'direct':
        return t('vsDirect')
    }
  }
  return raw
}

const percent = (value: number | null, locale: Locale) =>
  value == null
    ? '–'
    : (value / 100).toLocaleString(locale, {
        style: 'percent',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })

// Every measured page with its share, the change and where visits start and end.
export function VisitorPages({ data }: { data: TrafficReport }) {
  const { t, locale, site, search, go, path } = usePage()
  const [order, sort] = useState({ column: 'value', descending: true })
  const [pageSize, setSize] = useState(10)
  const pages = data.groups.page
  if (!pages) return null
  const metric = data.groupMetric
  const entries = new Map(data.groups.entry?.map((row) => [row.name, row.value]))
  const exits = new Map(data.groups.exit?.map((row) => [row.name, row.value]))
  const details = new Map(data.byPage?.map((row) => [row.path, row]))
  const rows = sortEntries(
    pages.map((row) => ({
      ...row,
      movement: change(metric, row.value, row.before),
      entry: entries.get(row.name) ?? null,
      exit: exits.get(row.name) ?? null,
      bounce: details.get(row.name)?.bounce ?? null,
      duration: details.get(row.name)?.duration ?? null,
    })),
    order,
    locale,
  )
  type Row = (typeof rows)[number]
  const max = Math.max(0, ...pages.map((row) => row.value))
  const total = Math.max(1, Math.ceil(rows.length / pageSize))
  const page = Math.min(search.page ?? 1, total)
  const count = (value: number | null) => value?.toLocaleString(locale) ?? '–'
  const columns: Column<Row>[] = [
    {
      id: 'name',
      title: t('msPageOne'),
      mobile: true,
      sort: (r) => r.name,
      display: (r) =>
        r.name.startsWith('/') ? (
          <UrlLink url={'https://' + site.domain + r.name} />
        ) : (
          <bdi className="visitor-path">{r.name}</bdi>
        ),
    },
    {
      id: 'value',
      title: t(metrics[metric]),
      mobile: true,
      numeric: true,
      sort: (r) => r.value,
      display: (r) => <BarValue value={r.value} max={max} label={r.value.toLocaleString(locale)} />,
    },
    {
      id: 'movement',
      title: t('mvDelta'),
      numeric: true,
      sort: (r) => r.movement ?? -1,
      display: (r) => <Difference metric={metric} now={r.value} previous={r.before} />,
    },
    {
      id: 'share',
      title: t('msShare'),
      numeric: true,
      sort: (r) => r.share ?? -1,
      display: (r) => percent(r.share, locale),
    },
  ]
  if (data.groups.entry)
    columns.push({
      id: 'entry',
      title: t('mvEntries'),
      numeric: true,
      sort: (r) => r.entry ?? -1,
      display: (r) => count(r.entry),
    })
  if (data.groups.exit)
    columns.push({
      id: 'exit',
      title: t('mvExits'),
      numeric: true,
      sort: (r) => r.exit ?? -1,
      display: (r) => count(r.exit),
    })
  if (data.byPage?.length)
    for (const key of ['bounce', 'duration'] as const)
      columns.push({
        id: key,
        title: t(metrics[key]),
        numeric: true,
        sort: (r) => r[key] ?? -1,
        display: (r) => metricValue(key, r[key], locale, t),
      })
  return (
    <Panel className="table-panel mv-table mv-pages" title={t(dimensions.page)}>
      <DataTable
        caption={t(dimensions.page)}
        rows={rows.slice((page - 1) * pageSize, page * pageSize)}
        columns={columns}
        identify={(r) => r.name}
        serverSort={{
          ...order,
          change: (column, descending) => {
            sort({ column, descending })
            if (page > 1) go(path, { ...search, page: undefined }, true)
          },
        }}
        empty={<CardEmpty text={t('msEmptyGroup')} />}
      />
      {rows.length > 10 && (
        <Pager
          page={page}
          pageSize={pageSize}
          total={rows.length}
          sizes={[10, 25, 50]}
          text={pagerText(t, locale)}
          change={(next) => {
            setSize(next.pageSize)
            go(path, { ...search, page: next.page > 1 ? next.page : undefined }, true)
          }}
        />
      )}
    </Panel>
  )
}

// Every card holds the same number of lines: five rows and the rest, or a shorter
// list followed by the start of the card's next view.
const shown = 5
const lines = shown + 1
// One topic (origin, technology, region) as shares: a stacked bar for the
// whole and the largest rows with value, share and change.
function ShareCard({
  title,
  options,
  data,
  metric,
}: {
  title: string
  options: Group[]
  data: Rankings
  metric: Metric
}) {
  const { t, locale } = usePage()
  const [selected, select] = useState<Group>()
  const available = options.filter((key) => data[key] !== undefined)
  const group = selected && available.includes(selected) ? selected : available[0]
  if (!group) return null
  const label = (value: Group) => t(value === 'channel' ? 'msReferrals' : dimensions[value])
  const all = (data[group] ?? []).toSorted((a, b) => b.value - a.value)
  const sum = all.reduce((n, row) => n + row.value, 0)
  const top = all.slice(0, shown)
  const rest = all.slice(shown)
  const others: Ranked | undefined = rest.length
    ? {
        name: t('mvOthers', { count: rest.length }),
        value: rest.reduce((n, row) => n + row.value, 0),
        before: rest.every((row) => row.before !== null)
          ? rest.reduce((n, row) => n + (row.before ?? 0), 0)
          : null,
        share: null,
      }
    : undefined
  const rows = others ? [...top, others] : top
  const part = (row: Ranked) => (sum ? (100 * row.value) / sum : 0)
  // A short list leaves room: the card's next view starts below it.
  const next = available.find((key) => key !== group && data[key]?.length)
  const room = lines - rows.length - 1
  const more =
    next && rows.length && room > 0
      ? (data[next] ?? []).toSorted((a, b) => b.value - a.value).slice(0, room)
      : []
  const moreSum = next ? (data[next] ?? []).reduce((n, row) => n + row.value, 0) : 0
  const line = (kind: Group, row: Ranked, share: number, tone?: number) => {
    const name = row === others ? row.name : groupName(kind, row.name, locale, t)
    return {
      id: row.name,
      title: name,
      tone,
      name: <bdi>{name}</bdi>,
      cells: [
        row.value.toLocaleString(locale),
        <span key="share" className="sub">
          {percent(share, locale)}
        </span>,
        <Difference key="change" metric={metric} now={row.value} previous={row.before} />,
      ],
    }
  }
  return (
    <Panel
      className="mv-card"
      title={title}
      tools={
        available.length > 1 ? (
          <Segments
            label={title}
            value={group}
            options={available.map((value) => ({
              value,
              // The segment keeps one row: operating systems get the short word.
              label: value === 'os' ? t('msOsShort') : label(value),
            }))}
            change={select}
          />
        ) : null
      }
    >
      {rows.length ? (
        <>
          <ShareStack label={label(group)} values={rows.map((row) => row.value)} />
          <ShareList
            caption={label(group)}
            head={[label(group), t(metrics[metric]), t('msShare'), t('mvDelta')]}
            rows={rows.map((row, i) => line(group, row, part(row), i + 1))}
          />
          {next && more.length > 0 && (
            <ShareList
              showCaption
              caption={label(next)}
              head={[label(next), t(metrics[metric]), t('msShare'), t('mvDelta')]}
              rows={more.map((row) => line(next, row, moreSum ? (100 * row.value) / moreSum : 0))}
            />
          )}
        </>
      ) : (
        <CardEmpty text={t('msEmptyGroup')} />
      )}
    </Panel>
  )
}

export function VisitorShares({ data }: { data: TrafficReport }) {
  const { t } = usePage()
  const cards: [string, Group[]][] = [
    [t('msSource'), ['channel', 'referrer']],
    [t('mvTechnology'), ['device', 'browser', 'os']],
    [t('mvRegion'), ['country', 'language']],
  ]
  if (!cards.some(([, options]) => options.some((key) => data.groups[key] !== undefined))) return null
  return (
    <div className="mv-grid mv-shares">
      {cards.map(([title, options]) => (
        <ShareCard
          key={title}
          title={title}
          options={options}
          data={data.groups}
          metric={data.groupMetric}
        />
      ))}
    </div>
  )
}

// The data date of the visitor tab: once, at the bottom of the page, as quiet
// text. A failed or paused live update stands in the same line.
export function VisitorStand({
  reading,
  stamp,
}: {
  reading: ReturnType<typeof useVisitorLive>
  stamp: number | undefined
}) {
  const { t, locale } = usePage()
  if (!stamp) return null
  const time = new Date(stamp).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
  return (
    <p className="page-stand">
      {t(reading?.status === 'ready' ? 'vsFresh' : 'vsLast', { time })}
      {reading?.status === 'error' && <span className="state-text amber">{t('vsFailed')}</span>}
      {reading?.status === 'paused' && <span>{t('vsIdle')}</span>}
    </p>
  )
}

// Who is on the website now and the latest visits, in one card.
export function VisitorLive({
  live,
  reading,
  utcDay,
}: {
  utcDay?: string | undefined
  live: RealTime
  reading: ReturnType<typeof useVisitorLive>
}) {
  const { t, locale, site } = usePage()
  const value = (n: number | null) => n?.toLocaleString(locale) ?? '–'
  const fresh = reading?.status === 'ready'
  const most = Math.max(0, ...(live.pages?.map((p) => p.views) ?? []))
  const link = (path: string) =>
    path.startsWith('/') ? <UrlLink url={'https://' + site.domain + path} /> : <bdi>{path}</bdi>
  return (
    <Panel className="mv-card mv-live" title={fresh ? t('msActive') : t('vsArchive')}>
      <Values
        items={[
          { label: t('msLive'), value: value(live.active), icon: 'activity' },
          {
            label:
              utcDay && !reading?.data
                ? t('msVisitors') + ' · ' + formatDay(utcDay, locale, false) + ' UTC'
                : t('msToday'),
            value: value(live.today.visitors),
            icon: 'user',
          },
          { label: t('msVisits'), value: value(live.today.visits), icon: 'globe' },
          { label: t('msViews'), value: value(live.today.views), icon: 'pages' },
          { label: t('msLiveWindow'), value: value(live.last30), icon: 'clock' },
        ]}
      />
      {live.pages?.length ? (
        <ShareList
          showCaption
          caption={
            t('vsRecent') +
            (live.visitors30 != null ? ' · ' + value(live.visitors30) + ' ' + t('vsPeople') : '')
          }
          wide={[0]}
          head={[t('msPageOne'), t('msViews')]}
          rows={live.pages.map((p) => ({
            id: p.path,
            name: link(p.path),
            cells: [
              <BarValue
                key="views"
                value={p.views}
                max={most}
                label={t('scViewCount', { count: p.views })}
              />,
            ],
          }))}
        />
      ) : live.topPage ? (
        <p className="mv-empty sub">{t('scTop', { name: live.topPage })}</p>
      ) : null}
      {live.latest.length > 0 && (
        <ShareList
          showCaption
          className="mv-visits"
          caption={t('msLatestViews')}
          head={[t('msPageOne'), t('msSource'), t('msViews'), t('msDay')]}
          rows={live.latest.slice(0, 8).map((visit, index) => ({
            id: visit.at + '-' + index,
            name: link(visit.path),
            cells: [
              <span key="meta" className="sub mv-meta">
                {[visit.source, visit.browser, visit.os, visit.device, visit.city, visit.country]
                  .filter(Boolean)
                  .join(' · ')}
              </span>,
              visit.views == null ? t('msUnavailable') : t('scViewCount', { count: visit.views }),
              <time key="time" className="sub" dateTime={new Date(visit.at).toISOString()}>
                {new Date(visit.at).toLocaleString(locale, {
                  day: '2-digit',
                  month: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>,
            ],
          }))}
        />
      )}
    </Panel>
  )
}

// Recorded events: bar, count, change against the previous period and share.
export function VisitorEvents({ data }: { data: TrafficReport }) {
  const { t, locale } = usePage()
  const [order, sort] = useState({ column: 'value', descending: true })
  const [paging, turn] = useState({ page: 1, pageSize: 10 })
  const events = data.events
  if (!events?.length) return null
  const rows = sortEntries(
    events.map((row) => ({ ...row, movement: change('views', row.value, row.before) })),
    order,
    locale,
  )
  const max = Math.max(0, ...events.map((row) => row.value))
  const pages = Math.max(1, Math.ceil(rows.length / paging.pageSize))
  const page = Math.min(paging.page, pages)
  return (
    <Panel className="table-panel mv-card mv-table" title={t('vsEvents')}>
      <DataTable
        caption={t('vsEvents')}
        rows={rows.slice((page - 1) * paging.pageSize, page * paging.pageSize)}
        identify={(row) => row.name}
        empty={null}
        serverSort={{
          ...order,
          change: (column, descending) => {
            sort({ column, descending })
            turn({ ...paging, page: 1 })
          },
        }}
        columns={[
          {
            id: 'name',
            title: t('vsEvent'),
            mobile: true,
            sort: (r) => r.name,
            display: (r) => <bdi className="visitor-path">{r.name}</bdi>,
          },
          {
            id: 'value',
            title: t('vsEventCount'),
            mobile: true,
            numeric: true,
            sort: (r) => r.value,
            // One line per event. The earlier figure sits in the tooltip and in the change.
            display: (r) => (
              <BarValue
                value={r.value}
                max={max}
                label={r.value.toLocaleString(locale)}
                title={
                  r.before != null
                    ? t('msPrevious') + ' · ' + r.before.toLocaleString(locale)
                    : undefined
                }
              />
            ),
          },
          {
            id: 'movement',
            title: t('mvDelta'),
            numeric: true,
            sort: (r) => r.movement ?? -1,
            display: (r) => <Difference metric="views" now={r.value} previous={r.before} />,
          },
          {
            id: 'share',
            title: t('msShare'),
            numeric: true,
            sort: (r) => r.share ?? -1,
            display: (r) => percent(r.share, locale),
          },
        ]}
      />
      {rows.length > 10 && (
        <Pager
          page={page}
          pageSize={paging.pageSize}
          total={rows.length}
          sizes={[10, 25, 50]}
          text={pagerText(t, locale)}
          change={turn}
        />
      )}
    </Panel>
  )
}
