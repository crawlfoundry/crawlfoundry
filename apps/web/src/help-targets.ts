import { pageScroller } from '@crawlfoundry/ui'
import { placement } from './help-layout.ts'
import { sharedHints, type Hint } from './help-steps.ts'

export type Target = { element: HTMLElement; topic: Hint[1] }
function visible(element: HTMLElement) {
  if (
    element.closest('[hidden],[aria-hidden=true],dialog') ||
    element.matches(':disabled,[aria-disabled=true]')
  )
    return false
  const rect = element.getBoundingClientRect()
  if (!rect.width || !rect.height) return false
  const style = getComputedStyle(element)
  return style.visibility === 'visible' && style.opacity !== '0'
}
export function targets(hints: Hint[]): Target[] {
  const steps: Target[] = []
  function append([selector, topic]: Hint) {
    const element = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(visible)
    if (element && !steps.some((step) => step.element === element)) steps.push({ element, topic })
  }
  for (const hint of hints) append(hint)
  if (steps.length < 2)
    for (const hint of sharedHints) {
      append(hint)
      if (steps.length === 3) break
    }
  return steps.slice(0, 5)
}

export function sameTargets(before: Target[], after: Target[]) {
  return (
    before.length === after.length &&
    before.every(({ element, topic }, i) => element === after[i]?.element && topic === after[i]?.topic)
  )
}

// The viewport box of an element as one comparable value.
export function box(element: HTMLElement) {
  const rect = element.getBoundingClientRect()
  return [rect.left, rect.top, rect.width, rect.height].join()
}

// Draws the spot and the card around the element and answers the box it used.
export function position(dialog: HTMLDialogElement, element: HTMLElement, reveal: boolean) {
  if (!dialog.open || !element.isConnected) return undefined
  const zoom = dialog.offsetWidth ? dialog.getBoundingClientRect().width / dialog.offsetWidth : 1
  const width =
    Math.min(document.documentElement.clientWidth, document.body.getBoundingClientRect().width) / zoom
  const height = window.innerHeight / zoom
  const bar = document.querySelector('.top')?.getBoundingClientRect()
  const nav = document.querySelector('.bottom')?.getBoundingClientRect()
  const fixed = element.closest('.top,aside')
  const top = fixed ? 4 : (bar?.height ?? 0) / zoom + 5
  const bottom = nav?.height ? nav.top / zoom - 4 : height - 4
  const set = (name: string, value: number) =>
    dialog.style.setProperty('--hp-' + name, Math.round(value) + 'px')
  set('width', width - (width < 768 ? 16 : 32))
  set('height', Math.max(96, Math.min(height * 0.85, height - top - 78)))
  const card = { width: dialog.offsetWidth, height: dialog.offsetHeight }
  if (reveal && !fixed) {
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    const rect = element.getBoundingClientRect()
    const room = width < 768 ? height - card.height - 30 : bottom - 8
    if (rect.top / zoom < top + 8 || rect.bottom / zoom > room)
      pageScroller().scrollBy({ top: rect.top / zoom - top - 12, behavior: 'instant' })
  }
  const rect = element.getBoundingClientRect()
  const spot = placement(
    {
      left: rect.left / zoom,
      right: rect.right / zoom,
      top: rect.top / zoom,
      bottom: rect.bottom / zoom,
    },
    card,
    { width, height },
    top,
    bottom,
  )
  set('x', spot.x)
  set('y', spot.y)
  set('left', spot.left)
  set('top', spot.top)
  set('w', spot.width)
  set('h', spot.height)
  return [rect.left, rect.top, rect.width, rect.height].join()
}
