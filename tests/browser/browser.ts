import assert from 'node:assert/strict'
import { ChildProcess } from 'node:child_process'
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type BrowserType,
  type LaunchOptions,
  type Page,
} from 'playwright'
import { watchDialogs } from './checks.ts'
import { visits } from './visit.ts'

// Every test has its own local server. Compressing the web files again for each of them
// costs more than the start of the browser, and nothing reads them over a network.
// The styles honor reduced motion, so endless marks do not keep the renderer painting.
const defaults: BrowserContextOptions = {
  // Without a stored choice the browser decides which language a page opens in.
  locale: 'de-DE',
  extraHTTPHeaders: { 'Accept-Encoding': 'identity' },
  reducedMotion: 'reduce',
}

type Running = {
  browser: Browser
  // Emptied contexts by the options they were created with, see keptContext().
  spare: Map<string, BrowserContext>
  hold(change: 1 | -1): void
  // The next test starts another browser.
  drop(): void
}
// tools/test-host.mjs runs many files in one process, which then starts one browser. It
// ends with the process. A file on its own closes its browser, or it would never end.
const host = Symbol.for('crawlfoundry.tests') in globalThis
const kept = new Map<string, Promise<Running>>()
const children = () =>
  (Reflect.get(process, '_getActiveHandles') as () => unknown[])
    .call(process)
    .filter((handle) => handle instanceof ChildProcess)
async function start(engine: BrowserType, options: LaunchOptions, key: string): Promise<Running> {
  const before = children()
  // Otherwise the browser catches the signal that tools/test.mjs ends the process with.
  const browser = await engine.launch({ ...options, handleSIGTERM: false })
  const own = children().filter((child) => !before.includes(child))
  let users = 0
  return {
    browser,
    spare: new Map(),
    // The host waits for everything a file has started. A browser no test uses is not part of it.
    hold(change) {
      users += change
      for (const child of own)
        for (const handle of [child, ...child.stdio] as ({ ref?(): void; unref?(): void } | null)[])
          if (users) handle?.ref?.()
          else handle?.unref?.()
    },
    drop() {
      kept.delete(key)
    },
  }
}
async function shared(engine: BrowserType, options: LaunchOptions) {
  const key = JSON.stringify([engine.name(), options])
  const running = await kept.get(key)?.catch(() => undefined)
  if (running?.browser.isConnected()) return running
  const started = start(engine, options, key)
  kept.set(key, started)
  return started
}

// Loading and compiling the application again is most of the first page of a test. An emptied
// context still has the files and their compiled code, as long as the address stays the same.
const altered = new WeakSet<BrowserContext>()
// What these set stays in a context for good.
const lasting = [
  'addInitScript',
  'exposeBinding',
  'exposeFunction',
  'routeFromHAR',
  'routeWebSocket',
  'setDefaultNavigationTimeout',
  'setExtraHTTPHeaders',
  'setGeolocation',
  'setHTTPCredentials',
  'setStorageState',
] as const satisfies (keyof BrowserContext)[]
const clocks = [
  'fastForward',
  'install',
  'pauseAt',
  'resume',
  'runFor',
  'setFixedTime',
  'setSystemTime',
] as const satisfies (keyof BrowserContext['clock'])[]
function watch(context: BrowserContext) {
  context.once('close', () => altered.add(context))
  const mark = (owner: object, names: readonly string[]) => {
    for (const name of names) {
      const original = (Reflect.get(owner, name) as (...args: unknown[]) => unknown).bind(owner)
      Reflect.set(owner, name, (...args: unknown[]) => {
        altered.add(context)
        return original(...args)
      })
    }
  }
  mark(context, lasting)
  mark(context.clock, clocks)
}
const heard = [
  'console',
  'dialog',
  'download',
  'framenavigated',
  'page',
  'pageclose',
  'pageload',
  'request',
  'requestfailed',
  'requestfinished',
  'response',
  'serviceworker',
  'weberror',
] as const
async function emptied(context: BrowserContext, origin: string) {
  if (altered.has(context)) return false
  const others = context.pages()
  const page = await context.newPage()
  const session = await context.newCDPSession(page)
  // A route that still answers must not fail the test that has already passed.
  await Promise.all(others.map((other) => other.unrouteAll({ behavior: 'ignoreErrors' })))
  await Promise.all(others.map((other) => other.close()))
  await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
  await context.unrouteAll({ behavior: 'ignoreErrors' })
  await context.clearCookies()
  await context.clearPermissions()
  await context.setOffline(false)
  context.setDefaultTimeout(30_000)
  // Not 'close', which the context itself listens to.
  for (const event of heard) context.removeAllListeners(event)
  await page.close()
  return true
}
// Tidying up takes milliseconds. A page that hangs must neither hold up the run nor stay
// unnoticed, so the answer is then undefined and the log names the step.
async function soon<T>(step: string, work: Promise<T>) {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer for five seconds')), 5_000)
  })
  try {
    return await Promise.race([work, late])
  } catch (error) {
    console.error('Browser:', step, 'failed.', error)
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

type Launched = Browser & {
  // The context of the tests that share one address. It starts empty like any other.
  keptContext(origin: string, context: BrowserContextOptions): Promise<BrowserContext>
}
type Use = { origin: string; settings: string }
const expected = new WeakMap<Page, { pattern: RegExp; seen: boolean }>()
export async function expectInvalidResponse(page: Page, pattern: RegExp, action: () => Promise<void>) {
  const check = { pattern, seen: false }
  expected.set(page, check)
  try {
    await action()
    assert.ok(check.seen, 'Expected a contract failure matching ' + String(pattern))
  } finally {
    expected.delete(page)
  }
}

async function observeContracts(context: BrowserContext) {
  await context.addInitScript(watchDialogs)
  await context.addInitScript(() => {
    window.addEventListener('cf:invalid-response', (event) => {
      if (event instanceof CustomEvent) console.debug('API contract ' + JSON.stringify(event.detail))
    })
  })
  return context
}

// The browser of one test. Its contexts share nothing with other tests, may replace any
// default and end with close().
export async function launch(options: LaunchOptions = {}, engine: BrowserType = chromium) {
  const running = host ? await shared(engine, options) : undefined
  const browser = running?.browser ?? (await engine.launch(options))
  running?.hold(1)
  const contexts = new Map<BrowserContext, Use | undefined>()
  let invalid: string | undefined
  let closing: Promise<void> | undefined
  const own = Object.create(browser) as Launched
  const prepare = (context: BrowserContext, use?: Use) => {
    contexts.set(context, use)
    context.on('console', (message) => {
      const reason = message.text()
      const overlap = reason.startsWith('Overlapping dialogs: ')
      if (!overlap && !reason.startsWith('API contract ')) return
      const page = message.page()
      const check = page && expected.get(page)
      if (!overlap && check && check.pattern.test(reason)) {
        check.seen = true
        return
      }
      // Interrupt locator waits with the cause. Cleanup errors alone can be suppressed.
      if (invalid) return
      invalid = reason
      closing = page?.close({ reason }).catch(() => undefined)
    })
    // A context opened through this one belongs to the same test and ends with it. Left open,
    // its page would go on asking the next server on the same address.
    context.browser = () => own
    visits(context)
    if (!pictures) context.on('page', skipPictures)
    return context
  }
  const create = async (context?: BrowserContextOptions) =>
    observeContracts(await browser.newContext({ ...defaults, ...context }))
  own.newContext = async (context) => prepare(await create(context))
  own.keptContext = async (origin, context) => {
    const settings = JSON.stringify(context)
    const spare = running?.spare.get(settings)
    running?.spare.delete(settings)
    if (spare && !altered.has(spare)) return prepare(spare, { origin, settings })
    const created = await create(context)
    watch(created)
    return prepare(created, { origin, settings })
  }
  const end = async (context: BrowserContext, use: Use | undefined) => {
    if (running && use && !running.spare.has(use.settings)) {
      if (await soon('emptying a context', emptied(context, use.origin))) {
        running.spare.set(use.settings, context)
        return
      }
    }
    const closed = await soon(
      'closing a context',
      context.close().then(() => true),
    )
    // Whatever is still open in there must not meet another test.
    if (!closed) running?.drop()
  }
  let closed = false
  own.close = async () => {
    if (closed) return
    closed = true
    await closing
    try {
      await Promise.all([...contexts].map(([context, use]) => end(context, use)))
    } finally {
      if (running) running.hold(-1)
      else await browser.close()
    }
    if (invalid) assert.fail(invalid)
  }
  return own
}

// Saved pictures are for people. No test reads them, so a run takes them only on request.
export const pictures = !!process.env.CF_SHOTS
function skipPictures(page: Page) {
  const screenshot = page.screenshot.bind(page)
  page.screenshot = async (options) => (options?.path ? Buffer.alloc(0) : screenshot(options))
}
