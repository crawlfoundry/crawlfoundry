import { useId, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { useSessionPage as usePage } from './context.ts'

export type Tone = 'teal' | 'blue' | 'amber' | 'red' | 'neutral' | 'purple'
export type Point = { time: number; value: number }

const shortDate = (time: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short' }).format(time)
function ticks(max: number) {
  if (max <= 4) return [0, 1, 2, 3, 4]
  const raw = max / 4
  const power = Math.pow(10, Math.floor(Math.log10(raw)))
  const factor = raw / power
  const step = (factor <= 1 ? 1 : factor <= 2 ? 2 : factor <= 5 ? 5 : 10) * power
  return [0, step, step * 2, step * 3, step * 4]
}

// Area chart over runs, oldest left. Values are counts of one run each.
export function RunChart({ points, tone, label }: { points: Point[]; tone: Tone; label: string }) {
  const { locale } = usePage()
  const gradient = useId()
  if (points.length < 2) return null
  const scale = ticks(Math.max(...points.map((p) => p.value)))
  const top = scale.at(-1) || 1
  const [w, h, left, bottom] = [320, 112, 30, 18]
  const x = (i: number) => left + ((w - left - 6) * i) / (points.length - 1)
  const y = (v: number) => 6 + (h - bottom - 6) * (1 - v / top)
  const line = points.map((p, i) => x(i).toFixed(1) + ',' + y(p.value).toFixed(1)).join(' ')
  const middle = Math.floor((points.length - 1) / 2)
  return (
    <svg className={'as-chart ' + tone} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      <title>{label}</title>
      <defs>
        <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {scale.map((v) => (
        <g key={v} className="as-gridline">
          <line x1={left} x2={w - 6} y1={y(v)} y2={y(v)} />
          <text x={left - 6} y={y(v) + 3} textAnchor="end">
            {v.toLocaleString(locale, { notation: 'compact' })}
          </text>
        </g>
      ))}
      <polygon
        points={`${x(0)},${y(0)} ${line} ${x(points.length - 1)},${y(0)}`}
        fill={`url(#${gradient})`}
      />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.8" />
      {points.map((p, i) => (
        <circle key={p.time + '/' + i} cx={x(i)} cy={y(p.value)} r="2.4" fill="currentColor">
          <title>{shortDate(p.time, locale) + ' · ' + p.value.toLocaleString(locale)}</title>
        </circle>
      ))}
      {[0, middle, points.length - 1]
        .filter((i, n, all) => all.indexOf(i) === n)
        .map((i) => (
          <text
            key={i}
            className="as-axis"
            x={x(i)}
            y={h - 3}
            textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
          >
            {shortDate(points[i]!.time, locale)}
          </text>
        ))}
    </svg>
  )
}

// Two stacked counts per run, for example errors over warnings.
export function StackedRuns({
  runs,
  label,
  open,
}: {
  runs: { time: number; first: number; second: number; id: string }[]
  label: string
  open?: (id: string) => void
}) {
  const { locale } = usePage()
  const top = Math.max(1, ...runs.map((r) => r.first + r.second))
  return (
    <div className="as-stack" role="list" aria-label={label}>
      {runs.map((run) => {
        const body = (
          <>
            <svg
              className="as-stack-bar"
              viewBox="0 0 10 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                className="second"
                x="0"
                width="10"
                y={100 - (100 * (run.first + run.second)) / top}
                height={(100 * run.second) / top}
              />
              <rect
                className="first"
                x="0"
                width="10"
                y={100 - (100 * run.first) / top}
                height={(100 * run.first) / top}
              />
            </svg>
            <small>{shortDate(run.time, locale)}</small>
          </>
        )
        const text =
          shortDate(run.time, locale) +
          ' · ' +
          run.first.toLocaleString(locale) +
          ' / ' +
          run.second.toLocaleString(locale)
        return (
          <span role="listitem" key={run.id} title={text}>
            {open ? (
              <Button variant="ghost" aria-label={text} onClick={() => open(run.id)}>
                {body}
              </Button>
            ) : (
              body
            )}
          </span>
        )
      })}
    </div>
  )
}

export function Meter({ value, total, tone }: { value: number; total: number; tone: Tone }) {
  const share = total > 0 ? Math.min(100, (100 * value) / total) : 0
  return (
    <svg
      className={'as-meter ' + tone}
      viewBox="0 0 100 6"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect className="track" width="100" height="6" rx="3" />
      {share > 0 && <rect width={Math.max(share, 2)} height="6" rx="3" />}
    </svg>
  )
}

export type Slice = {
  key: string
  label: string
  value: number
  tone: Tone
  open?: (() => void) | undefined
}
// Rows with dot, label, share, count and bar. Each count opens its pages.
export function Breakdown({
  rows,
  total,
  bars = true,
}: {
  rows: Slice[]
  total: number
  bars?: boolean
}) {
  const { t, locale } = usePage()
  return (
    <ul className={'as-breakdown' + (bars ? ' bars' : '')}>
      {rows.map((row) => (
        <li key={row.key}>
          <span className={'as-dot ' + row.tone} aria-hidden="true" />
          <span className="as-label">{row.label}</span>
          {bars && <Meter value={row.value} total={total} tone={row.tone} />}
          <span className="as-share">{percent(row.value, total, locale)}</span>
          <span className="as-count">
            {row.open && row.value > 0 ? (
              <Button
                variant="link"
                aria-label={t('asOpenPages', { label: row.label, count: row.value })}
                onClick={row.open}
              >
                {row.value.toLocaleString(locale)}
              </Button>
            ) : (
              row.value.toLocaleString(locale)
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function percent(value: number, total: number, locale: string) {
  return total > 0
    ? (value / total).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })
    : '–'
}

// A large share with a bar and the leading slices of its distribution.
export function ShareFigure({
  value,
  total,
  tone,
  caption,
  children,
}: {
  value: number
  total: number
  tone: Tone
  caption: string
  children: ReactNode
}) {
  const { locale } = usePage()
  return (
    <div className="as-share-figure">
      <div>
        <strong>{percent(value, total, locale)}</strong>
        <Meter value={value} total={total} tone={tone} />
        <small>{caption}</small>
      </div>
      {children}
    </div>
  )
}

// Signed change against the previous run. Lower is better unless positive.
export function Change({
  value,
  positive = false,
}: {
  value: number | null
  positive?: boolean | undefined
}) {
  const { t, locale } = usePage()
  if (value === null) return null
  const text = value ? value.toLocaleString(locale, { signDisplay: 'always' }) : '±0'
  const tone = value === 0 ? 'neutral' : value > 0 === positive ? 'teal' : 'red'
  return (
    <span className={'as-change ' + tone}>
      <span className="sr">{t('asChangeLabel', { delta: text })}</span>
      <span aria-hidden="true">
        {value ? (value > 0 ? '↗ ' : '↘ ') : ''}
        {text}
      </span>
    </span>
  )
}
