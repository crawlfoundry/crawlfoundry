import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { AssetPath } from '@crawlfoundry/contracts/fetch'
import {
  LabResult,
  type LabFailure,
  type LabMeasurement,
  type LabState,
  type PageResources,
  type ResourceType,
} from '@crawlfoundry/contracts/audit-performance'
import { auditPerformance as rules } from '@crawlfoundry/core'
import { auditPerformance, type Database } from '@crawlfoundry/database'
import { selectPublicAddress, systemResolver, type Resolve } from './gateway/targets.ts'

// Lab measurement over the Chrome DevTools Protocol. Lighthouse would add about
// 40 MB of dependencies, its own Chrome launcher and a report format we discard.
// The same values come from CDP and PerformanceObserver: paint, LCP, layout
// shift and long task entries, navigation and resource timing, network events
// and the renderer's task durations. Throttling is applied in DevTools like
// Lighthouse's "devtools" mode, so values are measured, not simulated.
//
// The browser reaches exactly one host. Its name is resolved here, every answer
// must be a public unicast address, and Chromium maps the name to that literal
// (IP pinning). Every other name fails to resolve and every request to another
// host or an address literal is refused through request interception.

type Message = {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { message: string }
  sessionId?: string
}
type Cdp = {
  send: <T = Record<string, unknown>>(method: string, params?: object, session?: string) => Promise<T>
  on: (listener: (message: Message) => void) => () => void
}
function pipe(write: Writable, read: Readable): Cdp {
  let next = 0
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>()
  const listeners = new Set<(message: Message) => void>()
  let buffer = ''
  read.setEncoding('utf8')
  read.on('data', (chunk: string) => {
    buffer += chunk
    for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
      const message = JSON.parse(buffer.slice(0, end)) as Message
      buffer = buffer.slice(end + 1)
      if (message.id === undefined) for (const listener of listeners) listener(message)
      else {
        const pending = waiting.get(message.id)
        waiting.delete(message.id)
        if (message.error) pending?.reject(new Error(message.error.message))
        else pending?.resolve(message.result as never)
      }
    }
  })
  const fail = () => {
    for (const pending of waiting.values()) pending.reject(new Error('Lab browser closed'))
    waiting.clear()
  }
  read.once('close', fail)
  write.once('error', fail)
  return {
    send(method, params = {}, session) {
      const id = ++next
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        write.write(
          JSON.stringify({ id, method, params, ...(session && { sessionId: session }) }) + '\0',
        )
      })
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

// CF_LAB_BROWSER names a Chromium executable, or 1 for a usual location.
export function labBrowser(value = process.env.CF_LAB_BROWSER) {
  if (!value || value === '0') return undefined
  if (value !== '1') return existsSync(value) ? value : undefined
  const candidates =
    process.platform === 'win32'
      ? [
          join(
            process.env.PROGRAMFILES ?? 'C:\\Program Files',
            'Google\\Chrome\\Application\\chrome.exe',
          ),
          join(
            process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
            'Microsoft\\Edge\\Application\\msedge.exe',
          ),
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']
  return candidates.find((path) => existsSync(path))
}
// Per page, including load and the wait for a quiet main thread.
export function labTimeout(value = process.env.CF_LAB_TIMEOUT) {
  const chosen = Number(value)
  return Number.isInteger(chosen) && chosen >= 10_000 && chosen <= 120_000 ? chosen : 30_000
}
// A whole lab run ends after this much time per sampled page. Pages left over
// are stored as interrupted and the run as partial.
export const labRunPerPage = 35_000

const observer = `(() => {
  const lab = { lcp: null, shifts: [], long: [], fcp: null }
  Object.defineProperty(window, '__cfLab', { value: lab })
  const watch = (type, fn) => {
    try { new PerformanceObserver((list) => list.getEntries().forEach(fn)).observe({ type, buffered: true }) } catch {}
  }
  watch('largest-contentful-paint', (e) => {
    const el = e.element
    lab.lcp = { t: e.startTime, url: e.url || null, tag: el ? el.tagName.toLowerCase() : null,
      lazy: !!el && el.getAttribute && el.getAttribute('loading') === 'lazy' }
  })
  watch('layout-shift', (e) => { if (!e.hadRecentInput) lab.shifts.push([e.startTime, e.value]) })
  watch('longtask', (e) => { lab.long.push([e.startTime, e.duration]) })
  watch('paint', (e) => { if (e.name === 'first-contentful-paint') lab.fcp = e.startTime })
  const refuse = function () { throw new DOMException('Blocked by the audit lab', 'SecurityError') }
  for (const name of ['WebSocket', 'WebTransport', 'RTCPeerConnection']) {
    try { Object.defineProperty(window, name, { value: refuse, configurable: false, writable: false }) } catch {}
  }
})()`

const collectScript = `(() => {
  const lab = window.__cfLab || { lcp: null, shifts: [], long: [], fcp: null }
  const nav = performance.getEntriesByType('navigation')[0]
  const resources = performance.getEntriesByType('resource').slice(0, 600).map((r) =>
    [r.name, r.initiatorType, r.startTime, r.requestStart || r.startTime, r.responseEnd, r.transferSize,
     r.renderBlockingStatus || '', r.decodedBodySize])
  const images = Array.from(document.images).slice(0, 400).map((i) =>
    [i.currentSrc || i.src, i.naturalWidth, i.naturalHeight, i.clientWidth, i.clientHeight])
  return { lab, now: performance.now(), dpr: devicePixelRatio, dom: document.getElementsByTagName('*').length,
    nav: nav ? { ttfb: nav.responseStart, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd,
      html: nav.decodedBodySize } : null, resources, images }
})()`

type Collected = {
  lab: {
    lcp: { t: number; url: string | null; tag: string | null; lazy: boolean } | null
    shifts: [number, number][]
    long: [number, number][]
    fcp: number | null
  }
  now: number
  dpr: number
  dom: number
  nav: { ttfb: number; dcl: number; load: number; html: number } | null
  resources: [string, string, number, number, number, number, string, number][]
  images: [string, number, number, number, number][]
}
type Request = {
  url: string
  type: ResourceType
  start: number
  end?: number
  bytes: number
  status?: number
  mime?: string
  headers?: Record<string, string>
  protocol?: string
  document?: boolean
}

type Params = {
  requestId: string
  request: { url: string }
  type: string
  timestamp: number
  encodedDataLength?: number
  response: { status: number; mimeType: string; headers: Record<string, string>; protocol?: string }
}
const kinds: Record<string, ResourceType> = {
  Document: 'document',
  Script: 'script',
  Stylesheet: 'stylesheet',
  Image: 'image',
  Font: 'font',
  Media: 'media',
  Fetch: 'fetch',
  XHR: 'fetch',
}
const round = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Math.max(0, Math.round(value))
const clampMs = (value: number) => Math.min(600_000, Math.max(0, Math.round(value)))
function header(headers: Record<string, string> | undefined, name: string) {
  if (!headers) return undefined
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value
  return undefined
}
// A path of the audited origin without query, or null when it may carry a secret.
function labPath(url: string, origin: string) {
  const parsed = URL.parse(url)
  if (!parsed || parsed.origin !== origin) return null
  return AssetPath.safeParse(parsed.pathname).success ? parsed.pathname : null
}
// Seconds a browser may reuse the response. null without any lifetime header.
export function cacheLifetime(headers: Record<string, string> | undefined) {
  const control = header(headers, 'cache-control')?.toLowerCase()
  if (control) {
    if (/\b(?:no-store|no-cache)\b/.test(control)) return 0
    const age = /\bmax-age\s*=\s*"?(\d+)/.exec(control)
    if (age) return Math.min(2_000_000_000, Number(age[1]))
  }
  const expires = header(headers, 'expires')
  if (expires) {
    const date = Date.parse(header(headers, 'date') ?? '') || Date.now()
    const at = Date.parse(expires)
    return Number.isFinite(at) ? Math.max(0, Math.round((at - date) / 1000)) : 0
  }
  return null
}

const month = 30 * 86_400
// One entry per path, the largest response. Query variants of one file count once.
function unique(requests: Request[]) {
  const kept = new Map<string, Request>()
  for (const r of requests) {
    const key = URL.parse(r.url)?.pathname ?? r.url
    const known = kept.get(key)
    if (!known || r.bytes > known.bytes) kept.set(key, r)
  }
  return [...kept.values()]
}
export function diagnose(
  origin: string,
  requests: Request[],
  collected: Collected,
): LabMeasurement['diagnostics'] {
  const renderBlocking = collected.resources
    .filter((r) => r[6] === 'blocking')
    .map((r) => ({
      path: labPath(r[0], origin),
      type:
        r[1] === 'script'
          ? ('script' as const)
          : r[1] === 'link' || r[1] === 'css'
            ? ('stylesheet' as const)
            : ('other' as const),
      ms: clampMs(r[4] - r[2]),
      bytes: Math.max(0, Math.round(r[5])),
    }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 20)
  const statics = requests.filter(
    (r) =>
      r.status === 200 &&
      ['script', 'stylesheet', 'image', 'font', 'media'].includes(r.type) &&
      URL.parse(r.url)?.origin === origin,
  )
  const cache = unique(statics)
    .map((r) => ({
      path: labPath(r.url, origin),
      type: r.type,
      bytes: r.bytes,
      ttl: cacheLifetime(r.headers),
    }))
    .filter((r) => r.ttl === null || r.ttl < month)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20)
  const shown = new Map<string, { natural: number; displayed: number }>()
  for (const [src, nw, nh, cw, ch] of collected.images) {
    if (!src || !nw || !nh || !cw || !ch) continue
    const displayed = cw * ch * collected.dpr * collected.dpr
    const previous = shown.get(src)
    if (!previous || displayed > previous.displayed) shown.set(src, { natural: nw * nh, displayed })
  }
  const images: LabMeasurement['diagnostics']['images'] = []
  const lcp = collected.lab.lcp
  for (const r of unique(statics).filter((r) => r.type === 'image')) {
    const mime = (r.mime ?? '').toLowerCase()
    const size = shown.get(r.url)
    if (lcp?.lazy && lcp.url === r.url)
      images.push({ path: labPath(r.url, origin), bytes: r.bytes, issue: 'lazyLcp', saving: null })
    if (size && size.natural > size.displayed * 1.5 && r.bytes > 4096)
      images.push({
        path: labPath(r.url, origin),
        bytes: r.bytes,
        issue: 'oversized',
        saving: Math.round(r.bytes * (1 - size.displayed / size.natural)),
      })
    else if (/^image\/(?:jpeg|png|gif|bmp)$/.test(mime) && r.bytes > 8192)
      images.push({ path: labPath(r.url, origin), bytes: r.bytes, issue: 'format', saving: null })
  }
  images.sort((a, b) => b.bytes - a.bytes)
  return { renderBlocking, cache, images: images.slice(0, 20) }
}

async function measurePage(
  cdp: Cdp,
  origin: string,
  path: string,
  timeout: number,
  signal: AbortSignal,
  agent: string,
): Promise<LabResult> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  const host = new URL(origin).host
  const { browserContextId } = await cdp.send<{ browserContextId: string }>(
    'Target.createBrowserContext',
    {
      disposeOnDetach: true,
    },
  )
  const requests = new Map<string, Request>()
  let blocked = 0
  let session = ''
  let loaded = false
  let navigationError: string | undefined
  let base: number | undefined
  const stop = cdp.on((message) => {
    if (message.sessionId !== session || !message.method) return
    const p: Params = Object.assign(Object.create(null) as Params, message.params)
    if (message.method === 'Fetch.requestPaused') {
      const url = URL.parse(p.request.url)
      const allowed = url?.protocol === 'https:' && url.host === host
      if (!allowed) blocked++
      void cdp
        .send(
          allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
          allowed
            ? { requestId: p.requestId }
            : { requestId: p.requestId, errorReason: 'BlockedByClient' },
          session,
        )
        .catch(() => undefined)
    } else if (message.method === 'Network.requestWillBeSent') {
      const request = p.request
      const type = kinds[p.type] ?? 'other'
      const known = requests.get(p.requestId)
      // A redirect reuses the request id. Keep its start, take the new address.
      if (known) known.url = request.url
      else
        requests.set(p.requestId, {
          url: request.url,
          type,
          start: p.timestamp,
          bytes: 0,
          document: type === 'document' && requests.size === 0,
        })
      if (base === undefined && type === 'document') base = p.timestamp
    } else if (message.method === 'Network.responseReceived') {
      const known = requests.get(p.requestId)
      const response = p.response
      if (known) {
        known.status = response.status
        known.mime = response.mimeType
        known.headers = response.headers
        if (response.protocol) known.protocol = response.protocol
      }
    } else if (
      message.method === 'Network.loadingFinished' ||
      message.method === 'Network.loadingFailed'
    ) {
      const known = requests.get(p.requestId)
      if (known) {
        known.end = p.timestamp
        known.bytes = Math.max(0, Math.round(p.encodedDataLength ?? 0))
      }
    } else if (message.method === 'Page.loadEventFired') loaded = true
  })
  try {
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    })
    ;({ sessionId: session } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    }))
    const send = (method: string, params: object = {}) => cdp.send(method, params, session)
    await Promise.all([
      send('Page.enable'),
      send('Network.enable'),
      send('Performance.enable'),
      send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }),
      send('Network.setCacheDisabled', { cacheDisabled: true }),
      send('Network.setBypassServiceWorker', { bypass: true }),
      send('Emulation.setDeviceMetricsOverride', {
        width: 412,
        height: 823,
        deviceScaleFactor: 1.75,
        mobile: true,
      }),
      send('Emulation.setTouchEmulationEnabled', { enabled: true }),
      send('Emulation.setUserAgentOverride', { userAgent: agent }),
      send('Emulation.setCPUThrottlingRate', { rate: 4 }),
      send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 562.5,
        downloadThroughput: (1474.56 * 1024) / 8,
        uploadThroughput: (675 * 1024) / 8,
      }),
      send('Page.addScriptToEvaluateOnNewDocument', { source: observer }),
    ])
    const before = await send('Performance.getMetrics')
    const evaluate = async <T>(expression: string) => {
      const { result, exceptionDetails } = await cdp.send<{
        result: { value?: T }
        exceptionDetails?: unknown
      }>('Runtime.evaluate', { expression, returnByValue: true }, session)
      if (exceptionDetails || result.value === undefined) throw new Error('Lab evaluation failed')
      return result.value
    }
    const navigation = await send('Page.navigate', { url: origin + path })
    navigationError = navigation.errorText as string | undefined
    if (navigationError) return { state: 'failed', reason: blocked ? 'blocked' : 'navigation' }
    while (!loaded) {
      if (deadline.aborted)
        return { state: 'failed', reason: signal.aborted ? 'interrupted' : 'timeout' }
      await delay(100)
    }
    const document = [...requests.values()].find((r) => r.document)
    if (!document?.status || document.status >= 400) return { state: 'failed', reason: 'status' }
    // Wait for TTI: five quiet seconds after FCP, or the time limit.
    let state: { now: number; fcp: number | null; long: [number, number][] }
    let tti: number | undefined
    const intervals = () => {
      const zero = base ?? 0
      return [...requests.values()].map((r): [number, number] => [
        (r.start - zero) * 1000,
        r.end === undefined ? Infinity : (r.end - zero) * 1000,
      ])
    }
    for (;;) {
      state = await evaluate<typeof state>(
        `({ now: performance.now(), fcp: __cfLab.fcp, long: __cfLab.long })`,
      )
      if (state.fcp !== null) tti = rules.interactiveAt(state.fcp, state.long, intervals(), state.now)
      if (tti !== undefined || deadline.aborted) break
      await delay(500)
    }
    if (signal.aborted) return { state: 'failed', reason: 'interrupted' }
    const collected = await evaluate<Collected>(collectScript)
    const after = await send('Performance.getMetrics')
    const metric = (list: Record<string, unknown>, name: string) =>
      (list.metrics as { name: string; value: number }[]).find((m) => m.name === name)?.value ?? 0
    const busy = (name: string) => clampMs((metric(after, name) - metric(before, name)) * 1000)
    const lab = collected.lab
    const fcp = round(lab.fcp)
    const end = tti ?? collected.now
    const tbt = lab.fcp === null ? 0 : rules.blockingTime(lab.long, lab.fcp, end)
    const cls = rules.cumulativeShift(lab.shifts)
    const lcp = round(lab.lcp?.t)
    const ttfb = round(collected.nav?.ttfb)
    const transfer = {
      total: 0,
      document: 0,
      script: 0,
      stylesheet: 0,
      image: 0,
      font: 0,
      media: 0,
      fetch: 0,
      other: 0,
    }
    for (const r of requests.values()) {
      transfer[r.type] += r.bytes
      transfer.total += r.bytes
    }
    let lcpPhases: LabMeasurement['lcpPhases'] = null
    if (lab.lcp && ttfb !== null) {
      const resource = lab.lcp.url ? collected.resources.find((r) => r[0] === lab.lcp?.url) : undefined
      const loadStart = resource ? Math.max(ttfb, resource[3]) : ttfb
      const loadEnd = resource ? Math.max(loadStart, resource[4]) : ttfb
      lcpPhases = {
        ttfb: clampMs(ttfb),
        loadDelay: clampMs(loadStart - ttfb),
        loadDuration: clampMs(loadEnd - loadStart),
        renderDelay: clampMs(lab.lcp.t - loadEnd),
      }
    }
    const result: LabMeasurement = {
      state: 'measured',
      measuredAt: Date.now(),
      score: rules.labScore({ fcp, lcp, tbt, cls }),
      ttfb,
      fcp,
      lcp,
      cls,
      tbt,
      tti: tti === undefined ? null : clampMs(tti),
      domContentLoaded: round(collected.nav?.dcl),
      load: round(collected.nav?.load),
      mainThread: {
        total: busy('TaskDuration'),
        script: busy('ScriptDuration'),
        layout: busy('LayoutDuration'),
        style: busy('RecalcStyleDuration'),
      },
      longTasks: Math.min(32767, lab.long.length),
      domElements: Math.min(10_000_000, collected.dom),
      requests: Math.min(32767, requests.size),
      blocked: Math.min(32767, blocked),
      transfer,
      document: {
        status: document.status,
        transfer: document.bytes,
        html: Math.max(0, Math.round(collected.nav?.html ?? 0)),
        encoding: header(document.headers, 'content-encoding')?.slice(0, 40) ?? null,
        cacheControl: header(document.headers, 'cache-control')?.slice(0, 200) ?? null,
        protocol: document.protocol?.slice(0, 20) ?? null,
      },
      lcpElement: lab.lcp?.tag
        ? { tag: lab.lcp.tag.slice(0, 20), path: lab.lcp.url ? labPath(lab.lcp.url, origin) : null }
        : null,
      lcpPhases,
      diagnostics: diagnose(origin, [...requests.values()], collected),
    }
    return LabResult.parse(result)
  } catch {
    return {
      state: 'failed',
      reason: signal.aborted ? 'interrupted' : deadline.aborted ? 'timeout' : 'unavailable',
    }
  } finally {
    stop()
    await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined)
  }
}

export type LabRun = {
  browser: string | null
  state: Exclude<LabState, 'pending' | 'queued' | 'running' | 'disabled'>
  pages: [string, LabResult][]
}
// Measures the paths one after another in fresh contexts of one browser. A failure
// is stored as "not measured" for that page and never fails the crawl.
export async function measureLab(
  origin: string,
  paths: readonly string[],
  signal: AbortSignal,
  options: {
    executable: string
    timeout?: number
    resolve?: Resolve
    contact?: string | undefined
    // Receives each page result at once, so progress is visible while measuring.
    onPage?: ((path: string, result: LabResult) => Promise<unknown>) | undefined
  },
): Promise<LabRun> {
  const failAll = (reason: LabFailure): LabRun => ({
    browser: null,
    state: reason === 'interrupted' ? 'interrupted' : 'failed',
    pages: paths.map((path) => [path, { state: 'failed', reason }]),
  })
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.port) return failAll('blocked')
  let address: string
  try {
    address = selectPublicAddress(
      [],
      await (options.resolve ?? systemResolver())(
        url.hostname,
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      ),
    )
  } catch {
    return failAll(signal.aborted ? 'interrupted' : 'blocked')
  }
  const profile = await mkdtemp(join(tmpdir(), 'cf-lab-'))
  const child = spawn(
    options.executable,
    [
      '--headless=new',
      '--remote-debugging-pipe',
      '--user-data-dir=' + profile,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-sync',
      '--disable-breakpad',
      '--mute-audio',
      '--disable-features=DnsOverHttps,Translate,OptimizationHints,MediaRouter,AutofillServerCommunication',
      '--force-webrtc-ip-handling-policy',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--host-resolver-rules=MAP ' + url.hostname + ' ' + address + ', MAP * ~NOTFOUND',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true },
  )
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.once('error', () => undefined)
  try {
    const cdp = pipe(child.stdio[3] as Writable, child.stdio[4] as Readable)
    const version = await Promise.race([
      cdp.send<{ product: string; userAgent: string }>('Browser.getVersion'),
      delay(20_000, undefined, { signal }).then(() => {
        throw new Error('Lab browser did not start')
      }),
    ])
    const agent =
      'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
      (version.product.split('/')[1] ?? '0') +
      ' Mobile Safari/537.36 CrawlFoundry/0.1 (' +
      (options.contact ? '+mailto:' + options.contact : 'owner-initiated site audit') +
      ')'
    const pages: [string, LabResult][] = []
    const deadline = Date.now() + labRunPerPage * paths.length
    let cut = false
    for (const path of paths) {
      cut ||= Date.now() >= deadline
      const result =
        signal.aborted || cut
          ? ({ state: 'failed', reason: 'interrupted' } as const)
          : await measurePage(cdp, url.origin, path, options.timeout ?? labTimeout(), signal, agent)
      pages.push([path, result])
      await options.onPage?.(path, result)?.catch(() => undefined)
    }
    await cdp.send('Browser.close').catch(() => undefined)
    const measured = pages.filter(([, r]) => r.state === 'measured').length
    return {
      browser: version.product.slice(0, 80),
      state: signal.aborted
        ? 'interrupted'
        : measured === pages.length && !cut
          ? 'measured'
          : measured
            ? 'partial'
            : 'failed',
      pages,
    }
  } catch {
    return failAll(signal.aborted ? 'interrupted' : 'unavailable')
  } finally {
    if (child.exitCode === null) child.kill()
    await Promise.race([exited, delay(5000)])
    await rm(profile, { recursive: true, force: true, maxRetries: 4 }).catch(() => undefined)
  }
}

// Resource counts of the pages a run fetched, kept per effect until the worker
// stores them after publication. A run that never publishes is dropped later.
type Capture = { origin: string; at: number; pages: Map<string, PageResources> }
const captures = new Map<string, Capture>()
// measure returns the counts in column order for the crawl journal. restore
// takes them back for a page a continued run replays from that journal.
const counts = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length === 11 &&
  value.every((n) => Number.isInteger(n) && n >= 0 && n <= 32767)
export function capturePerformance(effectId: string, origin: string) {
  for (const [key, old] of captures) if (Date.now() - old.at > 6 * 3_600_000) captures.delete(key)
  const capture: Capture = { origin, at: Date.now(), pages: new Map() }
  captures.set(effectId, capture)
  return {
    measure: (path: string, html: string) => {
      const found = rules.pageResources(html, capture.origin)
      capture.pages.set(path, found)
      return auditPerformance.counts(found)
    },
    restore: (path: string, resources: unknown) => {
      if (counts(resources)) capture.pages.set(path, auditPerformance.resources(resources))
    },
  }
}
export function dropPerformance(effectId: string) {
  captures.delete(effectId)
}

// One lab run at a time per worker. Each holds one Chromium.
let queue: Promise<void> = Promise.resolve()
const running = new Set<Promise<void>>()
export const labsIdle = () => Promise.allSettled([...running])

// Called after processAudit. Stores the counts of the published run once, then
// measures its sample in the background. Errors never reach the crawl.
export async function storePerformance(
  db: Database,
  operationId: OperationId,
  signal: AbortSignal,
  onError: (error: unknown) => void,
) {
  for (const [effectId, capture] of captures) {
    const executable = labBrowser()
    const result = await auditPerformance.store(db, operationId, effectId, {
      lab: !!executable,
      pages: [...capture.pages].map(([path, counts]) => [path, ...auditPerformance.counts(counts)]),
    })
    if (result === undefined) continue
    captures.delete(effectId)
    if (!result?.stored || !executable) return
    const sample = rules.labSample([...capture.pages.keys()], result.pages)
    const task = (queue = queue
      .then(async () => {
        // A newer run of the same website may have superseded this one while it waited.
        const reused = await auditPerformance.startLab(db, operationId, effectId, sample)
        if (!reused) return
        const missing = sample.filter((path) => !reused.includes(path))
        const lab = missing.length
          ? await measureLab(capture.origin, missing, signal, {
              executable,
              contact: process.env.CF_CRAWL_CONTACT,
              onPage: (path, page) =>
                auditPerformance.storeLabPage(db, operationId, effectId, path, page),
            })
          : { browser: null, state: 'measured' as const, pages: [] }
        await auditPerformance.storeLab(db, operationId, effectId, lab)
      })
      .catch(onError))
    running.add(task)
    void task.finally(() => running.delete(task)).catch(() => undefined)
    return
  }
}
