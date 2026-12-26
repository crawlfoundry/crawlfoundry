import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Button, Icon } from './primitives.tsx'

export type PeriodOption<T extends string> = { value: T; label: string; title: string }

// The one period choice of a page head: short segments, the comparison with the
// previous period beside them. When the head row runs out of room the segments
// fold into a select, so the head stays one row.
export function PeriodPicker<T extends string>({
  label,
  value,
  options,
  change,
  compare,
  shortFold = false,
}: {
  label: string
  value: T
  options: PeriodOption<T>[]
  change: (value: T) => void
  compare?: {
    label: string
    on: boolean
    disabled?: boolean
    disabledLabel?: string
    change: (on: boolean) => void
  }
  // The folded select names the periods as short as the segments ("12 W").
  shortFold?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  // Widths of both forms: the segments as last shown, the select until measured.
  const folded = useRef(0)
  const select = useRef(100)
  // Width of the head when the segments folded: a wider head tries them again.
  const foldedAt = useRef(Infinity)
  const recheck = useRef<(fold: () => void) => void>(undefined)
  // Set up once: an observer that starts anew while observers report would only be
  // answered in the next frame, which the browser reports as an error.
  useLayoutEffect(() => {
    const own = ref.current
    const bar = own?.closest<HTMLElement>('.page-bar') ?? own?.parentElement
    if (!own || !bar) return
    const width = (part: Element | Range) => part.getBoundingClientRect().width
    const gap = (part: Element) => parseFloat(getComputedStyle(part).columnGap) || 0
    // A small tool of the head keeps close to its neighbors with negative margins.
    const taken = (part: Element) => {
      const { marginLeft, marginRight } = getComputedStyle(part)
      return width(part) + (parseFloat(marginLeft) || 0) + (parseFloat(marginRight) || 0)
    }
    const natural = (part: Element) =>
      [...part.children].reduce((sum, child) => sum + taken(child), 0) +
      gap(part) * Math.max(0, part.children.length - 1)
    // Tabs in their own row leave the first one to title and actions. The segments
    // stay while that row holds them, unless the select would bring the tabs back up.
    const wrapped = () => {
      const actions = own.closest('.page-actions')
      const title = bar.querySelector(':scope > h1')
      const tabs = bar.querySelector(':scope > .tabs')
      if (!actions || !title) return true
      const text = document.createRange()
      text.selectNodeContents(title)
      const lead = bar.querySelector(':scope > .page-lead')
      const start = lead ? width(lead) + gap(bar) : 0
      const rest = natural(actions) - width(own) + gap(bar)
      const one = !!tabs && start + natural(tabs) + rest + select.current <= bar.clientWidth
      return one || start + width(text) + rest + folded.current > bar.clientWidth
    }
    const over = () => (bar.dataset.fit === 'wrap' ? wrapped() : bar.scrollWidth > bar.clientWidth + 1)
    // Room left in the row: unfold as soon as the segments fit again.
    const free = () =>
      bar.clientWidth -
      [...bar.children]
        .filter((part) => getComputedStyle(part).position !== 'absolute')
        .reduce((sum, part) => sum + width(part) + 20, 0)
    const check = (fold: () => void) => {
      const isNarrow = own.dataset.narrow === 'true'
      if (!isNarrow) {
        folded.current = width(own)
        if (over()) {
          foldedAt.current = bar.clientWidth
          fold()
        }
        return
      }
      select.current = width(own)
      if (
        bar.dataset.fit === 'wrap'
          ? !wrapped()
          : // Stretching parts (tabs) hide free room, so growth alone also tries
            // the segments again. They fold back at once when they still do not fit.
            free() > folded.current - width(own) || bar.clientWidth > foldedAt.current + 1
      )
        setNarrow(false)
    }
    recheck.current = check
    // An observer runs outside of React, which would fold in a later task. Until then the
    // row had no room and the head showed its tabs in a second one. Folding at once lets
    // the head fit again before anything is painted. Unfolding may wait.
    const observed = () => check(() => flushSync(() => setNarrow(true)))
    const size = new ResizeObserver(observed)
    // Only the width of the head row: its height changes with every fit.
    size.observe(bar.querySelector(':scope > .page-measure') ?? bar)
    const fit = new MutationObserver(observed)
    fit.observe(bar, { attributes: true, attributeFilter: ['data-fit'] })
    return () => {
      size.disconnect()
      fit.disconnect()
    }
  }, [])
  useLayoutEffect(() => recheck.current?.(() => setNarrow(true)), [narrow])
  const current = options.find((o) => o.value === value)
  return (
    <div className="period-picker" role="group" aria-label={label} ref={ref} data-narrow={narrow}>
      {narrow ? (
        <label className="select">
          <span className="sr">{label}</span>
          <select
            value={value}
            title={current?.title}
            onChange={(e) => {
              const next = options.find((o) => o.value === e.currentTarget.value)
              if (next) change(next.value)
            }}
          >
            {options.map((o) => (
              <option key={o.value} value={o.value} title={o.title}>
                {shortFold ? o.label : o.title}
              </option>
            ))}
          </select>
          <Icon name="expand" />
        </label>
      ) : (
        <span className="segment">
          {options.map((o) => (
            <Button
              key={o.value}
              variant="ghost"
              active={o.value === value}
              aria-pressed={o.value === value}
              title={o.title}
              onClick={() => change(o.value)}
            >
              <span aria-hidden="true">{o.label}</span>
              <span className="sr">{o.title}</span>
            </Button>
          ))}
        </span>
      )}
      {compare && (
        <Button
          className="icon-only period-compare"
          icon="compare"
          aria-pressed={compare.on && !compare.disabled}
          disabled={compare.disabled}
          aria-label={compare.label}
          title={compare.disabled ? (compare.disabledLabel ?? compare.label) : compare.label}
          onClick={() => compare.change(!compare.on)}
        />
      )}
    </div>
  )
}
