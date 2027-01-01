import { useState } from 'react'
import { Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import {
  dailyMoves,
  historySeries,
  linkDayRows,
  linkHistoryRows,
  monthsBack,
  withinDays,
  steps,
  withinMonths,
  yearOverYear,
  type HistoryPoint,
} from '@crawlfoundry/contracts/domain-view'
import { Swatch, TimeChart, type Plot } from './domain-view-charts.tsx'
import { Card, Legend, Missing, Num, Renew, Row, useMonthNote } from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import { BandsOverTime } from './domain-view-overview.tsx'
import type { Label } from './messages.ts'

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
        <Balance shared={shared} points={points} />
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

// How many keywords rose, came, fell and went, month by month on both sides of zero.
const moves = [
  { key: 'up', label: 'dvUp', color: 'var(--viz-up)', sign: 1 },
  { key: 'gained', label: 'dvNew', color: 'var(--viz-up)', sign: 1, hatched: true },
  { key: 'down', label: 'dvDown', color: 'var(--viz-down)', sign: -1 },
  { key: 'lost', label: 'dvLostShort', color: 'var(--viz-down)', sign: -1, hatched: true },
] as const satisfies (Pick<Plot, 'color' | 'hatched'> & {
  key: keyof HistoryPoint
  label: Label
  sign: number
})[]
function Balance({ shared, points }: { shared: Shared; points: HistoryPoint[] }) {
  const { t } = usePage()
  const dayText = useDayText()
  const note = useMonthNote(shared)
  const known = points.filter((p) => moves.some(({ key }) => p[key] !== null))
  const last = known.at(-1)
  if (!last || known.length < 2)
    return <Missing shared={shared} block="figures" title={t('dvNetBalance')} span={4} />
  return (
    <Card
      title={t('dvNetBalance')}
      info={t('dvNetBalanceInfo')}
      span={4}
      tools={<span className="dv-month">{dayText(last.day, true)}</span>}
    >
      <dl className="dv-moves">
        {moves.map(({ key, label, color, ...rest }) => (
          <div key={key}>
            <dt>
              <Swatch color={color} hatched={'hatched' in rest} />
              {t(label)}
            </dt>
            <dd title={last[key] === null ? t('dvMoveUnknown') : undefined}>
              {last[key] === null ? '–' : shared.fmt.int(last[key])}
            </dd>
          </div>
        ))}
      </dl>
      <TimeChart
        piled
        label={t('dvNetBalance')}
        days={points.map((p) => p.day)}
        plots={moves.map(({ key, label, color, sign, ...rest }) => ({
          ...{ key, color, bar: true, label: t(label), hatched: 'hatched' in rest },
          values: points.map((p) => (p[key] === null ? null : p[key] * sign)),
        }))}
        format={(v) => shared.fmt.signed(v)}
        dayText={dayText}
        note={note}
        height={150}
      />
    </Card>
  )
}

function Trend({ shared, points }: { shared: Shared; points: HistoryPoint[] }) {
  const { t } = usePage()
  const dayText = useDayText()
  const note = useMonthNote(shared)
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
    ...(paid.some((v) => v !== null)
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
        note={note}
        height={230}
      />
    </Card>
  )
}

function Rhythm({ shared, points }: { shared: Shared; points: HistoryPoint[] }) {
  const { t } = usePage()
  const dayText = useDayText()
  const note = useMonthNote(shared)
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
        note={note}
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
  const note = useMonthNote(shared)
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
        note={note}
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
  const note = useMonthNote(shared)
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
              note={note}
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
  const { rows: changes, byDomain, gained, lost } = dailyMoves(shared.docs, shared.span)
  const dayText = (day: string, long?: boolean) => formatDay(day, locale, !!long)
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
                  byDomain ? r.newDomains! - r.lostDomains! : r.newLinks - r.lostLinks,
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
