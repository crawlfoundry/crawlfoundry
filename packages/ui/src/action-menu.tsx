import { useId, type KeyboardEvent } from 'react'
import { Button, type SymbolName } from './primitives.tsx'

export type MenuAction = {
  id: string
  label: string
  icon: SymbolName
  act: () => void
  danger?: boolean
}

// The row and card menu "⋯". It uses the platform popover: light dismiss,
// Escape, focus return and a place above every table and panel edge.
export function ActionMenu({
  label,
  hint,
  items,
}: {
  // Names the row, for example "Actions for Lena Roth".
  label: string
  hint?: string
  items: MenuAction[]
}) {
  const id = useId()
  if (!items.length) return null
  function move(event: KeyboardEvent<HTMLElement>) {
    const entries = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const at = entries.findIndex((entry) => entry === document.activeElement)
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    entries[(next + entries.length) % entries.length]?.focus()
  }
  return (
    <>
      <Button
        variant="ghost"
        icon="more"
        className="ac-more"
        aria-label={label}
        aria-haspopup="menu"
        title={hint}
        popoverTarget={id}
      />
      <div
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="ac-menu"
        onKeyDown={move}
        // The browser may paint once between opening and `toggle`. Until its place is known the menu
        // stays invisible.
        onBeforeToggle={(event) => {
          if (event.newState === 'open') event.currentTarget.style.visibility = 'hidden'
        }}
        onToggle={(event) => {
          const menu = event.currentTarget
          const anchor = menu.previousElementSibling?.getBoundingClientRect()
          if (!anchor || !menu.matches(':popover-open')) return
          const width = menu.offsetWidth
          menu.style.top = Math.min(anchor.bottom + 4, innerHeight - menu.offsetHeight - 8) + 'px'
          menu.style.left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + 'px'
          menu.style.visibility = 'visible'
          menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
        }}
      >
        {items.map((item) => (
          <Button
            key={item.id}
            variant="ghost"
            icon={item.icon}
            role="menuitem"
            className={item.danger ? 'danger' : ''}
            popoverTarget={id}
            popoverTargetAction="hide"
            onClick={item.act}
          >
            {item.label}
          </Button>
        ))}
      </div>
    </>
  )
}
