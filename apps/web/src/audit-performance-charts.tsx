import type { KeyboardEvent } from 'react'
import type { Distribution } from '@crawlfoundry/contracts/audit-performance'
import { Part } from '@crawlfoundry/ui'
import { useSessionPage as usePage } from './context.ts'
import {
  ChartTip,
  useTip,
  type Slice,
  type TipContent,
  type PartTone,
  type Tone,
} from './audit-statistics-charts.tsx'

// Milliseconds below one second stay whole, longer times read in seconds.
export function duration(value: number | null | undefined, locale: string) {
  if (value == null) return '–'
  return value < 1000
    ? Math.round(value).toLocaleString(locale) + ' ms'
    : (value / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) + ' s'
}
export function size(value: number | null | undefined, locale: string) {
  if (value == null) return '–'
  return value < 1024 * 1024
    ? Math.round(value / 1024).toLocaleString(locale) + ' KB'
    : (value / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 }) + ' MB'
}

// Good, needs improvement and poor from the first two bounds of a lab metric.
export type Rating = 'good' | 'improve' | 'poor'
export const ratingTone: Record<Rating, Tone> = { good: 'teal', improve: 'amber', poor: 'red' }
export function rate(value: number | null | undefined, bounds: readonly number[]): Rating | null {
  if (value == null) return null
  return value <= bounds[0]! ? 'good' : value <= bounds[1]! ? 'improve' : 'poor'
}
// Buckets of a distribution as columns. The bounds are inclusive upper limits.
export function distributionColumns(
  data: Distribution,
  format: (value: number) => string,
  tones: readonly Tone[],
): Slice[] {
  return data.counts.map((value, index) => {
    const bound = data.bounds[Math.min(index, 3)]!
    const label = index < 4 ? '≤ ' + format(bound) : '> ' + format(bound)
    return { key: String(index), label, short: label, value, tone: tones[index] ?? 'neutral' }
  })
}

// Good, improve and poor shares of a lab distribution as one thin bar.
export function SplitBar({
  data,
  label,
  names,
}: {
  data: Distribution
  label: string
  // Hover card: metric name and the names of good, improve and poor.
  names: { title: string; good: string; improve: string; poor: string }
}) {
  const { locale } = usePage()
  const tip = useTip()
  const [good, improve, ...poor] = data.counts
  const parts = [
    ['good', good ?? 0, names.good, 'teal'],
    ['medium', improve ?? 0, names.improve, 'amber'],
    ['poor', poor.reduce((sum, value) => sum + value, 0), names.poor, 'red'],
  ] as const
  const content: TipContent = {
    title: names.title,
    rows: parts.map(([, value, name, tone]) => ({
      label: name,
      value: value.toLocaleString(locale),
      tone,
    })),
  }
  return (
    <span ref={tip.host} className="as-tip-host pf-split-host">
      <span
        className="ap-split pf-split"
        role="img"
        aria-label={label}
        tabIndex={0}
        {...tip.target(content)}
      >
        {parts.map(([key, value]) => (value ? <Part key={key} className={key} value={value} /> : null))}
      </span>
      <ChartTip tip={tip} />
    </span>
  )
}

// Ticks from a round value at or below min up to max, so clustered points spread out.
function niceTicks(max: number, min = 0) {
  if (max <= 0) return [0, 1]
  const raw = Math.max(max - min, max / 20) / 4
  const power = Math.pow(10, Math.floor(Math.log10(raw)))
  const factor = raw / power
  const step = (factor <= 1 ? 1 : factor <= 2 ? 2 : factor <= 5 ? 5 : 10) * power
  const top = Math.ceil(max / step) * step
  const bottom = Math.max(0, Math.floor(min / step) * step)
  return Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step)
}

export type Dot = {
  key: string
  x: number
  y: number
  tone: Tone
  tip: TipContent
  open?: () => void
}
// Points of two measured values per page. Each point opens its page.
export function Scatter({
  dots,
  label,
  x,
  y,
}: {
  dots: Dot[]
  label: string
  x: { label: string; format: (value: number) => string }
  y: { label: string; format: (value: number) => string }
}) {
  const [w, h, left, bottom, top, right] = [320, 160, 30, 16, 6, 10]
  const low = (pick: (d: Dot) => number) => (dots.length ? Math.min(...dots.map(pick)) : 0)
  const xs = niceTicks(
    Math.max(0, ...dots.map((d) => d.x)),
    low((d) => d.x),
  )
  const ys = niceTicks(
    Math.max(0, ...dots.map((d) => d.y)),
    low((d) => d.y),
  )
  const [xMin, xMax] = [xs[0]!, xs.at(-1)! > xs[0]! ? xs.at(-1)! : xs[0]! + 1]
  const [yMin, yMax] = [ys[0]!, ys.at(-1)! > ys[0]! ? ys.at(-1)! : ys[0]! + 1]
  const px = (v: number) => left + ((w - left - right) * (v - xMin)) / (xMax - xMin)
  const py = (v: number) => top + (h - bottom - top) * (1 - (v - yMin) / (yMax - yMin))
  const tip = useTip()
  return (
    <div ref={tip.host} className="as-tip-host pf-scatter-host">
      <svg className="pf-scatter" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
        {ys.map((v) => (
          <g key={'y' + v} className="as-gridline">
            <line x1={left} x2={w - right} y1={py(v)} y2={py(v)} />
            <text x={left - 5} y={py(v) + 3} textAnchor="end">
              {y.format(v)}
            </text>
          </g>
        ))}
        {xs.map((v, i) => (
          <text
            key={'x' + v}
            className="as-axis"
            x={px(v)}
            y={h - bottom + 12}
            textAnchor={i === 0 ? 'start' : i === xs.length - 1 ? 'end' : 'middle'}
          >
            {x.format(v)}
          </text>
        ))}
        {dots.map((dot) => {
          const open = dot.open
          return (
            <circle
              key={dot.key}
              className={'pf-dot ' + dot.tone + (open ? ' open' : '')}
              cx={px(dot.x)}
              cy={py(dot.y)}
              r="4"
              tabIndex={0}
              {...tip.target(dot.tip)}
              {...(open
                ? {
                    role: 'button',
                    'aria-label': dot.tip.title,
                    onClick: open,
                    onKeyDown: (event: KeyboardEvent) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      open()
                    },
                  }
                : { 'aria-label': dot.tip.title })}
            />
          )
        })}
      </svg>
      <ChartTip tip={tip} />
    </div>
  )
}

export type Phase = { key: string; label: string; value: number; tone: PartTone }
// Consecutive phases of one load as a timeline: each row starts where the previous ended.
export function Timeline({ phases, label }: { phases: Phase[]; label: string }) {
  const { locale } = usePage()
  const total = phases.reduce((sum, phase) => sum + phase.value, 0) || 1
  const tip = useTip()
  let start = 0
  return (
    <div ref={tip.host} className="as-tip-host">
      <ul className="pf-timeline" aria-label={label}>
        {phases.map((phase) => {
          const left = (100 * start) / total
          const width = Math.max(phase.value ? 0.8 : 0, (100 * phase.value) / total)
          start += phase.value
          return (
            <li key={phase.key}>
              <span className="as-label" title={phase.label}>
                {phase.label}
              </span>
              <svg
                viewBox="0 0 100 8"
                preserveAspectRatio="none"
                aria-hidden="true"
                {...tip.target({
                  title: label,
                  rows: [
                    {
                      label: phase.label,
                      value:
                        duration(phase.value, locale) +
                        ' · ' +
                        Math.round((100 * phase.value) / total) +
                        ' %',
                      tone: phase.tone,
                    },
                  ],
                })}
              >
                <rect className="track" width="100" height="8" rx="2" />
                <rect
                  className={'as-stacked-part ' + phase.tone}
                  x={left}
                  width={width}
                  height="8"
                  rx="2"
                />
              </svg>
              <span className="as-count">{duration(phase.value, locale)}</span>
            </li>
          )
        })}
      </ul>
      <ChartTip tip={tip} />
    </div>
  )
}
