import { existsSync } from 'node:fs'
import { chromium, type Browser, type BrowserContext, type LaunchOptions } from 'playwright-core'
import {
  diagnosticLimit,
  documentBytes,
  pdfBytes,
  renderQuietMs,
  renderSoftDeadlineMs,
  renderTimeoutMs,
  type PrintResult,
  type RenderDiagnostics,
  type RenderResult,
} from '@crawlfoundry/contracts/render'
import { pageQuery, PagePath } from '@crawlfoundry/contracts/fetch'

// Chromium runs in a networkless container. Interception supplies a local replay
// of the approved document. This policy also blocks workers, frames and beacons.
const policy = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "worker-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
].join('; ')

// A page replay. The service resolves cached hashes, so every script carries its source.
export type RenderPage = {
  origin: string
  path: string
  html: string
  csp?: string[] | undefined
  scripts: { path: string; source?: string | undefined }[]
  // Rule set 13. Mobile (absent) as Google indexes the page, or the desktop version.
  device?: 'desktop' | undefined
}
// The viewports of both versions: a mid-range phone, as the lab profile, and a laptop.
export const viewports = {
  mobile: {
    viewport: { width: 412, height: 823 },
    deviceScaleFactor: 1.75,
    isMobile: true,
    hasTouch: true,
  },
  desktop: {
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
  },
} as const
export type RenderTiming = { quietMs: number; softMs: number }

// The slim headless shell first, the full browser as a fallback. The service keeps the
// first one that passes verifyRenderer. CF_RENDER_BROWSER names one executable instead.
export function browserCandidates(env = process.env): (string | undefined)[] {
  if (env.CF_RENDER_BROWSER) return [env.CF_RENDER_BROWSER]
  if (process.platform !== 'linux') return [undefined]
  return ['/usr/bin/chromium-headless-shell', '/usr/bin/chromium'].filter((path) => existsSync(path))
}

export function launchBrowser(executablePath?: string, heapMb = 512) {
  const options: LaunchOptions = {
    chromiumSandbox: true,
    headless: true,
    args: [
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--disable-component-update',
      '--disable-default-apps',
      '--no-first-run',
      '--mute-audio',
      // Each page's script heap is capped, so one page cannot take the memory of all tabs.
      '--js-flags=--max-old-space-size=' + heapMb,
    ],
    timeout: 20000,
  }
  if (executablePath) options.executablePath = executablePath
  return chromium.launch(options)
}

const cut = (text: string) => text.slice(0, diagnosticLimit.text)
// Origin and path only. Queries and fragments of foreign addresses can carry tokens.
const address = (value: string) => {
  try {
    const url = new URL(value)
    return cut(url.protocol === 'data:' ? 'data:' : url.origin + url.pathname)
  } catch {
    return cut(value.replace(/[?#].*$/s, ''))
  }
}
const hydration =
  /hydrat|Minified React error #(?:418|419|422|423|425)|did not match\. Server|server rendered HTML didn't match/i
// Requests one page may make. Chunked bundles load dozens of scripts.
export const pageRequestLimit = 256
// The replay key of a same-origin address: its path and normalized query, as the
// worker names a script (pageLink). Undefined for another origin or an unsafe address.
export function replayKey(target: string, origin: string) {
  const url = URL.parse(target)
  if (!url || url.origin !== origin || !PagePath.safeParse(url.pathname).success) return undefined
  const query = pageQuery(url.search)
  return query === undefined ? undefined : query ? url.pathname + '?' + query : url.pathname
}

async function replay(
  context: BrowserContext,
  input: RenderPage,
  timing: RenderTiming,
  diag: RenderDiagnostics,
): Promise<RenderResult> {
  const url = input.origin + input.path
  const scripts = new Map(
    input.scripts.flatMap((s) => (s.source === undefined ? [] : [[s.path, s.source] as const])),
  )
  // Only leaving the page fails a render. Unserved requests, refused scripts and script
  // errors are diagnostics: the DOM a search engine would index still exists.
  let loaded = false,
    left = false,
    requests = 0,
    pending = 0
  const wanted = new Set<string>()
  const unserved = (target: string, type: string, reason: 'absent' | 'policy' | 'limit') => {
    diag.counts.requests++
    if (diag.requests.length < diagnosticLimit.requests)
      diag.requests.push({ url: address(target), type: type.slice(0, 32), reason })
    const key = type === 'script' && reason === 'absent' && replayKey(target, input.origin)
    if (key && /\.m?js$/i.test(key.split('?', 1)[0] ?? '') && wanted.size < diagnosticLimit.requests)
      wanted.add(key)
  }
  const page = await context.newPage()
  context.on('page', (popup) => {
    diag.redirect ??= { to: address(popup.url()), by: 'popup' }
    void popup.close().catch(() => undefined)
  })
  page.on('pageerror', (error) => {
    diag.counts.errors++
    if (diag.errors.length < diagnosticLimit.errors) diag.errors.push(cut(String(error.message)))
  })
  page.on('console', (message) => {
    const type = message.type()
    if (type !== 'error' && type !== 'warning') return
    diag.counts.console++
    if (diag.console.length >= diagnosticLimit.console) return
    const text = cut(message.text())
    diag.console.push(
      hydration.test(text) ? { level: type, text, hydration: true } : { level: type, text },
    )
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && frame.url() !== url) {
      left = true
      diag.redirect ??= { to: address(frame.url()), by: 'navigation' }
    }
  })
  await context.routeWebSocket('**/*', (ws) => {
    unserved(ws.url(), 'websocket', 'absent')
    void ws.close().catch(() => undefined)
  })
  await context.route('**/*', async (route) => {
    const req = route.request()
    const target = req.url()
    const type = req.resourceType()
    pending++
    try {
      if (++requests <= pageRequestLimit && req.method() === 'GET' && req.frame() === page.mainFrame()) {
        if (!loaded && target === url && req.isNavigationRequest()) {
          loaded = true
          return await route.fulfill({
            status: 200,
            body: input.html,
            contentType: 'text/html; charset=utf-8',
            headers: { 'content-security-policy': [policy, ...(input.csp ?? [])].join(', ') },
          })
        }
        const key = replayKey(target, input.origin)
        const body = key === undefined ? undefined : scripts.get(key)
        if (loaded && body !== undefined && type === 'script')
          return await route.fulfill({
            status: 200,
            body,
            contentType: 'text/javascript; charset=utf-8',
          })
      }
      // Images, styles, fonts and media are not replayed and do not change the DOM evidence.
      if (!['image', 'stylesheet', 'font', 'media'].includes(type)) {
        if (loaded && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
          left = true
          diag.redirect ??= { to: address(target), by: 'navigation' }
        } else unserved(target, type, requests > pageRequestLimit ? 'limit' : 'absent')
      }
      await route.abort()
    } catch {
      await route.abort().catch(() => undefined)
    } finally {
      pending--
    }
  })
  await page.addInitScript(() => {
    // Listen before page scripts run. Refused scripts and connections become diagnostics.
    // An integrity mismatch shows as a console error.
    let last = performance.now()
    const refused: [string, string][] = []
    document.addEventListener('securitypolicyviolation', (e) => {
      if (/^(script|connect|worker|frame|child)-src/.test(e.effectiveDirective) && refused.length < 20)
        refused.push([e.blockedURI, e.effectiveDirective])
    })
    new MutationObserver(() => {
      last = performance.now()
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    Object.defineProperty(window, '__cfRefused', { get: () => refused.slice() })
    Object.defineProperty(window, '__cfQuiet', { get: () => performance.now() - last })
  })
  const started = performance.now()
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 9500 })
  const ready = performance.now()
  diag.responseMs = Math.round(ready - started)
  // Settled: the DOM stayed quiet, every replayed request is answered and the document
  // finished loading. At the soft deadline the current DOM is the result.
  let settled: 'quiet' | 'deadline' = 'deadline'
  for (;;) {
    const [quiet, state] = await page.evaluate(() => [
      Number(Reflect.get(window, '__cfQuiet')),
      document.readyState,
    ])
    const elapsed = performance.now() - ready
    // Time spent waiting for a deferred script before DOMContentLoaded is not quiet time.
    const quietAfterReady = Math.min(Number(quiet), elapsed)
    if (quietAfterReady >= timing.quietMs && pending === 0 && state === 'complete') {
      settled = 'quiet'
      break
    }
    if (elapsed >= timing.softMs) break
    const wait = Math.min(Math.max(timing.quietMs - quietAfterReady, 25), timing.softMs - elapsed)
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
  const result = await page.evaluate((limit) => {
    const html = document.documentElement?.outerHTML ?? ''
    const refused = Reflect.get(window, '__cfRefused') as [string, string][]
    if (!html) return { ok: false, reason: 'unsupported', refused } as const
    if (html.length > limit || new TextEncoder().encode(html).length > limit)
      return { ok: false, reason: 'oversize', refused } as const
    return { ok: true, html, refused } as const
  }, documentBytes)
  diag.renderMs = Math.round(performance.now() - ready)
  for (const [blocked, directive] of result.refused) unserved(blocked || directive, directive, 'policy')
  if (wanted.size) diag.wanted = [...wanted]
  if (page.url() !== url) diag.redirect ??= { to: address(page.url()), by: 'history' }
  if (!loaded || left || page.url() !== url) return { ok: false, reason: 'unsupported' }
  return result.ok ? { ok: true, html: result.html, settled } : { ok: false, reason: result.reason }
}

const emptyDiagnostics = (): RenderDiagnostics => ({
  responseMs: 0,
  renderMs: 0,
  console: [],
  errors: [],
  requests: [],
  counts: { console: 0, errors: 0, requests: 0 },
})

// One page in its own browser context. The context is closed before this returns,
// so cookies, storage, caches and service workers never reach another page.
export async function renderPage(
  browser: Pick<Browser, 'newContext'>,
  input: RenderPage,
  signal: AbortSignal,
  timing: RenderTiming = { quietMs: renderQuietMs, softMs: renderSoftDeadlineMs },
): Promise<RenderResult> {
  signal.throwIfAborted()
  const diagnostics = emptyDiagnostics()
  const context = await browser.newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
    offline: true,
    ...viewports[input.device ?? 'mobile'],
  })
  const cancel = () => {
    void context.close().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  let result: RenderResult
  try {
    signal.throwIfAborted()
    result = await replay(context, input, timing, diagnostics)
  } catch (error) {
    result = {
      ok: false,
      reason:
        signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
          ? 'timeout'
          : 'unavailable',
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await context.close().catch(() => undefined)
  }
  return { ...result, diagnostics }
}

// Prints one page of this installation. It holds figures of a client, so it never shares a
// browser with crawled websites: it gets its own, without script and network, that closes with it.
const printPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"
const printOrigin = 'https://page.print/'
export async function printPage(
  launch: () => Promise<Browser>,
  html: Buffer,
  signal: AbortSignal,
): Promise<PrintResult> {
  let browser: Browser | undefined
  const cancel = () => {
    browser?.close().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    browser = await launch()
    signal.throwIfAborted()
    const context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      offline: true,
      javaScriptEnabled: false,
    })
    await context.route('**/*', (route) =>
      route.request().url() === printOrigin && route.request().isNavigationRequest()
        ? route.fulfill({
            status: 200,
            body: html,
            contentType: 'text/html; charset=utf-8',
            headers: { 'content-security-policy': printPolicy },
          })
        : route.abort(),
    )
    const page = await context.newPage()
    await page.goto(printOrigin, { waitUntil: 'load', timeout: 9500 })
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true })
    return pdf.length <= pdfBytes ? { ok: true, pdf } : { ok: false, reason: 'oversize' }
  } catch (error) {
    const late = signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
    return { ok: false, reason: late ? 'timeout' : 'unavailable' }
  } finally {
    signal.removeEventListener('abort', cancel)
    await browser?.close().catch(() => undefined)
  }
}

// The marker only exists after the replayed script measured layout and changed the DOM.
const marker = 'data-probe="246"'
const probe: RenderPage = {
  origin: 'https://renderer.startupcheck',
  path: '/',
  html: '<body><script src="/probe.js"></script>',
  scripts: [
    {
      path: '/probe.js',
      source:
        "const d=document.createElement('div');d.style.width='123px';document.body.append(d);document.body.dataset.probe=String(d.offsetWidth*2)",
    },
  ],
}

export async function verifyRenderer(browser: Pick<Browser, 'newContext'>) {
  const attempt = () => renderPage(browser, probe, AbortSignal.timeout(renderTimeoutMs))
  // A cold Chromium on a slow host can miss the first deadline. Only a timeout of this
  // built-in offline document gets one more fresh context with the same deadline.
  let result = await attempt()
  if (!result.ok && result.reason === 'timeout') result = await attempt()
  const sources = [probe.html, ...probe.scripts.map((s) => s.source ?? '')]
  if (sources.some((s) => s.includes(marker)) || !result.ok || !result.html.includes(marker))
    throw new Error('The renderer self-check failed.')
}
