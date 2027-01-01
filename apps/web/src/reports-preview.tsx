import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

export function Turn({ page, pages, go }: { page: number; pages: number; go: (page: number) => void }) {
  const { t } = usePage()
  if (pages < 2) return null
  return (
    <span className="rs-turn">
      <Button
        variant="ghost"
        className="icon-only"
        icon="left"
        aria-label={t('pagerPrevious')}
        disabled={page === 1}
        onClick={() => go(page - 1)}
      />
      <span aria-live="polite">{t('rsPageOf', { page, pages })}</span>
      <Button
        variant="ghost"
        className="icon-only"
        icon="right"
        aria-label={t('pagerNext')}
        disabled={page === pages}
        onClick={() => go(page + 1)}
      />
    </span>
  )
}

// A long draft inside a window that never scrolls: it turns page by page at the height the
// window leaves for it.
export function PreviewPages({ children }: { children: ReactNode }) {
  const { t } = usePage()
  const frame = useRef<HTMLDivElement>(null)
  const [{ page, pages }, show] = useState({ page: 1, pages: 1 })
  const read = () => {
    const own = frame.current
    if (!own?.clientHeight) return
    const pages = Math.max(1, Math.ceil((own.scrollHeight - 4) / own.clientHeight))
    // The last page ends with the draft, so it may begin a little earlier.
    const ended = own.scrollTop + own.clientHeight >= own.scrollHeight - 4
    const near = Math.round(own.scrollTop / own.clientHeight) + 1
    show({ pages, page: ended ? pages : Math.min(near, pages - 1) })
  }
  useEffect(() => {
    const own = frame.current
    if (!own) return
    const size = new ResizeObserver(read)
    for (const part of [own, ...own.children]) size.observe(part)
    return () => size.disconnect()
  }, [])
  const turn = (to: number) => {
    const own = frame.current
    if (own) own.scrollTop = (to - 1) * own.clientHeight
  }
  return (
    <div className="rs-preview">
      <div className="rs-preview-bar">
        <span>{t('rpPreview')}</span>
        <Turn page={page} pages={pages} go={turn} />
      </div>
      <div className="rs-preview-page" ref={frame} onScroll={read}>
        <div className="rs-sheet">{children}</div>
      </div>
    </div>
  )
}

// Rows in a window that never scrolls: a few at a time, with arrows once there are more.
export function RowPages<T>({
  label,
  items,
  size,
  children,
}: {
  label: string
  items: readonly T[]
  size: number
  children: (item: T) => ReactNode
}) {
  const [chosen, turn] = useState(1)
  const pages = Math.max(1, Math.ceil(items.length / size))
  // Rows may leave while the last page is open.
  const page = Math.min(chosen, pages)
  return (
    <div className="stack compact">
      <ul className="rs-rows" aria-label={label}>
        {items.slice((page - 1) * size, page * size).map(children)}
      </ul>
      <Turn page={page} pages={pages} go={turn} />
    </div>
  )
}
