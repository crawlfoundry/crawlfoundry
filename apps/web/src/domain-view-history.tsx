import { useState } from 'react'
import { Button, Placed, Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import {
  blockNames,
  historySeries,
  linkChangeRows,
  linkDayRows,
  linkHistoryRows,
  monthsBack,
  withinDays,
  standDays,
  steps,
  withinMonths,
  yearOverYear,
  type HistoryPoint,
} from './domain-view-data.ts'
import { TimeChart, type Plot } from './domain-view-charts.tsx'
import { Card, Legend, Missing, Num, Renew, Row, blockLabel } from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import { BandsOverTime } from './domain-view-overview.tsx'

type Metric = 'traffic' | 'keywords' | 'value'

export function HistoryTab({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const points = historySeries(shared.docs, monthsBack(shared.span))
  if (points.length < 2)
    return (
      <>
        <Row>
          <Missing shared={shared} block="figures" title={t('dvTrend')} span={8} />
          <Missing shared={shared} block="figures" title={t('dvRhythm')} span={4} />
        </Row>
        <Row>
          <Missing shared={shared} block="figures" title={t('dvNetBalance')} span={4} />
          <Missing shared={shared} block="figures" title={t('dvChurn')} span={4} />
          <Missing shared={shared} block="figures" title={t('dvQuality')} span={4} />
        </Row>
        <LinkRow shared={shared} />
        <DailyRow shared={shared} />
      </>
    )
  return (
    <>
      <Row>
        <Trend shared={shared} points={points} />
        <Rhythm shared={shared} points={points} />
      </Row>
      <Row>
        <Line
          shared={shared}
          points={points}
          title={t('dvNetBalance')}
          info={t('dvNetBalanceInfo')}
          bars={[
            {
              key: 'g',
              label: t('dvKwGained'),
              color: 'var(--viz-up)',
              values: points.map((p) => p.gained),
              bar: true,
            },
            {
              key: 'l',
              label: t('dvLostShort'),
              color: 'var(--viz-down)',
              values: points.map((p) => (p.lost === null ? null : -p.lost)),
              bar: true,
            },
          ]}
          format={(v) => shared.fmt.signed(v)}
        />
        <Line
          shared={shared}
          points={points}
          title={t('dvChurn')}
          info={t('dvChurnInfo')}
          bars={[
            {
              key: 'c',
              label: t('dvChurn'),
              color: 'var(--viz-domain-5)',
              values: points.map((p) => (p.churn === null ? null : p.churn * 100)),
              area: true,
            },
          ]}
          format={(v) => shared.fmt.pct(v)}
        />
        <Line
          shared={shared}
          points={points}
          title={t('dvQuality')}
          info={t('dvQualityInfo')}
          legend
          bars={[
            {
              key: 't3',
              label: t('dvTop3Share'),
              color: 'var(--viz-good)',
              values: points.map((p) => (p.top3 === null ? null : p.top3 * 100)),
            },
            {
              key: 't10',
              label: t('dvTop10Share'),
              color: 'var(--viz-info)',
              values: points.map((p) => (p.top10 === null ? null : p.top10 * 100)),
            },
          ]}
          format={(v) => shared.fmt.pct(v)}
        />
      </Row>
      <Row>
        <Line
          shared={shared}
          points={points}
          title={t('dvPerKeyword')}
          info={t('dvPerKeywordInfo')}
          bars={[
            {
              key: 'k',
              label: t('dvPerKeyword'),
              color: 'var(--viz-domain-7)',
              values: points.map((p) => p.perKeyword),
              area: true,
            },
          ]}
          format={(v) => shared.fmt.dec(v)}
        />
        <Line
          shared={shared}
          points={points}
          title={t('dvPerVisit')}
          info={t('dvPerVisitInfo')}
          bars={[
            {
              key: 'v',
              label: t('dvPerVisit'),
              color: 'var(--viz-warn)',
              values: points.map((p) => p.perVisit),
              area: true,
            },
          ]}
          format={(v) => shared.cents(v)}
        />
        <YearOverYear shared={shared} />
      </Row>
      <Row>
        <BandsOverTime shared={shared} span={12} />
      </Row>
      <LinkRow shared={shared} />
      <DailyRow shared={shared} />
    </>
  )
}

function Trend({ shared, points }: { shared: Shared; points: HistoryPoint[] }) {
  const { t } = usePage()
  const dayText = useDayText()
  const [metric, setMetric] = useState<Metric>('traffic')
  const pick: Record<
    Metric,
    { organic: (p: HistoryPoint) => number | null; paid?: (p: HistoryPoint) => number | null }
  > = {
    traffic: { organic: (p) => p.traffic, paid: (p) => p.paidTraffic },
    keywords: { organic: (p) => p.keywords, paid: (p) => p.paidKeywords },
    value: { organic: (p) => p.valueUsd },
  }
  const chosen = pick[metric]
  const paid = chosen.paid ? points.map(chosen.paid) : []
  const plots: Plot[] = [
    {
      key: 'o',
      label: t('dvOrganic'),
      color: 'var(--viz-info)',
      values: points.map(chosen.organic),
      area: true,
    },
    ...(paid.some((v) => v)
      ? [{ key: 'p', label: t('dvPaidShort'), color: 'var(--viz-warn)', values: paid }]
      : []),
  ]
  const format = metric === 'value' ? shared.fmt.money : shared.fmt.big
  return (
    <Card
      title={t('dvTrend')}
      span={8}
      tools={
        <>
          <Renew shared={shared} block="figures" />
          <Legend items={plots.map((p) => ({ label: p.label, color: p.color }))} />
          <Segments
            label={t('dvMeasure')}
            value={metric}
            change={setMetric}
            options={[
              { value: 'traffic', label: t('dvTraffic') },
              { value: 'keywords', label: t('dvKeywords') },
              { value: 'value', label: t('dvValue') },
            ]}
          />
        </>
      }
    >
      <TimeChart
        label={t('dvTrend')}
        days={points.map((p) => p.day)}
        plots={plots}
        format={(v) => format(v)}
        dayText={dayText}
        height={230}
      />
    </Card>
  )
}

function Rhythm({ shared, points }: { shared: Shared; points: HistoryPoint[] }) {
  const { t } = usePage()
  const dayText = useDayText()
  const change = steps(points, (p) => p.traffic).slice(1)
  return (
    <Card title={t('dvRhythm')} info={t('dvRhythmInfo')} span={4}>
      <TimeChart
        zero
        label={t('dvRhythm')}
        days={change.map((p) => p.day)}
        plots={[
          {
            key: 'r',
            label: t('dvTraffic'),
            color: 'var(--viz-up)',
            colorOf: (v) => (v < 0 ? 'var(--viz-down)' : 'var(--viz-up)'),
            values: change.map((p) => p.value),
            bar: true,
          },
        ]}
        format={(v) => shared.fmt.signed(v)}
        dayText={dayText}
        height={230}
      />
    </Card>
  )
}

function Line({
  shared,
  points,
  title,
  info,
  bars,
  format,
  legend = false,
}: {
  shared: Shared
  points: HistoryPoint[]
  title: string
  info: string
  bars: Plot[]
  format: (v: number) => string
  legend?: boolean
}) {
  const dayText = useDayText()
  const known = bars.some((b) => b.values.filter((v) => v !== null).length > 1)
  if (!known) return <Missing shared={shared} block="figures" title={title} span={4} />
  return (
    <Card
      title={title}
      info={info}
      span={4}
      tools={
        legend || bars.length > 1 ? (
          <Legend items={bars.map((b) => ({ label: b.label, color: b.color }))} />
        ) : undefined
      }
    >
      <TimeChart
        zero={bars.some((b) => b.bar)}
        label={title}
        days={points.map((p) => p.day)}
        plots={bars}
        format={format}
        dayText={dayText}
        height={170}
      />
    </Card>
  )
}

function YearOverYear({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const dayText = useDayText()
  const rows = yearOverYear(shared.docs)
  if (!rows.some((r) => r.before !== null))
    return <Missing shared={shared} block="figures" title={t('dvYoy')} span={4} />
  return (
    <Card
      title={t('dvYoy')}
      info={t('dvYoyInfo')}
      span={4}
      tools={
        <Legend
          items={[
            { label: t('dvThisYear'), color: 'var(--viz-info)' },
            { label: t('dvLastYear'), color: 'var(--viz-neutral)' },
          ]}
        />
      }
    >
      <TimeChart
        label={t('dvYoy')}
        days={rows.map((r) => r.day)}
        plots={[
          {
            key: 'b',
            label: t('dvLastYear'),
            color: 'var(--viz-neutral)',
            values: rows.map((r) => r.before),
            bar: true,
          },
          {
            key: 'n',
            label: t('dvThisYear'),
            color: 'var(--viz-info)',
            values: rows.map((r) => r.now),
            bar: true,
          },
        ]}
        format={(v) => shared.fmt.big(v)}
        dayText={dayText}
        height={170}
      />
    </Card>
  )
}

function LinkRow({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const dayText = useDayText()
  const rows = withinMonths(linkHistoryRows(shared.docs), (r) => r.date, monthsBack(shared.span))
  const series = [
    {
      key: 'domains',
      title: t('dvDomains'),
      color: 'var(--viz-domain-4)',
      values: rows.map((r) => r.domains ?? null),
      format: shared.fmt.big,
    },
    {
      key: 'rank',
      title: t('dvAuthority'),
      color: 'var(--viz-domain-2)',
      values: rows.map((r) => (r.rank === undefined ? null : Math.round(r.rank / 10))),
      format: shared.fmt.int,
    },
    {
      key: 'links',
      title: t('dvLinks'),
      color: 'var(--viz-domain-3)',
      values: rows.map((r) => r.links),
      format: shared.fmt.big,
    },
  ]
  return (
    <Row>
      {series.map((s) =>
        rows.length < 2 ? (
          <Missing key={s.key} shared={shared} block="links" title={s.title} span={4} />
        ) : (
          <Card key={s.key} title={s.title} span={4}>
            <TimeChart
              label={s.title}
              days={rows.map((r) => r.date.slice(0, 8) + '01')}
              plots={[{ key: s.key, label: s.title, color: s.color, values: s.values, area: true }]}
              format={(v) => s.format(v)}
              dayText={dayText}
              height={150}
            />
          </Card>
        ),
      )}
    </Row>
  )
}

// Daily links of the period and the domains gained and lost on each day.
function DailyRow({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const days = withinDays(linkDayRows(shared.docs), shared.span)
  const changes = withinDays(linkChangeRows(shared.docs), shared.span)
  const dayText = (day: string, long?: boolean) => formatDay(day, locale, !!long)
  const sum = (pick: (r: (typeof changes)[number]) => number | undefined) =>
    changes.reduce((s, r) => s + (pick(r) ?? 0), 0)
  // Domains when the index states them, links otherwise.
  const byDomain = changes.some((r) => r.newDomains !== undefined)
  const gained = byDomain ? sum((r) => r.newDomains) : sum((r) => r.newLinks)
  const lost = byDomain ? sum((r) => r.lostDomains) : sum((r) => r.lostLinks)
  return (
    <Row>
      {days.length < 2 ? (
        <Missing shared={shared} block="daily" title={t('dvDailyLinks')} span={8} />
      ) : (
        <Card
          title={t('dvDailyLinks')}
          info={t('dvDailyLinksInfo')}
          span={8}
          tools={
            <>
              <Legend
                items={[
                  { label: t('dvDomains'), color: 'var(--viz-domain-4)' },
                  { label: t('dvLinks'), color: 'var(--viz-domain-3)', dashed: true },
                ]}
              />
              <Renew shared={shared} block="daily" />
            </>
          }
        >
          <TimeChart
            label={t('dvDailyLinks')}
            days={days.map((r) => r.date)}
            plots={[
              {
                key: 'd',
                label: t('dvDomains'),
                color: 'var(--viz-domain-4)',
                values: days.map((r) => r.domains ?? null),
                area: true,
              },
            ]}
            format={(v) => shared.fmt.big(v)}
            dayText={dayText}
            height={190}
          />
          <TimeChart
            label={t('dvLinks')}
            days={days.map((r) => r.date)}
            plots={[
              {
                key: 'l',
                label: t('dvLinks'),
                color: 'var(--viz-domain-3)',
                values: days.map((r) => r.links),
                dashed: true,
              },
            ]}
            format={(v) => shared.fmt.big(v)}
            dayText={dayText}
            height={110}
          />
        </Card>
      )}
      {changes.length < 2 ? (
        <Missing shared={shared} block="daily" title={t('dvLinkChanges')} span={4} />
      ) : (
        <Card title={t('dvLinkChanges')} info={t('dvLinkChangesInfo')} span={4}>
          <dl className="dv-facts">
            <div>
              <dt>{byDomain ? t('dvNewDomains') : t('dvNewLinks')}</dt>
              <dd>
                <Num text={'+' + shared.fmt.int(gained)} tone="good" />
              </dd>
            </div>
            <div>
              <dt>{byDomain ? t('dvLostDomains') : t('dvLostLinks')}</dt>
              <dd>
                <Num text={'−' + shared.fmt.int(lost)} tone="bad" />
              </dd>
            </div>
            <div>
              <dt>{t('dvNet')}</dt>
              <dd>
                <Num
                  text={shared.fmt.signed(gained - lost)}
                  tone={gained > lost ? 'good' : gained < lost ? 'bad' : 'neutral'}
                />
              </dd>
            </div>
          </dl>
          <TimeChart
            label={t('dvLinkChanges')}
            days={changes.map((r) => r.date)}
            plots={[
              {
                key: 'n',
                label: t('dvNet'),
                color: 'var(--viz-up)',
                values: changes.map((r) =>
                  byDomain ? (r.newDomains ?? 0) - (r.lostDomains ?? 0) : r.newLinks - r.lostLinks,
                ),
                bar: true,
                colorOf: (v) => (v < 0 ? 'var(--viz-down)' : 'var(--viz-up)'),
              },
            ]}
            format={(v) => shared.fmt.int(v)}
            dayText={dayText}
            zero
            height={200}
          />
        </Card>
      )}
    </Row>
  )
}

// ---------------------------------------------------------------------------
// The data status, once at the end of every tab: each block with its last
// stand, the days it was fetched on and the price of renewing it.
export function Stands({ shared }: { shared: Shared }) {
  const { t, locale, site } = usePage()
  const days = standDays(shared.observations, shared.domain)
  const from = new Date(Date.parse(shared.today) - 480 * 86400000).toISOString().slice(0, 10)
  const at = (day: string) =>
    Math.max(
      0,
      Math.min(
        100,
        ((Date.parse(day) - Date.parse(from)) / (Date.parse(shared.today) - Date.parse(from))) * 100,
      ),
    )
  const own = shared.own
    ? [
        site.indicators?.search?.current?.days.at(-1)?.date && [
          t('dvSourceSearch'),
          site.indicators.search.current.days.at(-1)!.date,
        ],
        site.indicators?.traffic?.current?.days.at(-1)?.date && [
          t('dvSourceVisitors'),
          site.indicators.traffic.current.days.at(-1)!.date,
        ],
        site.latest &&
          site.latest.domain === site.domain &&
          site.latest.source !== 'sample' && [
            t('dvSourceAudit'),
            new Date(site.latest.checkedAt).toISOString().slice(0, 10),
          ],
      ].filter((x): x is [string, string] => !!x)
    : []
  return (
    <section className="dv-stands" aria-label={t('dvStands')}>
      <h2 className="dv-stands-title">{t('dvStands')}</h2>
      <ul>
        {blockNames
          .filter((block) => block !== 'links' || shared.groups.includes('backlinks'))
          .map((block) => {
            const state = shared.states[block]
            const price = shared.priceOf(state.due)
            return (
              <li key={block}>
                <span className={'dv-state ' + state.state} title={t(stateLabel[state.state])} />
                <span className="dv-stand-name">{t(blockLabel[block])}</span>
                <span className="dv-stand-line" aria-hidden="true">
                  {(days.get(block) ?? []).map((d) => (
                    <Placed key={d.at} x={at(d.day) / 100} y={1} className="dv-stand-mark">
                      <span title={formatDay(d.day, locale)} />
                    </Placed>
                  ))}
                </span>
                <span className="dv-stand-day">
                  {state.date ? formatDay(state.date, locale) : t('dvBuyNone')}
                </span>
                <span className="dv-stand-action">
                  {state.due.length > 0 && shared.canBuy && price !== undefined ? (
                    <Button variant="link" disabled={shared.busy} onClick={() => shared.buy(state.due)}>
                      {t('dvFetch')} · {euro(price, locale)}
                    </Button>
                  ) : (
                    <Num
                      text={t(stateLabel[state.state])}
                      tone={state.state === 'fresh' ? 'good' : 'neutral'}
                    />
                  )}
                </span>
              </li>
            )
          })}
      </ul>
      {own.length > 0 && (
        <p className="sub">
          {t('dvFreeSources')}{' '}
          {own.map(([name, day]) => name + ' ' + formatDay(day, locale)).join(' · ')}
        </p>
      )}
    </section>
  )
}
const stateLabel = { fresh: 'dvStateFresh', stale: 'dvStateStale', missing: 'dvStateMissing' } as const
