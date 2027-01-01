import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, type SymbolName } from './primitives.tsx'

export type SelectionAction = {
  id: string
  // Full name for the menu, the title and screen readers, e.g. "In Rankings beobachten".
  label: string
  // Short text on the bar, e.g. "Tracken". Unused when the action is an icon.
  short: string
  icon: SymbolName
  // A calm addition inside the button, e.g. "0,90 €".
  price?: string | undefined
  // Lower stays visible longer. Actions that do not fit move to "more" by priority.
  priority: number
  iconOnly?: boolean
  busy?: boolean
  disabled?: boolean
  run: () => void
}

// Below this window width every action is an icon and at most two stay on the bar.
const narrow = 640
const gap = 6
// Close and "more" are square icon buttons.
const square = 34

// Floating actions for selected table rows: one row, as wide as its content,
// fixed at the bottom centre. Left the count, then the actions, then "more"
// for what does not fit, right closing. Further actions never add a second row.
export function SelectionBar({
  label,
  count,
  extra,
  measureExtra,
  actions,
  close,
  closeLabel,
  moreLabel,
}: {
  // Accessible name of the bar, e.g. "Auswahl".
  label: string
  // Short count text, e.g. "2 ausgewählt".
  count: string
  // One short link next to the count, such as "Alle 1.000".
  extra?: ReactNode
  // A stateless copy of `extra` for the width measurement, needed when
  // `extra` holds stateful controls that must exist only once.
  measureExtra?: ReactNode
  actions: SelectionAction[]
  close: () => void
  closeLabel: string
  moreLabel: string
}) {
  const bar = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<{ compact: boolean; shown: string[] }>({
    compact: false,
    shown: actions.map((a) => a.id),
  })
  const [open, setOpen] = useState(false)
  const signature = actions.map((a) => [a.id, a.short, a.price, a.iconOnly].join(':')).join('|')

  useLayoutEffect(() => {
    function layout() {
      const own = bar.current
      const sizes = measure.current
      if (!own || !sizes) return
      const wide = window.innerWidth > 1030
      const compact = window.innerWidth < narrow
      const rail = wide ? parseFloat(getComputedStyle(own).getPropertyValue('--rail')) || 0 : 0
      const dock = parseFloat(getComputedStyle(own).getPropertyValue('--dock')) || 0
      const room = window.innerWidth - rail - dock - (wide ? 48 : 20)
      const size = (selector: string) => sizes.querySelector<HTMLElement>(selector)?.offsetWidth ?? 0
      const width = (id: string) => size(`[data-size="${compact ? 'icon' : 'full'}"][data-id="${id}"]`)
      const base = 26 + size('[data-size="count"]') + gap * 2 + square
      const ordered = [...actions].sort((a, b) => a.priority - b.priority)
      const all = ordered.reduce((sum, a) => sum + width(a.id) + gap, base)
      let shown: string[] = []
      if (!compact && all <= room) shown = ordered.map((a) => a.id)
      else {
        let used = base + square + gap
        for (const action of ordered) {
          if (compact && shown.length === 2) break
          used += width(action.id) + gap
          if (used > room) break
          shown.push(action.id)
        }
      }
      setFit((last) =>
        last.compact === compact && last.shown.join() === shown.join() ? last : { compact, shown },
      )
    }
    layout()
    window.addEventListener('resize', layout)
    return () => window.removeEventListener('resize', layout)
    // The signature covers every input that changes a width.
  }, [signature, count])

  useEffect(() => {
    if (!open) return
    function away(event: PointerEvent) {
      const menu = bar.current?.querySelector('.floating-selection-more')
      if (!menu?.contains(event.target as Node)) setOpen(false)
    }
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])

  const visible = actions.filter((a) => fit.shown.includes(a.id))
  const hidden = actions.filter((a) => !fit.shown.includes(a.id))
  const button = (action: SelectionAction, icon: boolean, size?: 'full' | 'icon') => (
    <Button
      key={action.id}
      icon={action.busy ? 'loading' : action.icon}
      className={icon && !action.price ? 'icon-only' : ''}
      disabled={action.disabled || action.busy}
      aria-label={icon ? [action.label, action.price].filter(Boolean).join(', ') : undefined}
      title={action.label}
      data-size={size}
      data-id={size ? action.id : undefined}
      review={size ? undefined : action.price}
      onClick={size ? undefined : action.run}
    >
      {!icon && action.short}
      {action.price && <b>{action.price}</b>}
    </Button>
  )
  return (
    <div className="floating-selection" role="region" aria-label={label} ref={bar}>
      <div className="floating-selection-count">
        <strong aria-live="polite">{count}</strong>
        {extra}
      </div>
      <div className="floating-selection-actions">
        {visible.map((a) => button(a, fit.compact || !!a.iconOnly))}
        {hidden.length > 0 && (
          <div className="floating-selection-more">
            <Button
              icon="more"
              className="icon-only"
              aria-label={moreLabel}
              title={moreLabel}
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            />
            {open && (
              <div className="floating-selection-menu" role="menu" aria-label={moreLabel}>
                {hidden.map((a) => (
                  <Button
                    key={a.id}
                    role="menuitem"
                    review={a.price}
                    variant="ghost"
                    icon={a.busy ? 'loading' : a.icon}
                    disabled={a.disabled || a.busy}
                    onClick={() => {
                      setOpen(false)
                      a.run()
                    }}
                  >
                    {a.label}
                    {a.price && <b>{a.price}</b>}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <Button
        variant="ghost"
        icon="close"
        className="icon-only floating-selection-close"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={close}
      />
      {/* Natural widths of every action, for the overflow decision. */}
      <div className="floating-selection-measure" aria-hidden="true" inert ref={measure}>
        <div className="floating-selection-count" data-size="count">
          <strong>{count}</strong>
          {measureExtra ?? extra}
        </div>
        {actions.map((a) => button(a, !!a.iconOnly, 'full'))}
        {actions.map((a) => button(a, true, 'icon'))}
      </div>
    </div>
  )
}
