import { chromium, type Browser, type BrowserContext } from 'playwright-core'
import {
  documentBytes,
  renderTimeoutMs,
  RenderInput,
  type RenderResult,
} from '@crawlfoundry/contracts/render'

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

export function launchBrowser() {
  return chromium.launch({
    chromiumSandbox: true,
    headless: true,
    ...(process.platform === 'linux' ? { executablePath: '/usr/bin/chromium' } : {}),
    args: ['--disable-background-networking', '--disable-extensions', '--disable-sync'],
    timeout: 20000,
  })
}

async function replay(context: BrowserContext, input: RenderInput): Promise<RenderResult> {
  const url = input.origin + input.path
  const scripts = new Map(input.scripts.map((s) => [input.origin + s.path, s.source]))
  let loaded = false,
    missing = false,
    scriptError = false,
    requests = 0
  const page = await context.newPage()
  context.on('page', (popup) => {
    missing = true
    void popup.close().catch(() => undefined)
  })
  page.on('pageerror', () => {
    scriptError = true
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && frame.url() !== url) missing = true
  })
  await context.routeWebSocket('**/*', (ws) => {
    missing = true
    void ws.close().catch(() => undefined)
  })
  await context.route('**/*', async (route) => {
    const req = route.request()
    const address = req.url()
    try {
      if (++requests <= 32 && req.method() === 'GET' && req.frame() === page.mainFrame()) {
        if (!loaded && address === url && req.isNavigationRequest()) {
          loaded = true
          return await route.fulfill({
            status: 200,
            body: input.html,
            contentType: 'text/html; charset=utf-8',
            headers: { 'content-security-policy': [policy, ...(input.csp ?? [])].join(', ') },
          })
        }
        const body = scripts.get(address)
        if (loaded && body !== undefined && req.resourceType() === 'script')
          return await route.fulfill({
            status: 200,
            body,
            contentType: 'text/javascript; charset=utf-8',
          })
      }
      if (!['image', 'stylesheet', 'font', 'media'].includes(req.resourceType())) missing = true
      await route.abort()
    } catch {
      missing = true
      await route.abort().catch(() => undefined)
    }
  })
  await page.addInitScript(() => {
    // Listen before page scripts run. A CSP denial must not be reported as a successful render.
    let blocked = false
    document.addEventListener('securitypolicyviolation', (e) => {
      if (/^(script|connect|worker|frame|child)-src/.test(e.effectiveDirective)) blocked = true
    })
    // A subresource integrity mismatch prevents execution without a pageerror.
    window.addEventListener(
      'error',
      (event) => {
        if (event.target instanceof HTMLScriptElement) blocked = true
      },
      true,
    )
    Object.defineProperty(window, '__cfBlocked', { get: () => blocked })
  })
  await page.goto(url, { waitUntil: 'load', timeout: 9500 })
  const result = await page.evaluate(async (limit) => {
    const settled = await new Promise<boolean>((resolve) => {
      let quiet: number
      const finish = (ok: boolean) => {
        observer.disconnect()
        window.clearTimeout(quiet)
        window.clearTimeout(deadline)
        resolve(ok)
      }
      const reset = () => {
        window.clearTimeout(quiet)
        quiet = window.setTimeout(() => finish(true), 250)
      }
      const observer = new MutationObserver(reset)
      const deadline = window.setTimeout(() => finish(false), 1500)
      observer.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      })
      reset()
    })
    const html = document.documentElement?.outerHTML ?? ''
    if (!settled) return { ok: false, reason: 'timeout' } as const
    if (!html || Reflect.get(window, '__cfBlocked')) return { ok: false, reason: 'unsupported' } as const
    if (html.length > limit || new TextEncoder().encode(html).length > limit)
      return { ok: false, reason: 'oversize' } as const
    return { ok: true, html } as const
  }, documentBytes)
  if (!loaded || missing || page.url() !== url) return { ok: false, reason: 'unsupported' }
  return scriptError ? { ok: false, reason: 'script' } : result
}

export async function renderPage(
  browser: Pick<Browser, 'newContext'>,
  input: RenderInput,
  signal: AbortSignal,
): Promise<RenderResult> {
  signal.throwIfAborted()
  const context = await browser.newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
    offline: true,
    viewport: { width: 1280, height: 800 },
  })
  const cancel = () => {
    void context.close().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    return await replay(context, input)
  } catch (error) {
    return {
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
}

// The marker only exists after the replayed script measured layout and changed the DOM.
const marker = 'data-probe="246"'

export async function verifyRenderer(browser: Pick<Browser, 'newContext'>) {
  const probe = RenderInput.parse({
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
  })
  const attempt = () => renderPage(browser, probe, AbortSignal.timeout(renderTimeoutMs))
  // A cold Chromium on a slow host can miss the first deadline. Only a timeout of this
  // built-in offline document gets one more fresh context with the same deadline.
  let result = await attempt()
  if (!result.ok && result.reason === 'timeout') result = await attempt()
  const sources = [probe.html, ...probe.scripts.map((s) => s.source)]
  if (sources.some((s) => s.includes(marker)) || !result.ok || !result.html.includes(marker))
    throw new Error('The renderer self-check failed.')
}
