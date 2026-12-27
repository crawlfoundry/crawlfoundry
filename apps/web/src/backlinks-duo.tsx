import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'

// A list whose rows open beside it: closed the table fills the page, open it is a short list on
// the left. On a phone the opened row takes the place of the list.

// Opening is a step of its own in the history, so "back" closes it. Another row and the cross
// replace that step. Filters, order and page of the list stay in the address all the time.
export function useOpened(blOpen: string | undefined) {
  const { search, go } = usePage()
  const box = useRef<HTMLDivElement>(null)
  // Where the page stood before a row was opened, and where the clicked row stood in the window.
  // Read before the change: the rows of a short list are less high.
  const place = useRef<{ list?: number; row?: number | undefined }>({})
  const rowTop = (id: string | undefined) =>
    [...(box.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
      .find((item) => item.dataset.row === id && item.offsetParent)
      ?.getBoundingClientRect().top
  // The opened row stays under the pointer, the closed list stands where it stood. On a phone
  // the opened row takes the place of the list and starts at its top.
  const shown = useRef(blOpen)
  useLayoutEffect(() => {
    if (shown.current === blOpen) return
    shown.current = blOpen
    const { list, row } = place.current
    const now = rowTop(blOpen)
    if (blOpen === undefined) window.scrollTo(0, list ?? window.scrollY)
    else if (now === undefined) window.scrollTo(0, 0)
    else window.scrollBy(0, now - (row ?? now))
  }, [blOpen])
  const show = (next: string | undefined) => {
    const target: Search = { ...search, blOpen: next }
    const now = window.scrollY
    place.current = { list: blOpen ? (place.current.list ?? now) : now, row: rowTop(next) }
    go('/backlinks', target, !!blOpen || next === undefined)
  }
  return {
    pick: (id: string) => show(id === blOpen ? undefined : id),
    close: () => show(undefined),
    box,
  }
}

export function Duo({
  open,
  long = false,
  box,
  close,
  list,
  side,
}: {
  // Name of the opened row.
  open: string | undefined
  // More rows than the opened one is high.
  long?: boolean
  box: RefObject<HTMLDivElement | null>
  close: () => void
  list: ReactNode
  side: ReactNode
}) {
  const last = useRef<string>(undefined)
  // The closed row has the focus again.
  useLayoutEffect(() => {
    if (open === undefined && last.current !== undefined) {
      const name = last.current
      const row = [...(box.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find(
        (item) => item.dataset.row === name,
      )
      row?.focus({ preventScroll: true })
    }
    last.current = open
  }, [open])
  const shut = useRef(close)
  shut.current = close
  useEffect(() => {
    if (open === undefined) return
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // An open window, menu or a filled search field takes the key first.
      if (document.querySelector('dialog[open], :popover-open')) return
      if (event.target instanceof HTMLInputElement && event.target.value) return
      shut.current()
    }
    document.addEventListener('keydown', press)
    return () => document.removeEventListener('keydown', press)
  }, [open === undefined])
  return (
    <div ref={box} className={'ln-duo' + (open === undefined ? '' : long ? ' open long' : ' open')}>
      <div className="ln-duo-list">{list}</div>
      {side}
    </div>
  )
}

// On a phone the opened row takes the place of the list, so the way back gets the focus.
export function BackToList({ close }: { close: () => void }) {
  const { t } = usePage()
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (box.current?.offsetParent) box.current.querySelector('button')?.focus({ preventScroll: true })
  }, [])
  return (
    <span ref={box} className="ln-back">
      <Button variant="ghost" icon="left" onClick={close}>
        {t('lnBackToList')}
      </Button>
    </span>
  )
}
