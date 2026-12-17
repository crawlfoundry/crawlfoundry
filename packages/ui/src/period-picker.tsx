import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Icon } from './index.tsx'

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
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const folded = useRef(0)
  useLayoutEffect(() => {
    const own = ref.current
    const bar = own?.closest<HTMLElement>('.page-bar') ?? own?.parentElement
    if (!own || !bar) return
    // The head decides: it marks itself "wrap" when its row no longer fits.
    const over = () => bar.dataset.fit === 'wrap' || bar.scrollWidth > bar.clientWidth + 1
    // Room left in the row: unfold as soon as the segments fit again.
    const free = () =>
      bar.clientWidth -
      [...bar.children]
        .filter((part) => getComputedStyle(part).position !== 'absolute')
        .reduce((sum, part) => sum + part.getBoundingClientRect().width + 20, 0)
    const check = () => {
      const isNarrow = own.dataset.narrow === 'true'
      if (!isNarrow) {
        folded.current = own.getBoundingClientRect().width
        if (over()) setNarrow(true)
      } else if (
        bar.dataset.fit !== 'wrap' &&
        free() > folded.current - own.getBoundingClientRect().width
      )
        setNarrow(false)
    }
    check()
    const size = new ResizeObserver(check)
    size.observe(bar)
    const fit = new MutationObserver(check)
    fit.observe(bar, { attributes: true, attributeFilter: ['data-fit'] })
    return () => {
      size.disconnect()
      fit.disconnect()
    }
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
              <option key={o.value} value={o.value}>
                {o.title}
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
