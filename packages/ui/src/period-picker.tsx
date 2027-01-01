import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { gapOf, rowWidth, stacked, tabsWidth, takenBy, widthOf } from './head-fit.ts'
import { CompareMenu, type Compare } from './compare-menu.tsx'
import { Button, Icon } from './primitives.tsx'

export type PeriodOption<T extends string> = { value: T; label: string; title: string }

// The one period choice of a page head: short segments, beside them what the figures
// compare with. When the head row runs out of room the segments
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
  compare?: Compare | undefined
  // The folded select names the periods as short as the segments ("12 W").
  shortFold?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  // Width of the segments as last shown.
  const wide = useRef(0)
  const recheck = useRef<(apply: (narrow: boolean) => void) => void>(undefined)
  // Set up once: an observer that starts anew while observers report would only be
  // answered in the next frame, which the browser reports as an error.
  useLayoutEffect(() => {
    const own = ref.current
    const bar = own?.closest<HTMLElement>('.page-bar') ?? own?.parentElement
    if (!own || !bar) return
    // Everything beside this choice in the row, without the tabs of a head.
    const others = () => {
      if (bar.matches('.page-bar')) return rowWidth(bar, own)
      const parts = [...bar.children].filter((part) => part !== own)
      return parts.reduce((sum, part) => sum + takenBy(part), gapOf(bar) * parts.length)
    }
    const isCrowded = () => {
      const tabs = bar.querySelector(':scope > .tabs')
      const rest = others()
      const fits = (more: number) => rest + more <= bar.clientWidth + 1
      // Tabs in a row of their own leave this one to the tools.
      if (!tabs || stacked()) return !fits(wide.current)
      const gap = gapOf(bar)
      // The segments give way before a tab folds.
      return !fits(tabsWidth(tabs) + gap + wide.current)
    }
    const check = (apply: (narrow: boolean) => void) => {
      const isNarrow = own.dataset.narrow === 'true'
      if (!isNarrow) wide.current = widthOf(own)
      const next = isCrowded()
      if (next !== isNarrow) apply(next)
    }
    recheck.current = check
    // An observer runs outside of React, which would fold in a later task. Until then the
    // row had no room. Folding at once lets the head fit again before anything is painted.
    // Unfolding may wait.
    const observed = () => check((next) => (next ? flushSync(() => setNarrow(true)) : setNarrow(false)))
    const size = new ResizeObserver(observed)
    // Only the width of the head row: its height changes with every fit.
    size.observe(bar.querySelector(':scope > .page-measure') ?? bar)
    // A button that grows, as while a measurement runs, takes its room from this row.
    const content = new MutationObserver(observed)
    content.observe(bar, { childList: true, subtree: true, characterData: true })
    return () => {
      size.disconnect()
      content.disconnect()
    }
  }, [])
  // Unfolded it has to find its room again. Folded it always has.
  useLayoutEffect(() => {
    if (!narrow) recheck.current?.(setNarrow)
  }, [narrow])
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
      {compare && <CompareMenu compare={compare} />}
    </div>
  )
}
