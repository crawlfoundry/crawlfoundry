import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ActionMenu } from './action-menu.tsx'
import { widthOf } from './head-fit.ts'
import { Button, Icon } from './primitives.tsx'
import { useSharedWords } from './words.ts'

// A place above the open page and the way back to it.
export type Crumb = { label: string; href?: string | undefined; open: () => void }

type Named = { title: ReactNode; trail: Crumb[] }
const SetName = createContext<((page: symbol, named: Named | undefined) => void) | undefined>(undefined)
const NamedPage = createContext<Named | undefined>(undefined)

// The shell around the pages. A page names itself in its head (PageHeader) and the top bar
// shows that name as the last member of the path (PageTrail), so no page has a title row.
export function Titled({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<ReadonlyMap<symbol, Named>>(new Map())
  const name = useCallback((page: symbol, named: Named | undefined) => {
    setOpen((before) => {
      const next = new Map(before)
      if (named) next.set(page, named)
      else next.delete(page)
      return next
    })
  }, [])
  return (
    <SetName.Provider value={name}>
      <NamedPage.Provider value={[...open.values()].at(-1)}>{children}</NamedPage.Provider>
    </SetName.Provider>
  )
}

// Hands the name to the top bar. False where no shell shows it, there the page does.
export function useNamed(title: ReactNode, trail: Crumb[]) {
  const name = useContext(SetName)
  const [page] = useState(() => Symbol('page'))
  useLayoutEffect(() => {
    name?.(page, { title, trail })
  })
  useLayoutEffect(() => () => name?.(page, undefined), [name, page])
  return !!name
}

// The name of a page whose head has a design of its own, such as one entry of a list in the
// settings.
export function PageName({ title, trail }: Named) {
  useNamed(title, trail)
  return null
}

// Room of the button that holds the hidden places, and what the title keeps before the last
// place gives way too.
const moreWidth = 58
const leastTitle = 200
// Less than this and nobody can tell where they are.
const readable = 100
// What the rest of the top bar gives to the title, one after the other: the search gets narrower, it drops its keys, the sign of the sample goes, and of the
// search only its symbol stays (search-field.css).
const steps = 4

const roomOf = (path: HTMLElement) => {
  const { paddingLeft, paddingRight } = getComputedStyle(path)
  return path.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
}
// The whole width of the title, also of a part that shortens inside it.
function nameWidth(name: HTMLElement) {
  const text = document.createRange()
  text.selectNodeContents(name)
  const whole = widthOf(text)
  const parts = document.createTreeWalker(name, NodeFilter.SHOW_TEXT)
  let sum = 0
  while (parts.nextNode()) {
    text.selectNodeContents(parts.currentNode)
    sum += widthOf(text)
  }
  return Math.max(whole, sum)
}
// Finds the first step that leaves the title its room: all of it while a bar stands beside the
// page, else only as much as it takes to read it.
function giveWay(path: HTMLElement, wanted: number) {
  const bar = path.closest<HTMLElement>('.top')
  delete bar?.dataset.tight
  const beside = document.documentElement.dataset.dock === 'beside'
  const needed = beside ? wanted : Math.min(wanted, moreWidth + readable)
  let step = 0
  // A phone has no path and no search field that could give way.
  if (bar && (beside || path.querySelector('.trail-path')?.clientWidth))
    while (step < steps && roomOf(path) < needed) bar.dataset.tight = String(++step)
  return step
}

// The path of the open page with its title as the last member and the only h1. Without room
// places leave from the left and wait behind "…". No place is ever shown in part, only the
// title itself shortens, last of all. A phone shows the way back, the title and the website.
export function PageTrail({
  above,
  title,
  note,
  kind,
  given,
}: {
  // What the shell knows. The page adds its own places behind these.
  above: Crumb[]
  // Until the page names itself.
  title: ReactNode
  note?: string | undefined
  // Says what the note names when the whole name has no room.
  kind?: string | undefined
  // Hears that of the search only its symbol is left.
  given?: ((all: boolean) => void) | undefined
}) {
  const named = useContext(NamedPage)
  const words = useSharedWords()
  const box = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLHeadingElement>(null)
  const below = useRef<HTMLElement>(null)
  const [hidden, hide] = useState(0)
  const [cut, setCut] = useState<string>()
  const crumbs = [...above, ...(named?.trail ?? [])]
  const parent = crumbs.at(-1)
  const back = parent && words?.back(parent.label)
  const fit = useRef(() => undefined as void)
  useLayoutEffect(() => {
    fit.current = () => {
      const [own, name] = [box.current, head.current]
      if (!own || !name) return
      const wanted = Math.ceil(nameWidth(name))
      const widths = [...own.querySelectorAll('.trail-crumb')].map(widthOf)
      const wide = widths.some((width) => width > 0)
      const taken = (from: number) =>
        widths.slice(from).reduce((sum, width) => sum + width, from ? moreWidth : 0)
      const step = giveWay(own, wanted + (widths.length ? moreWidth : 0))
      given?.(step === steps)
      const room = roomOf(own)
      let from = step ? widths.length : 0
      if (wide && !step) {
        while (from < widths.length - 1 && taken(from) + wanted > room) from++
        if (room - taken(from) < Math.min(wanted, leastTitle)) from = widths.length
      }
      hide(from)
      const left = wide || !widths.length ? room - taken(from) : name.clientWidth
      setCut(wanted > left + 1 ? name.textContent : undefined)
      const small = below.current
      if (small?.firstElementChild)
        small.toggleAttribute('data-long', widthOf(small.firstElementChild) > small.clientWidth)
    }
    fit.current()
  })
  useLayoutEffect(() => {
    const own = box.current
    if (!own) return
    const refit = () => fit.current()
    const bar = own.closest('.top')
    let frame = 0
    const size = new ResizeObserver((changed) => {
      cancelAnimationFrame(frame)
      // Making room changes the path itself, which only another part may do while it is reported.
      if (changed.some(({ target }) => target === bar)) refit()
      else frame = requestAnimationFrame(refit)
    })
    size.observe(own)
    if (bar) size.observe(bar)
    document.fonts.addEventListener('loadingdone', refit)
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
      document.fonts.removeEventListener('loadingdone', refit)
    }
  }, [])
  return (
    <div className="trail" ref={box}>
      {parent && (
        <Button
          variant="ghost"
          icon="left"
          className="mobile icon-only trail-back"
          aria-label={back}
          title={back}
          href={parent.href}
          onClick={parent.open}
        />
      )}
      {crumbs.length > 0 && (
        <nav className="trail-path desktop" aria-label={words?.path}>
          {hidden > 0 && (
            <span className="trail-more">
              <ActionMenu
                label={words?.above ?? '…'}
                hint={crumbs
                  .slice(0, hidden)
                  .map(({ label }) => label)
                  .join(' › ')}
                items={crumbs
                  .slice(0, hidden)
                  .map(({ label, open }) => ({ id: label, label, icon: 'folder', act: open }))}
              />
              <Icon name="next" />
            </span>
          )}
          {crumbs.map(({ label, href, open }, index) => (
            <span
              key={label + '/' + index}
              className="trail-crumb"
              // Kept for its width, so the next fit needs no second pass.
              data-over={index < hidden || undefined}
              inert={index < hidden}
            >
              <Button variant="link" href={href} onClick={open}>
                {label}
              </Button>
              <Icon name="next" />
            </span>
          ))}
        </nav>
      )}
      <div className="trail-title">
        <h1 ref={head} tabIndex={-1} title={cut}>
          {named?.title ?? title}
        </h1>
        {note && (
          <small className="mobile" ref={below} title={note}>
            <span>{note}</span>
            <span aria-hidden="true">{kind}</span>
          </small>
        )}
      </div>
    </div>
  )
}
