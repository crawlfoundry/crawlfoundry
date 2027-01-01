import { h, svg, type Child } from './dom.ts'
import { none } from './parts.ts'
import type { View } from './spec.ts'

// Drawn without a library: the shapes stretch with the display, the words beside them do not.
export type Series = {
  name: string
  // A color of the app such as var(--viz-self).
  color: string
  // One value per point. Null leaves a gap, never a zero.
  values: (number | null)[]
  dashed?: boolean
}
type ChartOptions = {
  label: string
  // What stands below the chart and in front of the values of one point.
  points: string[]
  series: Series[]
  format: (value: number) => string
  // For positions: the first place is at the top.
  reversed?: boolean
  // The scale starts here unless a value is lower.
  from?: number
  to?: number
}

// Round steps for three to five lines across the chart.
export function steps(low: number, high: number, factors = [1, 2, 2.5, 5]): number[] {
  const span = high - low || Math.abs(high) || 1
  const raw = span / 4
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = (factors.find((factor) => factor * power >= raw) ?? 10) * power
  const first = Math.floor(low / step) * step
  const count = Math.max(1, Math.ceil((high - first) / step - 1e-9))
  return Array.from({ length: count + 1 }, (_, i) => Number((first + i * step).toPrecision(12)))
}
const legend = (
  entries: { name: string; color: string; value: Child; dashed?: boolean | undefined }[],
) =>
  h(
    'ul',
    { class: 'legend' },
    entries.map(({ name, color, value, dashed }) =>
      h(
        'li',
        null,
        h('i', {
          class: dashed ? 'dashed' : undefined,
          style: { '--mark': color },
          'aria-hidden': 'true',
        }),
        h('span', null, name),
        value === undefined ? null : h('b', null, value),
      ),
    ),
  )

// A course over time. Pointing at it or pressing the arrow keys shows the values of one point.
export function lines(view: View, options: ChartOptions) {
  const { label, points, series, format, reversed, from, to } = options
  const all = series.flatMap(({ values }) => values.filter((value) => value !== null))
  const span = [Math.min(from ?? Infinity, ...all), Math.max(to ?? -Infinity, ...all)] as const
  // Places are whole numbers, and none is better than the first.
  const round = steps(...span, reversed ? [1, 2, 5] : undefined)
  const ticks = reversed ? round.map((tick) => Math.max(1, tick)) : round
  const low = ticks[0] ?? 0
  const high = ticks[ticks.length - 1] ?? 1
  const last = points.length - 1
  const x = (index: number) => (last ? (index / last) * 100 : 50)
  const y = (value: number) => {
    const share = ((value - low) / (high - low || 1)) * 100
    return reversed ? share : 100 - share
  }
  const shapes = series.map(({ color, values, dashed }) => {
    let path = ''
    values.forEach((value, index) => {
      if (value === null) return
      const start = index === 0 || values[index - 1] === null
      path += `${start ? 'M' : 'L'}${x(index).toFixed(2)} ${y(value).toFixed(2)}`
      // A single value between two gaps still shows as a dot.
      if (start && (index === last || values[index + 1] === null)) path += 'h.01'
    })
    return svg('path', { d: path, class: dashed ? 'dashed' : undefined, style: { stroke: color } })
  })
  const line = h('div', { class: 'cross', hidden: true })
  const dots = series.map(({ color }) =>
    h('i', { class: 'dot', hidden: true, style: { '--mark': color } }),
  )
  const place = h('span', { class: 'sub' })
  const values = h('div', { class: 'readout', role: 'status' })
  let at: number | undefined
  function show(index?: number) {
    at = index
    const shown = index ?? last
    place.textContent = points[shown] ?? ''
    line.hidden = index === undefined
    line.style.left = `${x(shown)}%`
    series.forEach(({ values }, number) => {
      const value = values[shown] ?? null
      const dot = dots[number]
      if (!dot) return
      dot.hidden = index === undefined || value === null
      if (value !== null) {
        dot.style.left = `${x(shown)}%`
        dot.style.top = `${y(value)}%`
      }
    })
    values.replaceChildren(
      place,
      legend(
        series.map(({ name, color, dashed, values }) => {
          const value = values[shown] ?? null
          return { name, color, dashed, value: value === null ? none(view) : format(value) }
        }),
      ),
    )
  }
  const plot = h(
    'div',
    {
      class: 'plot',
      tabindex: '0',
      role: 'img',
      'aria-label': label,
      'data-key': 'chart-' + label,
      on: {
        pointermove: ({ clientX }) => {
          const { left, width } = plot.getBoundingClientRect()
          show(Math.min(last, Math.max(0, Math.round(((clientX - left) / width) * last))))
        },
        pointerleave: () => {
          show()
        },
        blur: () => {
          show()
        },
        keydown: (event) => {
          const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
          if (!move) return
          event.preventDefault()
          show(Math.min(last, Math.max(0, (at ?? last) + move)))
        },
      },
    },
    ticks.map((tick) => h('div', { class: 'rule', style: { top: `${y(tick)}%` } })),
    svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, shapes),
    line,
    dots,
  )
  show()
  // Room for the longest number beside the chart.
  const scale = Math.max(...ticks.map((tick) => format(tick).length))
  const middle = Math.round(last / 2)
  return h(
    'figure',
    { class: 'chart', style: { '--scale': `${scale}ch` } },
    values,
    h(
      'div',
      { class: 'field' },
      h(
        'div',
        { class: 'scale', 'aria-hidden': 'true' },
        ticks.map((tick) => h('span', { style: { top: `${y(tick)}%` } }, format(tick))),
      ),
      plot,
    ),
    h(
      'div',
      { class: 'ends', 'aria-hidden': 'true' },
      [...new Set([0, middle, last])].map((index) => h('span', null, points[index])),
    ),
  )
}

type ColumnOptions = Pick<ChartOptions, 'label' | 'points' | 'format'> & { values: (number | null)[] }
// Amounts per month or day. The last one is named until another is pointed at.
export function columns(view: View, { label, points, values, format }: ColumnOptions) {
  const highest = Math.max(0, ...values.map((value) => value ?? 0))
  const last = points.length - 1
  const readout = h('p', { class: 'sub', role: 'status' })
  const show = (index = last) => {
    const value = values[index] ?? null
    readout.replaceChildren(
      h('span', null, `${points[index] ?? ''} `),
      h('b', null, value === null ? none(view) : format(value)),
    )
  }
  const leave = () => {
    show()
  }
  show()
  return h(
    'figure',
    { class: 'chart' },
    readout,
    h(
      'div',
      { class: 'columns', role: 'img', 'aria-label': label, on: { pointerleave: leave } },
      values.map((value, index) =>
        h(
          'span',
          {
            on: {
              pointerenter: () => {
                show(index)
              },
            },
          },
          h('i', { style: { height: `${highest ? ((value ?? 0) / highest) * 100 : 0}%` } }),
        ),
      ),
    ),
    h(
      'div',
      { class: 'ends flush', 'aria-hidden': 'true' },
      h('span', null, points[0]),
      h('span', null, points[last]),
    ),
  )
}

type Part = { name: string; value: number; color: string }
// How a whole splits up, in one bar with its legend below.
export function stack(label: string, parts: Part[], format: (value: number) => string) {
  const shown = parts.filter(({ value }) => value > 0)
  return h(
    'figure',
    { class: 'chart', 'aria-label': label },
    h(
      'div',
      { class: 'stack', 'aria-hidden': 'true' },
      shown.map(({ value, color }) => h('i', { style: { flex: `${value} 0 3px`, background: color } })),
    ),
    legend(parts.map(({ name, value, color }) => ({ name, color, value: format(value) }))),
  )
}
type Bar = { name: Child; value: number; text: Child; color?: string | undefined; more?: Child }
// Amounts side by side, the longest one fills the width.
export function bars(label: string, list: Bar[], whole = Math.max(...list.map(({ value }) => value))) {
  return h(
    'dl',
    { class: 'bars', 'aria-label': label },
    list.map(({ name, value, text, color, more }) =>
      h(
        'div',
        null,
        h('dt', null, name),
        h(
          'dd',
          null,
          h(
            'span',
            { class: 'track' },
            h('i', {
              style: {
                width: `${whole ? (value / whole) * 100 : 0}%`,
                ...(color && { background: color }),
              },
            }),
          ),
          h('b', null, text),
        ),
        more && h('dd', { class: 'more' }, more),
      ),
    ),
  )
}
// Five steps of one color, for tables that show amounts by their shade.
export const shade = (value: number, highest: number) =>
  value <= 0 || highest <= 0 ? 0 : Math.max(1, Math.ceil((value / highest) * 5))
