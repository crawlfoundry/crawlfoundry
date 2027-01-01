import type { HTMLAttributes, KeyboardEvent } from 'react'

const entries = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'),
]

function move(event: KeyboardEvent<HTMLElement>) {
  const items = entries(event.currentTarget)
  const at = items.findIndex((item) => item === document.activeElement)
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  items[(next + items.length) % items.length]?.focus()
}

// A menu below the button in front of it. The platform popover brings light dismiss, Escape, focus
// return and a place above every table and panel edge.
export const menuPopover = {
  popover: 'auto',
  role: 'menu',
  onKeyDown: move,
  // The browser may paint once between opening and `toggle`. Until its place is known the menu
  // stays invisible.
  onBeforeToggle(event) {
    if (event.newState === 'open') event.currentTarget.style.visibility = 'hidden'
  },
  onToggle(event) {
    const menu = event.currentTarget
    const anchor = menu.previousElementSibling?.getBoundingClientRect()
    if (!anchor || !menu.matches(':popover-open')) return
    const width = menu.offsetWidth
    menu.style.top = Math.min(anchor.bottom + 4, innerHeight - menu.offsetHeight - 8) + 'px'
    menu.style.left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + 'px'
    menu.style.visibility = 'visible'
    const items = entries(menu)
    ;(items.find((item) => item.ariaChecked === 'true') ?? items[0])?.focus()
  },
} as const satisfies HTMLAttributes<HTMLElement>
