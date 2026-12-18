import { useLayoutEffect, useState } from 'react'

// Rows of a table card that fill the window: the card ends at the window edge
// with its pager, without a scrollbar inside and without an empty band below.
// The rest of less than a row stays inside the card above the pager. A card
// that starts too far down for its smallest page gets one screen of its own
// below the sticky top bar. Fewer rows than fit simply end the card early.
// `ref` goes on the card, which holds one table body.
export function usePageFit({ enabled = true, min = 5, max = 100 } = {}) {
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
        const chrome = card.height - inner
        const top = card.top + window.scrollY
        const page = document.documentElement
        // Space the page keeps below the card, such as its bottom padding.
        const below = Math.min(48, Math.max(0, page.scrollHeight - (card.bottom + window.scrollY)))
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
    watch.observe(node)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(frame)
      watch.disconnect()
      window.removeEventListener('resize', measure)
      if (wrap) wrap.style.minHeight = ''
    }
  }, [node, enabled, min, max])
  return { ref, rows: enabled ? rows : undefined }
}
