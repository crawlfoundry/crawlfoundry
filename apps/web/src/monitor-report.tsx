import { VisitorActivity } from './visitor-activity.tsx'
import { useVisitorLive } from './visitor-live.ts'
import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Notice,
  Panel,
  Select,
  Values,
  type Column,
} from '@crawlfoundry/ui'
import type {
  RealTime,
  ReportData,
  SavedPeriod,
  TrafficReport,
  Rankings,
  Ranked,
} from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { GoogleTables } from './search-performance.tsx'
import { VisitorMeasurements } from './visitor-vitals-page.tsx'
import { dimensions, metrics, formatDay, range } from './analytics-labels.ts'
import { exampleLabel } from './analytics-examples.ts'
import { change, measuredWindow, sortEntries } from './monitor-report-data.ts'
import { Difference, Trends } from './monitor-report-trends.tsx'

export { Trends }

type Group = keyof Rankings
function Ranking({
  options,
  data,
  metric,
  sample,
}: {
  options: Group[]
  data: Rankings
  metric: 'visitors' | 'visits' | 'views'
  sample: boolean
}) {
  const { t, locale } = usePage()
  const [selected, set] = useState<Group>()
  const [limit, setLimit] = useState(5)
  const [name, inspect] = useState<string>()
  const initial = { column: 'value', descending: true }
  const [order, sort] = useState(initial)
  const available = options.filter((key) => data[key] !== undefined)
  const group = selected && available.includes(selected) ? selected : available[0]
  if (!group) return null
  const regions = new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' })
  const languages = new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' })
  function localize(raw: string) {
    if (sample) return exampleLabel(raw, locale)
    if (group === 'country' && /^[a-z]{2}$/i.test(raw)) return regions.of(raw.toUpperCase()) ?? raw
    if (group === 'language' && /^[a-z]{2,3}(-[a-z]{2})?$/i.test(raw)) return languages.of(raw) ?? raw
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
  const list = sortEntries(
    (data[group] ?? []).map((r) => ({
      ...r,
      raw: r.name,
      name: localize(r.name),
      movement: change(metric, r.value, r.before),
    })),
    order,
    locale,
  )
  const detail = list.find((r) => r.raw === name)
  const label = (value: Group) => t(value === 'channel' ? 'msReferrals' : dimensions[value])
  const heading =
    group === 'page'
      ? t('msPageOne')
      : group === 'channel'
        ? t('msSource')
        : group === 'country'
          ? t('msCountryOne')
          : group === 'device'
            ? t('msDeviceOne')
            : label(group)
  const share = (row: Ranked) =>
    row.share == null
      ? '–'
      : (row.share / 100).toLocaleString(locale, {
          style: 'percent',
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        })
  const columns: Column<(typeof list)[number]>[] = [
    {
      id: 'name',
      title: heading,
      mobile: true,
      sort: (r) => r.name,
      display: (r) => (
        <Button variant="link" title={r.name} onClick={() => inspect(r.raw)}>
          {r.name}
        </Button>
      ),
    },
    {
      id: 'value',
      title: t(metrics[metric]),
      numeric: true,
      mobile: true,
      sort: (r) => r.value,
      display: (r) => (
        <>
          {r.value.toLocaleString(locale)}
          <Button
            className="monitor-open"
            icon="expand"
            variant="ghost"
            aria-label={t('msViewEntry') + ' · ' + r.name}
            onClick={() => inspect(r.raw)}
          />
        </>
      ),
    },
    {
      id: 'share',
      title: t('msShare'),
      sort: (r) => r.share ?? -1,
      display: (r) =>
        r.share == null ? (
          '–'
        ) : (
          <span className="data-line">
            <progress max={100} value={r.share} aria-label={t('msShare') + ' · ' + r.name} />
            <span>{share(r)}</span>
          </span>
        ),
    },
    {
      id: 'movement',
      title: t('msChange'),
      numeric: true,
      sort: (r) => change(metric, r.value, r.before) ?? -1,
      display: (r) => <Difference metric={metric} now={r.value} previous={r.before} />,
    },
  ]
  return (
    <Panel
      className={
        'table-panel rank-card visitor-ranking' +
        (['page', 'entry', 'exit'].includes(group) ? ' path-ranking' : '')
      }
      title={
        available.length > 1 ? (
          <Select
            label={t('msGroup')}
            options={available.map((value) => ({ value, label: label(value) }))}
            value={group}
            change={(v) => {
              set(v)
              inspect(undefined)
              setLimit(5)
              sort(initial)
            }}
          />
        ) : (
          label(group)
        )
      }
    >
      <DataTable
        key={group}
        caption={label(group)}
        rows={list.slice(0, limit)}
        columns={columns}
        serverSort={{ ...order, change: (column, descending) => sort({ column, descending }) }}
        identify={(r) => r.raw}
        empty={<Notice title={t('msEmptyGroup')} />}
      />
      {list.length > 0 && (
        <div className="toolbar">
          <span className="sub" aria-live="polite">
            {t('msRowCount', { shown: Math.min(limit, list.length), total: list.length })} {label(group)}
          </span>
          {list.length > 5 && (
            <div className="feature-row">
              {limit > 5 && (
                <Button variant="link" onClick={() => setLimit(5)}>
                  {t('msLess')}
                </Button>
              )}
              {limit < list.length && (
                <Button variant="link" onClick={() => setLimit(limit + 5)}>
                  {t('vsMore')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {detail && (
        <Dialog title={heading} closeLabel={t('close')} close={() => inspect(undefined)}>
          <div className="stack">
            <strong className="data-heading">{detail.name}</strong>
            <dl className="facts">
              <dt>{t(metrics[metric])}</dt>
              <dd>{detail.value.toLocaleString(locale)}</dd>
              <dt>{t('msShare')}</dt>
              <dd>{share(detail)}</dd>
              <dt>{t('msPrevious')}</dt>
              <dd>{detail.before?.toLocaleString(locale) ?? t('msNoComparison')}</dd>
              <dt>{t('msMovement')}</dt>
              <dd>
                <Difference metric={metric} now={detail.value} previous={detail.before} />
              </dd>
            </dl>
          </div>
        </Dialog>
      )}
    </Panel>
  )
}
function LiveTraffic({
  live,
  reading,
  stamp,
  utcDay,
}: {
  utcDay?: string | undefined
  live: RealTime
  reading: ReturnType<typeof useVisitorLive>
  stamp: number | undefined
}) {
  const { t, locale } = usePage()
  const value = (n: number | null) => n?.toLocaleString(locale) ?? '–'
  const time = stamp
    ? new Date(stamp).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' })
    : ''
  const fresh = reading?.status === 'ready'
  const [expanded, toggle] = useState(false)
  return (
    <Panel
      title={fresh ? t('msActive') : t('vsArchive')}
      tools={
        <div className="feature-row">
          {reading?.status === 'error' && <Badge tone="amber">{t('vsFailed')}</Badge>}
          {reading?.status === 'paused' && <Badge>{t('vsIdle')}</Badge>}
          {time && (
            <Badge tone={fresh ? 'teal' : 'neutral'}>{t(fresh ? 'vsFresh' : 'vsLast', { time })}</Badge>
          )}
        </div>
      }
    >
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
        <div className="visitor-pages">
          <Button variant="link" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
            {t('vsRecent')}
            {live.visitors30 != null ? ' · ' + value(live.visitors30) + ' ' + t('vsPeople') : ''} ·{' '}
            {t(expanded ? 'msLess' : 'msExpand')}
          </Button>
          {expanded &&
            live.pages.map((p) => (
              <div key={p.path}>
                <span>{p.path}</span>
                <strong>{t('scViewCount', { count: p.views })}</strong>
              </div>
            ))}
        </div>
      ) : live.topPage ? (
        <div className="visitor-pages">{t('scTop', { name: live.topPage })}</div>
      ) : null}
    </Panel>
  )
}
function RecentVisits({ live }: { live: RealTime }) {
  const { locale, t } = usePage()
  const [expanded, toggle] = useState(false)
  if (!live.latest.length) return null
  return (
    <Panel
      title={t('msLatestViews')}
      tools={
        live.latest.length > 6 ? (
          <Button variant="link" onClick={() => toggle(!expanded)}>
            {t(expanded ? 'msLess' : 'msExpand')}
          </Button>
        ) : null
      }
    >
      {live.pages && <small className="visitor-limit sub">{t('vsSession')}</small>}
      {live.latest.slice(0, expanded ? live.latest.length : 6).map((visit, index) => (
        <div className="recent-row" key={visit.at + '-' + index}>
          <strong>{visit.path}</strong>
          <span className="sub">
            {[visit.source, visit.browser, visit.os, visit.device, visit.city, visit.country]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <small>
            {visit.views == null ? t('msUnavailable') : t('scViewCount', { count: visit.views })}
          </small>
          <time dateTime={new Date(visit.at).toISOString()}>
            {new Date(visit.at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
          </time>
        </div>
      ))}
    </Panel>
  )
}
function Visitors({ data, sample }: { data: TrafficReport; sample: boolean }) {
  const { t } = usePage()
  return (
    <>
      {!Object.keys(data.groups).length && <Notice title={t('msNoBreakdowns')} />}
      <div className="data-columns monitor-tables">
        {(
          [
            ['page', 'entry', 'exit'],
            ['channel', 'referrer'],
            ['country', 'language'],
            ['device', 'browser', 'os'],
          ] as Group[][]
        ).map((options) => (
          <Ranking
            key={options.join()}
            options={options}
            data={data.groups}
            metric={data.groupMetric}
            sample={sample}
          />
        ))}
      </div>
    </>
  )
}
export function MonitorReport({
  data,
  sample = false,
  source,
  saved,
  canRefresh = false,
}: {
  data: ReportData
  sample?: boolean
  source?: Connection
  saved?: SavedPeriod | undefined
  canRefresh?: boolean
}) {
  const { t, site, generation, locale } = usePage()
  const alternate = !!source && data !== source.snapshot
  const dailyOnly = alternate && !saved
  const scope = [
    generation,
    site.workspaceId,
    site.accessRevision,
    site.revision,
    source?.id,
    source?.fetchedAt,
    source?.provider,
    source?.target,
    source?.restored,
    saved?.at,
    saved?.span,
    data.kind === 'traffic' && data.measuredThrough,
    canRefresh,
    sample,
  ].join('/')
  const traffic = data.kind === 'traffic' && !sample ? data : null
  const reading = useVisitorLive(scope, source, !!traffic && canRefresh && !alternate)
  const current = reading?.status === 'revoked' ? null : (reading?.data?.live ?? traffic?.live)
  if (dailyOnly) return <Trends key={data.kind} data={data} sample={sample} />
  return (
    <>
      <Trends key={data.kind} data={data} sample={sample} />
      {alternate && (
        <h3 className="gp-native">
          {t('gpTablesRange', { range: range(t, locale, measuredWindow(data.current)) })}
        </h3>
      )}
      {data.kind === 'search' ? (
        <GoogleTables
          key={scope}
          saved={saved}
          data={data}
          sample={sample}
          source={source}
          canRefresh={canRefresh}
        />
      ) : (
        <>
          <Visitors key={scope} data={data} sample={sample} />
          {current && (
            <LiveTraffic
              key={'live' + scope}
              live={current}
              utcDay={
                source?.provider === 'tracking' || source?.provider === 'umami'
                  ? data.current.period.to
                  : undefined
              }
              reading={reading}
              stamp={reading?.data?.checkedAt ?? source?.fetchedAt ?? undefined}
            />
          )}
          {!current && reading?.status === 'error' && <Notice title={t('vsFailed')} />}
          {current && <RecentVisits key={'recent' + scope} live={current} />}
          {traffic && <VisitorActivity key={'activity' + scope} data={traffic} />}
          {traffic && !alternate && (
            <VisitorMeasurements
              key={'vitals' + scope}
              data={traffic}
              source={source}
              canRefresh={canRefresh}
            />
          )}
        </>
      )}
    </>
  )
}
