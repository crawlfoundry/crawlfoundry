import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { HeaderTabs } from './index.tsx'
import { Button } from './primitives.tsx'

// Tabs of a head whose title and actions never move: the tabs that fit stay in
// their order, the rest opens behind one button at the end that reads "More" or
// the open tab it holds. Which tabs fold depends on the room alone, never on the
// selected tab.
export function MoreTabs<T extends string>({
  label,
  items,
  selected,
  change,
  href,
  more,
}: HeaderTabs<T> & { more: string }) {
  const nav = useRef<HTMLElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(items.length)
  const [open, setOpen] = useState<{ top: number; right: number }>()
  const names = items.map((row) => row.label + (row.count ?? '')).join('|')
  useLayoutEffect(() => {
    const own = nav.current
    if (!own) return
    const fit = () => {
      const button = own.querySelector(':scope > .tabs-more')
      const parts = [...own.children].filter((part) => !part.matches('.tabs-more, .tabs-menu'))
      const gap = parseFloat(getComputedStyle(own).columnGap) || 0
      const widths = parts.map((part) => part.getBoundingClientRect().width)
      const total = widths.reduce((sum, width) => sum + width + gap, -gap)
      let count = widths.length
      if (total > own.clientWidth + 1) {
        // The fold button names the open tab it holds. Room for the longest name
        // keeps the same tabs in the row whichever one is open.
        let used = Math.max(button?.getBoundingClientRect().width ?? 0, Math.max(...widths) + 24)
        count = 0
        for (const width of widths) {
          if (used + width + gap > own.clientWidth) break
          used += width + gap
          count++
        }
      }
      setShown(count)
    }
    fit()
    const size = new ResizeObserver(fit)
    size.observe(own)
    return () => size.disconnect()
  }, [names])
  useEffect(() => {
    if (!open) return
    menu.current?.querySelector<HTMLElement>('a, button')?.focus()
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) setOpen(undefined)
    }
    const close = () => setOpen(undefined)
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', close)
    }
  }, [open])
  const folded = items.slice(shown)
  const held = folded.find((row) => row.id === selected)
  const tab = (row: (typeof items)[number], inMenu: boolean) => (
    <Button
      variant="ghost"
      key={row.id}
      active={row.id === selected}
      icon={row.icon}
      aria-current={row.id === selected ? 'page' : undefined}
      role={inMenu ? 'menuitem' : undefined}
      href={href?.(row.id)}
      onClick={() => {
        setOpen(undefined)
        change(row.id)
      }}
    >
      {row.label}
      {row.count !== undefined && <small aria-hidden="true">{row.count}</small>}
    </Button>
  )
  return (
    <nav
      className="tabs"
      aria-label={label}
      ref={nav}
      data-more={folded.length > 0}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        setOpen(undefined)
        nav.current?.querySelector<HTMLElement>('.tabs-more')?.focus()
      }}
    >
      {items.map((row, index) =>
        index < shown ? (
          tab(row, false)
        ) : (
          // Kept for its width, so the next fit needs no second pass.
          <span key={row.id} className="tabs-over" aria-hidden="true">
            <Button variant="ghost" icon={row.icon} tabIndex={-1} disabled>
              {row.label}
              {row.count !== undefined && <small>{row.count}</small>}
            </Button>
          </span>
        ),
      )}
      <Button
        variant="ghost"
        className={folded.length ? 'tabs-more' : 'tabs-more tabs-over'}
        icon="more"
        active={!!held}
        title={more}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-hidden={!folded.length}
        tabIndex={folded.length ? undefined : -1}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          setOpen(open ? undefined : { top: box.bottom + 4, right: innerWidth - box.right })
        }}
      >
        {held?.label ?? more}
      </Button>
      {open && folded.length > 0 && (
        <div className="tabs-menu" role="menu" aria-label={more} ref={menu} style={open}>
          {folded.map((row) => tab(row, true))}
        </div>
      )}
    </nav>
  )
}
