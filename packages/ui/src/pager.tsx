import { useRef } from 'react'
import { Button, Icon } from './primitives.tsx'

export type PagerText = {
  label: string
  range: (from: number, to: number, total: number) => string
  perPage: string
  previous: string
  next: string
  page: (n: number) => string
  format: (n: number) => string
}

// Page numbers with gaps: first, last and two around the current page.
function numbers(page: number, pages: number) {
  const shown = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages))
  if (page <= 3) shown.add(2).add(3)
  if (page >= pages - 2) shown.add(pages - 1).add(pages - 2)
  const sorted = [...shown].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)
  const list: (number | 'gap')[] = []
  for (const n of sorted) {
    const last = list.at(-1)
    if (typeof last === 'number' && n - last > 1) list.push('gap')
    list.push(n)
  }
  return list
}

// The table or list right before the page numbers.
function listBefore(pager: Element) {
  for (let at: Element | null = pager; at; at = at.previousElementSibling ?? at.parentElement) {
    if (at.contains(pager)) continue
    const list = at.matches('table, ul, ol')
      ? at
      : (at.querySelector('table') ?? at.querySelector('ul, ol'))
    if (list) return list
  }
  return null
}

// The box a list of a fixed height moves in, never one that also holds the page numbers.
function frameOf(list: Element, pager: Element) {
  for (let at = list.parentElement; at && !at.contains(pager); at = at.parentElement)
    if (at.scrollHeight > at.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(at).overflowY))
      return at
  return null
}

// Real pages for every long table: the shown range, page numbers and the page
// size. The caller keeps page and size in the address and loads one page.
export function Pager({
  page,
  pageSize,
  total,
  sizes = [25, 50, 100],
  auto,
  change,
  text,
  compact = false,
}: {
  page: number
  pageSize: number
  total: number
  sizes?: number[]
  // A first size choice for rows that fill the window (usePageFit). `on`: the
  // shown size is that one, `auto` in the change tells it was picked.
  auto?: { label: string; on: boolean } | undefined
  change: (next: { page: number; pageSize: number; auto?: boolean }) => void
  text: PagerText
  // For a list of a fixed height: the number of the page in place of all numbers and sizes.
  compact?: boolean
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const from = total ? (page - 1) * pageSize + 1 : 0
  const to = Math.min(total, page * pageSize)
  const nav = useRef<HTMLElement>(null)
  // Other rows start with their first one. A list whose start is in view stays where it is, and
  // a list in its own frame moves only there: the page around it never does.
  const turn: typeof change = (next) => {
    const list = nav.current && listBefore(nav.current)
    const frame = list && nav.current && frameOf(list, nav.current)
    const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
    if (frame) frame.scrollTop = 0
    else if (list && list.getBoundingClientRect().top < edge) list.scrollIntoView({ block: 'start' })
    change(next)
  }
  const go = (n: number) => turn({ page: Math.min(pages, Math.max(1, n)), pageSize })
  return (
    <nav ref={nav} className="pager" aria-label={text.label}>
      <span className="pager-range">{text.range(from, to, total)}</span>
      <span className="pager-pages">
        <Button
          variant="ghost"
          className="icon-only"
          icon="left"
          aria-label={text.previous}
          disabled={page <= 1}
          onClick={() => go(page - 1)}
        />
        {compact && (
          <span className="pager-at">
            {text.format(page)} / {text.format(pages)}
          </span>
        )}
        {(compact ? [] : numbers(page, pages)).map((n, i) =>
          n === 'gap' ? (
            <span key={'gap' + i} className="pager-gap" aria-hidden="true">
              …
            </span>
          ) : (
            <Button
              key={n}
              variant="ghost"
              active={n === page}
              aria-current={n === page ? 'page' : undefined}
              aria-label={text.page(n)}
              onClick={() => go(n)}
            >
              {text.format(n)}
            </Button>
          ),
        )}
        <Button
          variant="ghost"
          className="icon-only"
          icon="right"
          aria-label={text.next}
          disabled={page >= pages}
          onClick={() => go(page + 1)}
        />
      </span>
      {!compact && sizes.length > 0 && (
        <label className="select pager-size">
          <span className="sr">{text.perPage}</span>
          <select
            value={auto?.on ? 'auto' : pageSize}
            onChange={(e) => {
              const value = e.currentTarget.value
              if (value === 'auto') turn({ page: 1, pageSize, auto: true })
              else turn({ page: 1, pageSize: Number(value) })
            }}
          >
            {auto && (
              <option value="auto">
                {auto.label} · {text.perPage}
              </option>
            )}
            {sizes.map((n) => (
              <option key={n} value={n}>
                {text.format(n)} · {text.perPage}
              </option>
            ))}
          </select>
          <Icon name="expand" />
        </label>
      )}
    </nav>
  )
}
