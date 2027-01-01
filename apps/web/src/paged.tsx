import './paged.css'
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react'
import { Pager, type TableFilters } from '@crawlfoundry/ui'
import { useWords } from './context.ts'
import { pagerText } from './overview-pager.ts'

// How a list gives way until its window fits: fewer entries first, then shorter texts.
const cuts = [undefined, 14, 10, 8, 6, 4, 3, 2, 1]
export const overflows = (node: Element | null | undefined) =>
  !!node && node.scrollHeight > node.clientHeight + 1
// Everything that gives way. A smaller list may leave another one as the tallest, so all of
// them look again after each change. A step counts from what is on screen, so looking twice
// is not giving way twice.
const fits = new Set<RefObject<{ fit: () => void }>>()
// Looks again whenever the window opens, its content grows or its size changes.
export function useFit(ref: RefObject<HTMLElement | null>, fit: () => void, again: () => void) {
  const now = useRef({ fit, again })
  useLayoutEffect(() => {
    fits.add(now)
    return () => void fits.delete(now)
  }, [])
  useLayoutEffect(() => {
    now.current = { fit, again }
    for (const { current } of fits) current.fit()
  })
  useLayoutEffect(() => {
    const body = ref.current?.closest('.dialog-content')
    const watch = new ResizeObserver(() => now.current.fit())
    if (body) watch.observe(body)
    const restart = () => now.current.again()
    window.addEventListener('resize', restart)
    return () => {
      watch.disconnect()
      window.removeEventListener('resize', restart)
    }
  }, [ref])
}
// The lists of a result that stands below its conflicts share one step (Reviewed): 0 shows
// every entry, then 6 down to 1. After that the window leaves out what the page behind it
// tells as well (tight) and cuts long texts, but never below three lines. Without a shared
// step a list looks after itself.
export const Shared = createContext<number | undefined>(undefined)
export const tight = 7
export const steps = (lines: (typeof cuts)[number]) => tight + cuts.indexOf(lines) + 1
// How much taller than the others a view may be, about half an entry.
const spare = 56
// What the views of a window that share one place aim at. Conflicts keep their height and the
// others follow them. Without conflicts result and notes meet, so the window gets lower.
function goal(view: HTMLElement | null | undefined) {
  const views = [...(view?.parentElement?.children ?? [])].filter(
    (node): node is HTMLElement => node instanceof HTMLElement,
  )
  const lead = views.find((node) => 'lead' in node.dataset)
  const others = lead ? (lead === view ? [] : [lead]) : views.filter((node) => node !== view)
  return others.length ? Math.max(...others.map((node) => node.offsetHeight)) : Infinity
}

// Steps (StepForm) and layers (Layers) share one place as well. Only the tallest one gives way.
function fills(list: Element) {
  for (let at: Element | null = list; at; at = at.parentElement) {
    const place = at.matches('.step-stage > section, .layers > div') ? at : undefined
    if (!place) continue
    const ends = [...place.children].map((node) => node.getBoundingClientRect().bottom)
    if (Math.max(...ends) < place.getBoundingClientRect().bottom - 1) return false
  }
  return true
}

// Entries of a window that never scrolls: a few at once, the rest by turning pages.
export function Paged<T>({
  items,
  most = 3,
  of,
  at: wanted,
  start: opened = 0,
  turned: tell,
  steady = false,
  children,
}: {
  items: readonly T[]
  most?: number
  // What the list is searched or filtered by. Another value starts with the first entry, and
  // the list keeps the height it had with more of them.
  of?: string | undefined
  // The entry to look at, such as the one just added. Another one turns to its page.
  at?: number | undefined
  // Where the list opens, for a caller that keeps the place while the window shows something else.
  start?: number
  turned?: (first: number) => void
  // Never fewer entries: the list around this one gives way.
  steady?: boolean
  children: (shown: readonly T[], first: number, page: { number: number; size: number }) => ReactNode
}) {
  const { t, locale } = useWords()
  const ref = useRef<HTMLDivElement>(null)
  const shared = useContext(Shared)
  const box = useRef<HTMLDivElement>(null)
  const [{ from: start, step, turned }, set] = useState({ from: opened, step: 0, turned: false })
  const [sought, seek] = useState(of)
  if (sought !== of) {
    seek(of)
    set({ from: 0, step, turned })
  }
  const [seen, see] = useState(wanted)
  if (seen !== wanted) {
    see(wanted)
    if (wanted !== undefined) set({ from: wanted, step, turned })
  }
  // The height of the list before the page that was just turned to. 0 once that one is measured.
  const held = useRef(0)
  const at = (shared ?? 0) + step
  const own = shared === undefined
  const size = own || at ? Math.max(1, (own ? most : tight) - at) : Math.max(1, items.length)
  // The last step before texts get shorter.
  const whole = own ? most - 1 : tight
  const lines = cuts[Math.max(0, at - whole)]
  function fit() {
    const list = ref.current
    const frame = box.current
    if (!list || !frame) return
    // Where a text ends early, the window offers to read on (ReadOn).
    list.toggleAttribute('data-cut', [...list.querySelectorAll('.gh-text')].some(overflows))
    // Only the tallest view decides about the window. The others keep their entries. Below its
    // conflicts a list gives way by itself once somebody turned a page: the order stays.
    const view = list.closest<HTMLElement>('.gh-stage > section')
    const height = view?.offsetHeight ?? 0
    const mine = own ? height >= (view?.parentElement?.offsetHeight ?? 0) - 1 && fills(list) : turned
    // Views that share one place are about equally high, so none of them leaves a gap.
    const shares = own && !view?.parentElement?.hasAttribute('data-below')
    const tall = shares && height > goal(view) + spare && (lines ?? Infinity) > 6
    // Longer entries on another page: fewer of them, so the window keeps its height.
    const grown = own && held.current > 0 && list.offsetHeight > held.current + 1 && size > 1
    if (grown) return set((now) => ({ ...now, step: step + 1 }))
    held.current = 0
    if (steady) return
    if (tall || (mine && overflows(list.closest('dialog')))) {
      list.style.minHeight = ''
      frame.style.minHeight = ''
      if (at < whole + cuts.length - 1) set((now) => ({ ...now, step: step + 1 }))
    } else if (of !== undefined) frame.style.minHeight = frame.offsetHeight + 'px'
  }
  useFit(ref, fit, () => {
    for (const node of [ref.current, box.current]) if (node) node.style.minHeight = ''
    held.current = 0
    set(({ from }) => ({ from, step: 0, turned: false }))
  })
  // Entries may have gone since the page was turned.
  const from = Math.min(start, Math.max(0, items.length - 1))
  const page = Math.floor(from / size) + 1
  const first = (page - 1) * size
  return (
    <div ref={box} className="stack compact paged">
      <div ref={ref} className="gh-paged" data-lines={lines}>
        {children(items.slice(first, first + size), first, { number: page, size })}
      </div>
      {items.length > size && (
        <Pager
          compact
          page={page}
          pageSize={size}
          total={items.length}
          text={pagerText(t, locale)}
          change={({ page: next }) => {
            // A shorter last page keeps the arrows where they are.
            const list = ref.current
            if (list) {
              held.current = list.getBoundingClientRect().height
              list.style.minHeight = held.current + 'px'
            }
            list?.querySelectorAll('.gh-text').forEach((text) => (text.scrollTop = 0))
            set({ from: (next - 1) * size, step, turned: true })
            tell?.((next - 1) * size)
          }}
        />
      )}
    </div>
  )
}

// The pages of the filter windows of the shared tables.
export const filterPages: ComponentProps<typeof TableFilters>['pages'] = ({ show, ...list }) => (
  <Paged {...list}>{show}</Paged>
)
