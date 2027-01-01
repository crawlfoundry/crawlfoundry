import { useState } from 'react'
import { Notice, Segments, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import {
  bandsOf,
  missing,
  monthSeries,
  shortHost,
  type useDuel,
  type Line,
  type Side,
} from './competitors-data.ts'
import { LineChart, Mark, Meter } from './competitors-chart.tsx'
import { Card, FetchButton, type Shared } from './competitors-parts.tsx'
import {
  drawable,
  historyData,
  historyLines,
  useHistoryText,
  type HistoryMetric,
} from './competitors-history.tsx'

export type DuelData = NonNullable<ReturnType<typeof useDuel>['data']>
export type Row = {
  label: string
  note: string
  a: number | null | undefined
  b: number | null | undefined
  text: (v: number) => string
  // Smaller is better: positions and lost keywords.
  low?: boolean
  // From the own rankings measurement.
  own?: boolean
}

// Who had more organic traffic per month of the market history, and whether the lead changed.
export function marketLeads(shared: Shared, A: Side, B: Side) {
  const a = monthSeries(shared.figures.get(A.host), 'traffic')
  const b = monthSeries(shared.figures.get(B.host), 'traffic')
  const months = [...a.keys()].filter((m) => b.has(m)).sort()
  let before: 'a' | 'b' | undefined
  return months.map((month) => {
    const va = a.get(month)!
    const vb = b.get(month)!
    const leader: 'a' | 'b' = va >= vb ? 'a' : 'b'
    const changed = before !== undefined && before !== leader
    before = leader
    return { month, a: va, b: vb, leader, changed }
  })
}

// Rank bands of the organic market keywords of both sides.
export function MarketMirror({
  shared,
  A,
  B,
  nameA,
  nameB,
}: {
  shared: Shared
  A: Side
  B: Side
  nameA: string
  nameB: string
}) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const ma = shared.markets.get(A.host)
  const mb = shared.markets.get(B.host)
  const a = bandsOf(ma)
  const b = bandsOf(mb)
  const date = [ma?.date, mb?.date]
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
  const lines: Line[] = [A.host, B.host]
    .filter((host) => !shared.markets.get(host)?.organic)
    .flatMap((domain) =>
      missing(shared.figures.get(domain), ['history']).map((module) => ({ domain, module })),
    )
  return (
    <Card
      title={t('caDistribution')}
      note={date ? t('caMarketAsOf', { date: formatDay(date, locale, false) }) : t('caMarket')}
      foot={
        <span className="ca-legend">
          <span title={A.host}>
            <Mark side={A} /> {nameA} · {fmt.big(ma?.organic?.keywords)}
          </span>
          <span title={B.host}>
            <Mark side={B} /> {nameB} · {fmt.big(mb?.organic?.keywords)}
          </span>
          <span className="ca-grow" />
          {lines.length > 0 && <FetchButton shared={shared} lines={lines} domain={B.host} />}
        </span>
      }
    >
      <MirrorBands A={A} B={B} a={a ?? []} b={b ?? []} fmt={fmt} />
    </Card>
  )
}

// One row of the pair: values beside their bars and the factor of the better side.
export function PairRow({
  row,
  A,
  B,
  nameA,
  nameB,
}: {
  row: Row
  A: Side
  B: Side
  nameA: string
  nameB: string
}) {
  const { t, locale } = usePage()
  const { a, b } = row
  // Positions: the better (smaller) one gets the longer bar.
  const bar = (v: number | null | undefined) =>
    v == null ? 0 : row.low && row.label === t('caAvg') ? 101 - v : v
  const max = Math.max(bar(a), bar(b)) || 1
  const better = a == null || b == null || a === b ? undefined : a < b === !!row.low ? 'a' : 'b'
  const factor = (() => {
    if (a == null || b == null) return undefined
    if (a === b) return t('caEven')
    const [good, bad] = better === 'a' ? [a, b] : [b, a]
    const name = better === 'a' ? nameA : nameB
    if (row.low && good === 0) return undefined
    const ratio = row.low ? bad / good : good / bad
    if (!Number.isFinite(ratio) || bad === 0 || good === 0) return t('caOnly', { name })
    return '×' + ratio.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' ' + name
  })()
  return (
    <tr>
      <td className={'ca-pair-val a' + (better === 'a' ? ' lead' : '')}>
        {a == null ? '–' : row.text(a)}
      </td>
      <td className="ca-pair-bar a">
        <Meter flip parts={[{ share: bar(a) / max, color: A.color }]} />
      </td>
      <th scope="row">
        {row.label}
        <small>{row.note}</small>
      </th>
      <td className="ca-pair-bar b">
        <Meter parts={[{ share: bar(b) / max, color: B.color }]} />
      </td>
      <td className={'ca-pair-val b' + (better === 'b' ? ' lead' : '')}>
        {b == null ? '–' : row.text(b)}
      </td>
      <td className="ca-factor-cell">
        {factor && (
          <span
            className={'ca-factor ' + (better === 'a' ? A.tone : better === 'b' ? B.tone : '')}
            title={factor}
          >
            {better === 'a' && <span aria-hidden="true">◀ </span>}
            {factor}
            {better === 'b' && <span aria-hidden="true"> ▶</span>}
          </span>
        )}
      </td>
    </tr>
  )
}

// A position as a chip in the colour of its rank band, a dashed chip without one.
export function Rank({ value }: { value: number | null }) {
  if (value === null) return <span className="ca-rankchip none">–</span>
  const band = value <= 3 ? 1 : value <= 10 ? 2 : value <= 20 ? 3 : value <= 50 ? 4 : 5
  return <span className={'ca-rankchip r' + band}>{value}</span>
}

export function DuelHistory({ shared, A, B }: { shared: Shared; A: Side; B: Side }) {
  const { t } = usePage()
  const pair = [A, B]
  const options = (['visibility', 'traffic', 'keywords', 'paid'] as HistoryMetric[]).filter(
    (m) => m !== 'visibility' || shared.measured,
  )
  const ready = options.filter((m) => drawable(historyData(shared, pair, m).lines))
  const [chosen, choose] = useState<HistoryMetric>()
  const metric = chosen ?? (ready.includes('traffic') ? 'traffic' : (ready[0] ?? options[0]!))
  const { label, format, pointText } = useHistoryText(shared, metric)
  const { points, lines } = historyData(shared, pair, metric)
  const ok = drawable(lines)
  const buy = historyLines(shared, metric, [A.host, B.host])
  return (
    <Card
      title={t('caHistory')}
      tools={
        <Segments
          label={t('caMetric')}
          value={metric}
          options={options.map((m) => ({ value: m, label: label[m] }))}
          change={(next) => choose(next)}
        />
      }
      foot={
        <span className="ca-legend">
          <span title={A.host}>
            <Mark side={A} /> {A.own ? t('caYou') : shortHost(A.host)}
          </span>
          <span title={B.host}>
            <Mark side={B} /> {shortHost(B.host)}
          </span>
          <span className="ca-grow" />
          {ok ? (
            <span>{metric === 'visibility' ? t('caHistoryFoot') : t('caMonthly')}</span>
          ) : (
            buy.length > 0 && (
              <FetchButton
                shared={shared}
                lines={buy}
                domain={t('caHistory')}
                label={t('caFetchHistory')}
              />
            )
          )}
        </span>
      }
    >
      {ok ? (
        <LineChart
          days={points}
          lines={lines}
          format={format}
          dayText={pointText}
          height={230}
          width={330}
          label={t('caHistory') + ' · ' + label[metric]}
        />
      ) : (
        <Notice
          icon="chart"
          title={t(metric === 'visibility' ? 'caHistoryFewShort' : 'caHistoryMarketNone')}
        />
      )}
    </Card>
  )
}

const bandNames = ['1–3', '4–10', '11–20', '21–50', '51–100']
// Share of each rank band, the left side mirrored against the right.
export function MirrorBands({
  A,
  B,
  a,
  b,
  fmt,
}: {
  A: Side
  B: Side
  a: number[]
  b: number[]
  fmt: Shared['fmt']
}) {
  const { t } = usePage()
  const ta = a.reduce((x, y) => x + y, 0)
  const tb = b.reduce((x, y) => x + y, 0)
  const share = (v: number, total: number) => (total ? (v / total) * 100 : 0)
  const max = Math.max(1, ...a.map((v) => share(v, ta)), ...b.map((v) => share(v, tb)))
  return (
    <div className="ca-mini ca-mirror">
      <Table caption={t('caDistribution')}>
        <thead>
          <tr>
            <th scope="col" className="number">
              {A.own ? t('caYou') : shortHost(A.host)}
            </th>
            <th scope="col">
              <span className="ca-hidden">{A.host}</span>
            </th>
            <th scope="col">{t('caBand')}</th>
            <th scope="col">
              <span className="ca-hidden">{B.host}</span>
            </th>
            <th scope="col" title={B.host}>
              {shortHost(B.host)}
            </th>
          </tr>
        </thead>
        <tbody>
          {bandNames.map((name, i) => (
            <tr key={name}>
              <td className="number ca-num">{ta ? fmt.int(share(a[i] ?? 0, ta)) + ' %' : '–'}</td>
              <td className="ca-bar-cell">
                <Meter flip parts={[{ share: share(a[i] ?? 0, ta) / max, color: A.color }]} />
              </td>
              <th scope="row">
                <span className={'ca-band-chip r' + (i + 1)}>{name}</span>
              </th>
              <td className="ca-bar-cell">
                <Meter parts={[{ share: share(b[i] ?? 0, tb) / max, color: B.color }]} />
              </td>
              <td className="ca-num">{tb ? fmt.int(share(b[i] ?? 0, tb)) + ' %' : '–'}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}
