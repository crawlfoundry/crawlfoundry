import { useState } from 'react'
import {
  BarValue,
  CardEmpty,
  Panel,
  Segments,
  ShareList,
  ShareStack,
  UrlLink,
  Values,
} from '@crawlfoundry/ui'
import type { Ranked, Rankings, RealTime, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { dimensions, formatDay, metrics } from './analytics-labels.ts'
import { Difference } from './monitor-report-trends.tsx'
import type { useVisitorLive } from './visitor-live.ts'

type Group = keyof Rankings
type Metric = TrafficReport['groupMetric']

// The channels of the own counter and the default ones of Google Analytics.
const channelNames = new Map<string, Label>([
  ['organicsearch', 'vsOrganic'],
  ['referral', 'vsReferral'],
  ['paidads', 'vsAds'],
  ['organicsocial', 'vsSocial'],
  ['paidsocial', 'vsPaidSocial'],
  ['direct', 'vsDirect'],
  ['paidsearch', 'vsPaidSearch'],
  ['email', 'vsEmail'],
  ['display', 'vsDisplay'],
  ['crossnetwork', 'vsCrossNetwork'],
  ['affiliates', 'vsAffiliates'],
  ['organicshopping', 'vsShopping'],
  ['paidshopping', 'vsPaidShopping'],
  ['organicvideo', 'vsVideo'],
  ['paidvideo', 'vsPaidVideo'],
  ['paidother', 'vsPaidOther'],
  ['mobilepushnotifications', 'vsPush'],
  ['unassigned', 'vsUnassigned'],
])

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
    const label = channelNames.get(raw.toLowerCase().replaceAll(/[\s-]/g, ''))
    if (label) return t(label)
  }
  return raw
}

export const percent = (value: number | null, locale: Locale) =>
  value == null
    ? '–'
    : (value / 100).toLocaleString(locale, {
        style: 'percent',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })

// Every card holds the same number of lines: five rows and the rest, or a shorter
// list followed by the start of the card's next view.
const shown = 5
const lines = shown + 1
// One topic (technology, region) as shares: a stacked bar for the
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
  const label = (value: Group) => t(dimensions[value])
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
