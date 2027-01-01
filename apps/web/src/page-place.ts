import type { AnyRouter, ParsedLocation, RouterHistory } from '@tanstack/react-router'
import { pageScroller } from '@crawlfoundry/ui'
import { queryNames } from './path-words.ts'

// Where a page stands after its address changed. Another path or tab is another page and starts at
// its top. A filter, an order or the next rows of a table leave the page where it is. Back, forward
// and a reload show every page where it was left.

const storage = 'cf.places'
// So long may a page take to be as high as it was.
const patience = 5000
type Entry = Pick<ParsedLocation, 'state' | 'href'>
const keyOf = ({ state, href }: Entry) => state.__TSR_key ?? href

// Some areas have their tab in the query.
const tab = queryNames.to('ansicht') ?? ''
// The next rows of an audit list name their run in the path, which the first ones may leave out.
// The same view of a run is the same page either way.
const pageOf = ({ pathname, searchStr }: ParsedLocation) =>
  pathname.replace(/\/audit\/runs\/\d+/, '/audit') +
  ' ' +
  (new URLSearchParams(searchStr).get(tab) ?? '')

let settle = () => {}
// A page that still loads is too short for its place and gets there when it has grown, unless
// somebody moves it first.
function stand(top: number) {
  settle()
  const over = new AbortController()
  const reach = () => {
    const page = pageScroller()
    page.scrollTo(0, top)
    if (Math.abs(page.scrollTop - top) <= 1) settle()
  }
  const grown = new ResizeObserver(reach)
  const timer = setTimeout(() => settle(), patience)
  settle = () => {
    over.abort()
    grown.disconnect()
    clearTimeout(timer)
  }
  for (const input of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    window.addEventListener(input, () => settle(), { signal: over.signal, passive: true })
  grown.observe(document.body)
  // Beside a bar the window keeps its size while the page grows.
  const main = document.getElementById('main')
  if (main) grown.observe(main)
  reach()
}

export function keepPlaces(router: Pick<AnyRouter, 'subscribe'> & { history: RouterHistory }) {
  const places = new Map(JSON.parse(sessionStorage.getItem(storage) ?? '[]') as [string, number][])
  const leave = (location: Entry, top = pageScroller().scrollTop) => places.set(keyOf(location), top)
  // Page numbers bring the start of their table into view before the address changes. Back
  // leads to where the click was.
  let clicked: number | undefined
  window.addEventListener(
    'click',
    () => {
      clicked = pageScroller().scrollTop
      setTimeout(() => (clicked = undefined))
    },
    { capture: true },
  )
  let before = 0
  router.subscribe('onBeforeLoad', ({ fromLocation }) => {
    before = pageScroller().scrollTop
    if (fromLocation) leave(fromLocation, clicked)
  })
  router.subscribe('onRendered', ({ fromLocation, toLocation }) => {
    if (fromLocation && keyOf(fromLocation) === keyOf(toLocation)) return
    const other = !fromLocation || pageOf(fromLocation) !== pageOf(toLocation)
    const left = places.get(keyOf(toLocation))
    if (left !== undefined || other) return stand(left ?? 0)
    // The same page moves only when it got too short for its place, for example while it loads.
    const { scrollTop, scrollHeight, clientHeight } = pageScroller()
    if (scrollTop < before && scrollTop >= scrollHeight - clientHeight - 1) stand(before)
  })
  window.addEventListener('pagehide', () => {
    leave(router.history.location)
    sessionStorage.setItem(storage, JSON.stringify([...places]))
  })
}
