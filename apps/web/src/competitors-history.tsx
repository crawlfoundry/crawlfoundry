import { defaultHistoryMonths } from '@crawlfoundry/contracts/market-reports'
import { Button, Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { monthSeries, shortHost, type MonthMetric, type Side } from './competitors-data.ts'
import { Delta, LineChart, Mark, type Line } from './competitors-chart.tsx'
import { FetchButton, changeOf, dayList, seriesOf, useSpan, type Shared } from './competitors-parts.tsx'

// The history of the pool as one chart: a line per domain, the own website on
// top. Visibility comes from the own measurement per day, traffic, keywords and
// paid traffic from the monthly market history, referring domains from the link
// history. Show the full default window or the longer selected period.

export type HistoryMetric = 'visibility' | MonthMetric
const metrics: HistoryMetric[] = ['visibility', 'traffic', 'keywords', 'paid', 'domains']

export function historyData(shared: Shared, sides: Side[], metric: HistoryMetric) {
  if (metric === 'visibility') {
    const days = dayList(shared.timeline)
    return {
      points: days,
      lines: sides.map((side) => ({
        key: side.host,
        side,
        values: seriesOf(shared.timeline, side, days, 'visibility'),
      })),
    }
  }
  const series = sides.map((side) => monthSeries(shared.figures.get(side.host), metric))
  const module = metric === 'domains' ? 'linkHistory' : 'history'
  const keep = Math.max(defaultHistoryMonths[module], Math.ceil(shared.months))
  const months = [...new Set(series.flatMap((s) => [...s.keys()]))].sort().slice(-keep)
  return {
    points: months,
    lines: sides.map((side, i) => ({
      key: side.host,
      side,
      values: months.map((m) => series[i]!.get(m) ?? null),
    })),
  }
}
// Enough for a line: at least one domain with two values.
export function drawable(lines: Line[]) {
  return lines.some((l) => l.values.filter((v) => v !== null).length >= 2)
}

export function useHistoryText(shared: Shared, metric: HistoryMetric) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const label = {
    visibility: t('caVisibility'),
    traffic: t('caTraffic'),
    keywords: t('caKeywordsCol'),
    paid: t('caPaidTraffic'),
    domains: t('caDomainsShort'),
  }
  const format = (v: number) => (metric === 'visibility' ? fmt.pct(v) : fmt.big(v))
  const pointText = (p: string) =>
    metric === 'visibility'
      ? formatDay(p, locale, false)
      : new Date(p + '-01T00:00:00Z').toLocaleDateString(locale, {
          month: 'short',
          year: '2-digit',
          timeZone: 'UTC',
        })
  return { label, format, pointText }
}

// Lines still to buy for a metric: the monthly history or the link history.
export function historyLines(shared: Shared, metric: HistoryMetric, hosts: string[]) {
  const module = metric === 'domains' ? 'linkHistory' : 'history'
  const pool = metric === 'domains' ? shared.linkLines : shared.marketLines
  return pool.filter((l) => l.module === module && hosts.includes(l.domain))
}

export function History({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const span = useSpan()
  const { fmt, sides } = shared
  const has = (m: HistoryMetric) => drawable(historyData(shared, sides, m).lines)
  const available = metrics.filter((m) => m !== 'visibility' || shared.measured)
  const wanted = search.cpMetric
  const metric: HistoryMetric =
    wanted && (available as string[]).includes(wanted)
      ? (wanted as HistoryMetric)
      : has('traffic')
        ? 'traffic'
        : shared.measured
          ? 'visibility'
          : 'traffic'
  const { label, format, pointText } = useHistoryText(shared, metric)
  const { points, lines } = historyData(shared, sides, metric)
  const log = search.cpScale === 'log' && metric !== 'visibility'
  const ok = drawable(lines)
  const buy = historyLines(
    shared,
    metric,
    sides.map((s) => s.host),
  )
  const marketDate = metric === 'visibility' ? undefined : points.at(-1)
  return (
    <section className={'panel ca-history' + (ok ? '' : ' compact')}>
      <header className="panel-title ca-toolbar">
        <h2>{t('caHistory')}</h2>
        <Segments
          label={t('caMetric')}
          value={metric}
          options={available.map((m) => ({ value: m, label: label[m] }))}
          change={(next) => go(path, { ...search, cpMetric: next }, true)}
        />
        {metric !== 'visibility' && ok && (
          <Segments
            label={t('caScaleLabel')}
            value={log ? 'log' : 'linear'}
            options={[
              { value: 'linear', label: t('caScaleLinear') },
              { value: 'log', label: t('caScaleLog') },
            ]}
            change={(next) => go(path, { ...search, cpScale: next === 'log' ? 'log' : undefined }, true)}
          />
        )}
        <span className="ca-grow" />
        <span className="ca-note">
          {metric === 'visibility'
            ? t('caHistoryNote', { span })
            : marketDate
              ? t('caHistoryMonths', { count: points.length, date: pointText(marketDate) })
              : t('caMarket')}
        </span>
      </header>
      {ok ? (
        <>
          <div className="ca-history-plot">
            <LineChart
              days={points}
              lines={lines}
              format={format}
              dayText={pointText}
              log={log}
              height={260}
              width={1100}
              label={t('caHistory') + ' · ' + label[metric]}
            />
          </div>
          <footer className="ca-history-legend">
            {lines.map((l) => {
              const { last, change } = changeOf(l.values)
              return (
                <span key={l.key} className={'ca-history-key' + (l.side.own ? ' own' : '')}>
                  <Mark side={l.side} />
                  <bdi title={l.side.host}>{l.side.own ? t('caYou') : shortHost(l.side.host)}</bdi>
                  <b>{last === undefined ? '–' : format(last)}</b>
                  <Delta
                    value={change}
                    text={
                      change === undefined || last === undefined
                        ? '–'
                        : metric === 'visibility'
                          ? fmt.signed(change, 1)
                          : last === change
                            ? last
                              ? t('caGrowthNew')
                              : '–'
                            : fmt.signed(Math.round((change / (last - change)) * 100)) + ' %'
                    }
                  />
                </span>
              )
            })}
          </footer>
        </>
      ) : (
        <div className="ca-history-empty">
          <span>
            {metric === 'visibility'
              ? t('caHistoryFew', {
                  date: shared.data.day ? formatDay(shared.data.day, locale, false) : '–',
                })
              : t(metric === 'domains' ? 'caHistoryLinksNone' : 'caHistoryMarketNone')}
          </span>
          <span className="ca-grow" />
          {buy.length > 0 && (
            <FetchButton
              shared={shared}
              lines={buy}
              domain={t('caHistory')}
              label={t(metric === 'domains' ? 'caLinkFetch' : 'caFetchHistory')}
            />
          )}
          {metric === 'visibility' && has('traffic') && (
            <Button variant="ghost" onClick={() => go(path, { ...search, cpMetric: 'traffic' }, true)}>
              {t('caTraffic')}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
