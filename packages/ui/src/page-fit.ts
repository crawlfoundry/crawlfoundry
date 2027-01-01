import { useLayoutEffect, useState } from 'react'
import { pageEnd, pageScroller } from './page-scroll.ts'

export { pageEnd, pageScroller }

// Rows of a table card that fill the window: the card ends at the window edge
// with its pager, without a scrollbar inside and without an empty band below.
// The rest of less than a row stays inside the card above the pager. A card
// that starts too far down for its smallest page gets one screen of its own
// below the sticky top bar. Fewer rows than fit simply end the card early.
// `ref` goes on the card, which holds one table body.
// `stretched`: the card may be taller than its content (a grid row or a
// minimum height), so its chrome is measured from its children.
export function usePageFit({ enabled = true, min = 5, max = 100, stretched = false } = {}) {
  const [node, ref] = useState<HTMLElement | null>(null)
  const [rows, setRows] = useState(() =>
    Math.min(max, Math.max(min, Math.floor((globalThis.innerHeight - 380) / 44) || min)),
  )
  useLayoutEffect(() => {
    if (!enabled || !node) return
    let frame = 0
    let wrap: HTMLElement | null = null
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const body = node.querySelector('tbody')
        const shown = body ? [...body.rows].filter((row) => row.offsetHeight > 0).length : 0
        if (wrap) wrap.style.minHeight = ''
        if (!body || !shown) return
        wrap = body.closest('table')?.parentElement ?? null
        if (wrap === node) wrap = null
        if (wrap) wrap.style.minHeight = ''
        const card = node.getBoundingClientRect()
        const inner = body.getBoundingClientRect().height
        const row = inner / shown
        const chrome = (stretched ? natural(node, wrap) : card.height) - inner
        const { scrollTop } = pageScroller()
        const top = card.top + scrollTop
        // Space the page keeps below the card, such as its bottom padding.
        const below = Math.min(48, Math.max(0, pageEnd() - (card.bottom + scrollTop)))
        const bar = document.querySelector<HTMLElement>('.top')?.offsetHeight ?? 0
        const view = window.innerHeight
        const start = top + chrome + min * row + below > view ? bar + below : top
        const room = view - start - below
        const next = Math.min(max, Math.max(min, Math.floor((room - chrome) / row)))
        setRows(next)
        // Rows cut by the window: the card reaches its edge, the pager at the foot.
        const rest = room - card.height
        if (wrap && shown >= next && rest > 0 && rest < row)
          wrap.style.minHeight = wrap.offsetHeight + rest + 'px'
      })
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(document.documentElement)
    // Beside a bar the window keeps its size while the page grows.
    const main = node.closest('main')
    if (main) watch.observe(main)
    watch.observe(node)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(frame)
      watch.disconnect()
      window.removeEventListener('resize', measure)
      if (wrap) wrap.style.minHeight = ''
    }
  }, [node, enabled, min, max, stretched])
  return { ref, rows: enabled ? rows : undefined }
}

// Height of a card's content without the free space of a stretched card, which
// may also sit inside the table's own box below its last row.
function natural(node: HTMLElement, wrap: HTMLElement | null) {
  const style = getComputedStyle(node)
  const frame = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'] as const
  let height = frame.reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0)
  for (const child of node.children) {
    if (!(child instanceof HTMLElement)) continue
    const own = getComputedStyle(child)
    if (own.position === 'absolute' || own.position === 'fixed') continue
    const table = child === wrap ? child.querySelector('table') : null
    height += table ? table.offsetHeight + child.offsetHeight - child.clientHeight : child.offsetHeight
  }
  return height
}
