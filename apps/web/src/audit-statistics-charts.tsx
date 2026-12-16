import { useId, type KeyboardEvent } from 'react'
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
  // Axis label of a column when the full label does not fit below it.
  short?: string | undefined
}
// Rows with dot, label, share, count and bar. Each count opens its pages.
export function Breakdown({
  rows,
  total,
  bars = true,
  links = false,
}: {
  rows: Slice[]
  total: number
  bars?: boolean
  // Counts of link occurrences instead of pages.
  links?: boolean
}) {
  const { t, locale } = usePage()
  return (
    <ul className={'as-breakdown' + (bars ? ' bars' : '')}>
      {rows.map((row) => (
        <li key={row.key}>
          <span className={'as-dot ' + row.tone} aria-hidden="true" />
          <span className="as-label" title={row.label}>
            {row.label}
          </span>
          {bars && <Meter value={row.value} total={total} tone={row.tone} />}
          <span className="as-share">{percent(row.value, total, locale)}</span>
          <span className="as-count">
            {row.open && row.value > 0 ? (
              <Button
                variant="link"
                aria-label={t(links ? 'asOpenLinks' : 'asOpenPages', {
                  label: row.label,
                  count: row.value,
                })}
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

// Ring of shares with the leading figure in its centre. Segments open the same
// pages as the legend rows, the legend stays the keyboard and screen reader path.
export function Donut({
  rows,
  total,
  figure,
  caption,
  label,
  links = false,
}: {
  rows: Slice[]
  total: number
  figure: string
  caption: string
  label: string
  links?: boolean
}) {
  const { locale } = usePage()
  const parts = rows.filter((row) => row.value > 0)
  let start = 0
  return (
    <div className="as-donut-figure">
      <div className="as-donut">
        <svg viewBox="0 0 42 42" role="img" aria-label={label}>
          <title>{label}</title>
          <circle className="as-donut-track" cx="21" cy="21" r="15.915" />
          {total > 0 &&
            parts.map((row) => {
              const share = (100 * row.value) / total
              const gap = parts.length > 1 ? Math.min(0.8, share / 3) : 0
              const offset = 25 - start
              start += share
              return (
                <circle
                  key={row.key}
                  className={'as-donut-part ' + row.tone + (row.open ? ' open' : '')}
                  cx="21"
                  cy="21"
                  r="15.915"
                  strokeDasharray={`${Math.max(share - gap, 0.4)} ${100 - Math.max(share - gap, 0.4)}`}
                  strokeDashoffset={offset}
                  onClick={row.open}
                >
                  <title>
                    {row.label +
                      ' · ' +
                      row.value.toLocaleString(locale) +
                      ' · ' +
                      percent(row.value, total, locale)}
                  </title>
                </circle>
              )
            })}
        </svg>
        <span className="as-donut-centre" aria-hidden="true">
          <strong>{figure}</strong>
          <small>{caption}</small>
        </span>
      </div>
      <Breakdown rows={rows} total={total} bars={false} links={links} />
    </div>
  )
}

// Vertical bars for an ordered distribution such as click depth or page size.
export function Columns({ rows, total, label }: { rows: Slice[]; total: number; label: string }) {
  const { t, locale } = usePage()
  const top = Math.max(1, ...rows.map((row) => row.value))
  return (
    <div className="as-columns" role="list" aria-label={label}>
      {rows.map((row) => {
        const text =
          row.label +
          ' · ' +
          row.value.toLocaleString(locale) +
          ' · ' +
          percent(row.value, total, locale)
        const height = row.value ? Math.max(2, (100 * row.value) / top) : 0
        const body = (
          <>
            <strong>{row.value.toLocaleString(locale)}</strong>
            <svg
              className="as-column-bar"
              viewBox="0 0 10 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect className="track" x="0" y="0" width="10" height="100" />
              <rect x="0" y={100 - height} width="10" height={height} />
            </svg>
            <small>{row.short ?? row.label}</small>
          </>
        )
        return (
          <span role="listitem" key={row.key} className={'as-column ' + row.tone} title={text}>
            {row.open && row.value > 0 ? (
              <Button
                variant="ghost"
                aria-label={t('asOpenPages', { label: row.label, count: row.value })}
                onClick={row.open}
              >
                {body}
              </Button>
            ) : (
              <span className="as-column-static">
                <span className="sr">{text}</span>
                <span aria-hidden="true" className="as-column-body">
                  {body}
                </span>
              </span>
            )}
          </span>
        )
      })}
    </div>
  )
}

// Horizontal bars with one stacked segment per severity, for example findings
// per category. Each segment opens its own target when one is given.
export type StackedRow = {
  key: string
  label: string
  parts: { key: string; label: string; value: number; tone: Tone; open?: (() => void) | undefined }[]
}
export function StackedBars({ rows, label }: { rows: StackedRow[]; label: string }) {
  const { locale } = usePage()
  const sum = (row: StackedRow) => row.parts.reduce((all, part) => all + part.value, 0)
  const top = Math.max(1, ...rows.map(sum))
  return (
    <ul className="as-stacked" aria-label={label}>
      {rows.map((row) => {
        const total = sum(row)
        let x = 0
        return (
          <li key={row.key}>
            <span className="as-label" title={row.label}>
              {row.label}
            </span>
            <svg className="as-stacked-bar" viewBox="0 0 100 10" preserveAspectRatio="none">
              <rect className="track" width="100" height="10" rx="2" />
              {row.parts
                .filter((part) => part.value > 0)
                .map((part) => {
                  const width = Math.max(0.8, (100 * part.value) / top)
                  const left = x
                  x += width
                  const text = row.label + ' · ' + part.label + ' · ' + part.value.toLocaleString(locale)
                  const open = part.open
                  return (
                    <rect
                      key={part.key}
                      className={'as-stacked-part ' + part.tone + (open ? ' open' : '')}
                      x={left}
                      width={width}
                      height="10"
                      {...(open
                        ? {
                            role: 'button',
                            tabIndex: 0,
                            'aria-label': text,
                            onClick: open,
                            onKeyDown: (event: KeyboardEvent) => {
                              if (event.key !== 'Enter' && event.key !== ' ') return
                              event.preventDefault()
                              open()
                            },
                          }
                        : { 'aria-label': text })}
                    >
                      <title>{text}</title>
                    </rect>
                  )
                })}
            </svg>
            <span className="as-count">{total.toLocaleString(locale)}</span>
          </li>
        )
      })}
    </ul>
  )
}

export function percent(value: number, total: number, locale: string) {
  return total > 0
    ? (value / total).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })
    : '–'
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
