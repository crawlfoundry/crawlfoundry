import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserContext, Page, Request } from 'playwright'

// Addresses of the application itself. A public report, a link from an e-mail, the consent
// page and files are documents of their own.
const inside = /^\/(?:$|(?:o|account|admin|services|jobs|new|tools)(?:\/|$))/
const outside = /^#\/(?:einladung|passwort|adresse|oauth)\b/
const adapted = new WeakSet<Page | BrowserContext>()

// Scripts and answers a test puts in front of a document only work when one is loaded.
const watched = new WeakSet<Page | BrowserContext>()
function watch(owner: Page | BrowserContext) {
  if (watched.has(owner)) return
  watched.add(owner)
  const addInitScript = owner.addInitScript.bind(owner)
  owner.addInitScript = async (...args) => {
    adapted.add(owner)
    return addInitScript(...args)
  }
}

// page.goto() of the tests. It opens an address of the running application without loading
// and compiling the application again. When a page is left, the application itself drops the
// session, every answer it holds and all screens, and asks the server again once a page is
// shown (live.ts). The browser sends these two events for its back button. Here they
// surround the change of address, so nothing of the previous screen can satisfy a check of
// the next one. Only what the browser stores and what a module remembers stays.
//
// page.reload() and goto() with options always load the document, as does everything else.
export function visits(context: BrowserContext) {
  watch(context)
  context.on('page', (page) => {
    watch(page)
    const load = page.goto.bind(page)
    const state = page.waitForLoadState.bind(page)
    // The browser reports an idle network once for each document. This does it for a visit.
    let idle: Promise<void> | undefined
    page.goto = async (address, options) => {
      if (!options && !adapted.has(page) && !adapted.has(context) && (await visit(page, address))) {
        idle = quiet()
        return null
      }
      return load(address, options)
    }
    page.on('domcontentloaded', () => (idle = undefined))
    page.waitForLoadState = async (name, options) => {
      if (name !== 'networkidle' || !idle) return state(name, options)
      const late = delay(options?.timeout ?? 20_000, undefined, { ref: false })
      await Promise.race([
        idle,
        late.then(() => {
          throw new Error('Requests are still running')
        }),
      ])
    }
    const open = new Set<Request>()
    let since = 0
    const ended = (request: Request) => {
      if (open.delete(request)) since = Date.now()
    }
    page.on('request', (request) => {
      if (request.resourceType() !== 'eventsource') open.add(request)
    })
    page.on('requestfinished', ended)
    page.on('requestfailed', ended)
    async function quiet() {
      for (since = Date.now(); open.size || Date.now() - since < 500; await delay(50))
        if (page.isClosed()) return
    }
  })
}

// Returns whether the application was running and has opened the address.
async function visit(page: Page, address: string) {
  const next = new URL(address, page.url())
  const app = (url: URL) => inside.test(url.pathname) && !outside.test(url.hash)
  if (new URL(page.url()).origin !== next.origin || !app(new URL(page.url())) || !app(next)) return false
  return page.evaluate(async (next) => {
    const empty = () => document.querySelector('.entry > .loading')
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    // The application answers at once. A document without it stays as it is.
    for (let turn = 0; !empty(); turn++) {
      if (turn === 20) return false
      await new Promise((done) => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = done
        port2.postMessage(0)
      })
    }
    window.scrollTo(0, 0)
    // The same address again adds no step to the history, as in goto().
    if (next === location.href) history.replaceState(null, '', next)
    else history.pushState(null, '', next)
    if (location.hash) window.dispatchEvent(new HashChangeEvent('hashchange'))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    return true
  }, next.href)
}
