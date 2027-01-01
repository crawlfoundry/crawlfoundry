import './side-dock.css'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import { z } from 'zod'
import { Button, pageScroller } from '@crawlfoundry/ui'
import { usePage, type Route, type Search } from './context.ts'

// The bar at the right edge of the window. Closed it leaves every page as it is. Open it stands
// beside a page that then scrolls in itself, or covers the page where there is no room for both.

const least = 340
const usual = 384
const most = 720
const step = 16
// The navigation, whole and folded, and a page with its scrollbar: as narrow as it is beside the
// navigation in the smallest window that shows both, and as wide as it ever gets.
const rail = { whole: 246, folded: 60 }
const page = { least: 793, most: 1527 }

const DockView = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('hits'), text: z.string().min(2).max(100) }),
  z.strictObject({ kind: z.literal('chat') }),
])
// A question comes along once and is not kept. offered: somebody asked for the chat where it is
// off, so the bar shows how to allow it. write: the keyboard goes on to the field of the question.
export type DockView = z.infer<typeof DockView> & { question?: string; offered?: true; write?: true }
type Place = 'beside' | 'over' | 'full'

const windowNow = () => ({
  width: window.innerWidth,
  phone: document.documentElement.clientWidth <= 1008,
})
const between = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value))

function stored<T>(storage: Storage, key: string, schema: z.ZodType<T>) {
  try {
    return schema.safeParse(JSON.parse(storage.getItem(key) ?? 'null')).data
  } catch {
    return undefined
  }
}
function store(storage: Storage, key: string, value: unknown) {
  try {
    if (value === undefined) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(value))
  } catch {
    // Without storage the bar only forgets its state with the next load.
  }
}

// What stands at the top of the page. It stays there when the page changes its width.
type Anchor = { top: number; node?: Element; at?: number }
function anchorNow(): Anchor {
  const top = pageScroller().scrollTop
  const main = document.getElementById('main')
  const bar = document.querySelector('.top')
  if (!top || !main || !bar) return { top }
  const { left, width } = main.getBoundingClientRect()
  const start = bar.getBoundingClientRect().bottom
  // Something small near the start of the lines, not the frame around half of the page.
  for (const below of [8, 40, 80, 120]) {
    const node = document.elementFromPoint(left + width / 5, start + below)
    const box = node?.getBoundingClientRect()
    if (node && box && node !== main && main.contains(node) && box.height < window.innerHeight / 3)
      return { top, node, at: box.top }
  }
  return { top }
}
function hold({ top, node, at }: Anchor) {
  const scroller = pageScroller()
  scroller.scrollTop = top
  if (node?.isConnected && at !== undefined) scroller.scrollTop += node.getBoundingClientRect().top - at
}

// Back to where the bar was opened, without the list that opens with the field.
function returnToSearch() {
  const field = document.querySelector<HTMLInputElement>('.top-search input')
  if (!field) return
  if (!field.checkVisibility()) {
    document.querySelector<HTMLElement>('.top-search > .btn')?.focus()
    return
  }
  field.dataset.still = ''
  field.focus({ preventScroll: true })
  delete field.dataset.still
}

// The state of the bar and of the navigation, which folds itself while the page needs its room.
export function useDock(person: string, chat: boolean | undefined, off = false) {
  const { site } = usePage()
  const key = 'cf.dock.' + person
  const [beforePage, remember] = useState<{ site: string; path: Route; search: Search }>()
  const [wanted, want] = useState<DockView | undefined>(() => stored(sessionStorage, key, DockView))
  const [askedAt, rememberSite] = useState<string>()
  const here = site.workspaceId + site.accessRevision
  const question = wanted?.kind === 'chat' && askedAt === here ? wanted.question : undefined
  useLayoutEffect(() => {
    if (wanted?.question && !question) want({ kind: 'chat' })
  }, [question, wanted])
  // Where the chat is off nothing of it opens by itself, not even what this tab had open. Beside
  // the page of the conversations it waits as well.
  const offered = wanted?.kind === 'chat' && wanted.offered && askedAt === here
  const view = wanted?.kind === 'chat' && chat === false && !(offered && off) ? undefined : wanted
  // Allowed from the bar itself, it is the usual one and stays with the tab.
  useEffect(() => {
    if (offered && chat) store(sessionStorage, key, { kind: 'chat' })
  }, [offered, chat, key])
  // How often somebody opened something in it since the page was loaded, and whether it was closed.
  const [opened, count] = useState(0)
  const [arriving, arrive] = useState(false)
  const [size, setSize] = useState(() => stored(localStorage, key, z.number()) ?? usual)
  const [room, setRoom] = useState(windowNow)
  const [collapsed, collapse] = useState(false)
  // How the person wants the navigation while the bar is open.
  const [chosen, choose] = useState<boolean>()
  const anchor = useRef<Anchor>(undefined)
  const { width, phone } = room

  const tight =
    !!view &&
    !phone &&
    width - rail.folded - page.least >= least &&
    width < rail.whole + page.most + size
  const folded = tight ? (chosen ?? true) : collapsed
  const free = width - (folded ? rail.folded : rail.whole) - page.least
  const place: Place | undefined = !view ? undefined : phone ? 'full' : free >= least ? 'beside' : 'over'
  const limit = between(least, place === 'beside' ? free : Math.round(width / 2), most)
  const shown = between(least, size, limit)

  const keep = () => {
    anchor.current = anchorNow()
  }
  useLayoutEffect(() => {
    const root = document.documentElement
    if (!place && !root.dataset.dock) return
    if (place) root.dataset.dock = place
    else delete root.dataset.dock
    root.style.setProperty('--dock', String(place && place !== 'full' ? shown : 0) + 'px')
    if (anchor.current) hold(anchor.current)
    // Whatever measures the window has another width for its page now.
    window.dispatchEvent(new Event('resize'))
  }, [place, shown, folded])
  useLayoutEffect(() => {
    anchor.current = undefined
  })
  useEffect(() => {
    const measure = () => {
      const next = windowNow()
      setRoom((last) => {
        if (last.width === next.width && last.phone === next.phone) return last
        return next
      })
    }
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
      delete document.documentElement.dataset.dock
      document.documentElement.style.removeProperty('--dock')
    }
  }, [])

  const set = (next: DockView | undefined) => {
    keep()
    rememberSite(here)
    want(next)
    store(
      sessionStorage,
      key,
      next?.kind !== 'chat' ? next : next.offered ? undefined : { kind: 'chat' },
    )
  }
  const close = () => {
    set(undefined)
    choose(undefined)
  }
  return {
    // What the search field asked while a page showed the conversation instead of the bar.
    question,
    ...{ view, place, folded, opened, arriving, width: shown, limit, close, beforePage, remember },
    // A folded navigation keeps its symbols in their places when the bar folded it.
    fold: folded ? (collapsed ? 'collapsed' : 'tucked') : '',
    open: (next: DockView) => {
      count(opened + 1)
      if (!view) arrive(true)
      set(next)
    },
    leave: () => {
      flushSync(close)
      returnToSearch()
    },
    // The question was taken over and must not be asked again.
    asked: () => want({ kind: 'chat' }),
    write: wanted?.kind === 'chat' && !!wanted.write && askedAt === here,
    resize: (next: number) => {
      const width = between(least, Math.round(next), limit)
      keep()
      setSize(width)
      store(localStorage, key, width)
    },
    toggleNavigation: () => {
      if (place) keep()
      if (tight) choose(!folded)
      else collapse(!collapsed)
    },
  }
}
export type Dock = ReturnType<typeof useDock>

// For a page that takes the bar over, such as the page of the conversations.
export const DockContext = createContext<Dock | undefined>(undefined)
export const useOpenDock = () => useContext(DockContext)

function Handle({ dock, controls }: { dock: Dock; controls: string }) {
  const { t } = usePage()
  const { width, limit, resize } = dock
  // Where the pointer took the edge, so the edge does not jump under it.
  const grip = useRef<number>(undefined)
  const drop = () => (grip.current = undefined)
  const keys: Record<string, number> = {
    ...{ ArrowLeft: width + step, ArrowRight: width - step, Home: least, End: limit },
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      className="dock-handle"
      aria-orientation="vertical"
      aria-label={t('dockWidth')}
      aria-controls={controls}
      aria-valuemin={least}
      aria-valuemax={limit}
      aria-valuenow={width}
      onDoubleClick={() => resize(usual)}
      onKeyDown={(event: KeyboardEvent) => {
        const next = keys[event.key]
        if (next === undefined) return
        event.preventDefault()
        resize(next)
      }}
      onPointerDown={(event: PointerEvent) => {
        if (event.button) return
        event.currentTarget.setPointerCapture(event.pointerId)
        grip.current = event.clientX + width
      }}
      onPointerMove={(event: PointerEvent) => {
        if (grip.current !== undefined) resize(grip.current - event.clientX)
      }}
      onPointerUp={drop}
      onPointerCancel={drop}
    />
  )
}

export function SideDock({
  dock,
  title,
  note,
  tools,
  children,
}: {
  dock: Dock
  title: string
  note: string
  tools?: ReactNode
  children?: ReactNode
}) {
  const { t, path, search } = usePage()
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const { opened, arriving, place, close, leave } = dock
  // Over the whole screen it would hide the page that opens below it, such as with Back.
  const address = path + JSON.stringify(search)
  const last = useRef(address)
  useEffect(() => {
    if (last.current === address) return
    last.current = address
    if (place === 'full') close()
  })
  // Opened by a person, the bar takes the keyboard along. Loaded with the page it does not.
  useEffect(() => {
    if (opened) heading.current?.focus({ preventScroll: true })
  }, [opened])
  return (
    <section
      id={id}
      className="dock"
      data-arriving={arriving || undefined}
      aria-labelledby={id + 'title'}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        leave()
      }}
    >
      {place !== 'full' && <Handle dock={dock} controls={id} />}
      <header>
        <div>
          <h2 id={id + 'title'} ref={heading} tabIndex={-1} className="truncate">
            {title}
          </h2>
          <span className="truncate sub">{note}</span>
        </div>
        {tools}
        <Button
          variant="ghost"
          className="icon-only"
          icon="close"
          aria-label={t('dockClose')}
          title={t('dockClose')}
          onClick={leave}
        />
      </header>
      {children}
    </section>
  )
}
