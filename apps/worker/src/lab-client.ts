import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import {
  labBusyMs,
  type LabClient,
  LabMeasureInput,
  LabMeasureOutput,
  labOutputBytes,
  labQueueWaitMs,
  labRunPerPage,
  labSecretPattern,
  labTimeoutBounds,
  labUrls,
} from '@crawlfoundry/contracts/lab'
import {
  desktopLabProfile,
  type DesktopLabState,
  type LabFailure,
  type LabResult,
  type LabState,
} from '@crawlfoundry/contracts/audit-performance'
import { boundedText } from './gateway/http.ts'

type Reply =
  | { status: 200; output: LabMeasureOutput }
  | { status: 'busy'; retryAfter: number; unhealthy: boolean }
  | { status: 'down' }
  | { status: 'invalid' }

function parseRetryAfter(value: string | string[] | undefined, fallback: number) {
  const raw = Array.isArray(value) ? value[0] : value
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(Math.ceil(parsed), 60) : fallback
}

function requestConfig(
  baseUrl: string,
  path: string,
  method: 'GET' | 'POST',
  secret: string,
  signal: AbortSignal,
  body?: string,
) {
  const target = new URL(path, baseUrl)
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest
  return {
    send,
    options: {
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname,
      method,
      agent: false as const,
      headers: {
        authorization: 'Bearer ' + secret,
        ...(body !== undefined && {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        }),
      },
      signal,
    },
  }
}

function checkHealth(baseUrl: string, secret: string, signal: AbortSignal, timeoutMs: number) {
  return new Promise<boolean>((resolve) => {
    const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    const { send, options } = requestConfig(baseUrl, '/health', 'GET', secret, checkSignal)
    const req = send(options, (res) => {
      res.resume()
      resolve(res.statusCode === 204)
    })
    req.once('error', () => resolve(false))
    req.end()
  })
}

function postMeasure(
  baseUrl: string,
  secret: string,
  body: string,
  signal: AbortSignal,
): Promise<Reply> {
  return new Promise<Reply>((resolve) => {
    const { send, options } = requestConfig(baseUrl, '/measure', 'POST', secret, signal, body)
    const req = send(options, (res) => {
      const json = res.headers['content-type'] === 'application/json'
      if (res.statusCode === 200 && json) {
        boundedText(res, labOutputBytes)
          .then((text) => {
            const value: unknown = JSON.parse(text)
            resolve({ status: 200, output: LabMeasureOutput.parse(value) })
          })
          .catch(() => resolve({ status: 'down' }))
        return
      }
      res.destroy()
      if (res.statusCode === 429) {
        resolve({
          status: 'busy',
          retryAfter: parseRetryAfter(res.headers['retry-after'], 2),
          unhealthy: false,
        })
        return
      }
      if (res.statusCode === 503) {
        resolve({
          status: 'busy',
          retryAfter: parseRetryAfter(res.headers['retry-after'], 5),
          unhealthy: true,
        })
        return
      }
      if ((res.statusCode ?? 0) >= 500) resolve({ status: 'down' })
      else resolve({ status: 'invalid' })
    })
    req.once('error', () => resolve({ status: 'down' }))
    req.end(body)
  })
}

export type LabClientOptions = {
  urls?: readonly string[]
  secret?: string | undefined
  busyMs?: number
  requestTimeoutMs?: number
  healthTimeoutMs?: number
  cooldownMs?: number
}

// HTTP client for zero, one or more lab service instances (CF_LAB_URLS).
// Zero instances keep lab disabled. With one or more instances, measurements are
// distributed round-robin; unavailable instances enter a short cooldown and are
// skipped while 429 responses trigger failover or Retry-After backoff.
export function createLabClient(options: LabClientOptions = {}): LabClient {
  const list =
    options.urls !== undefined ? labUrls(options.urls.join(',')) : labUrls(process.env.CF_LAB_URLS)
  if (list.length === 0) {
    return {
      urls: [],
      ready: () => Promise.resolve(false),
      measure: () =>
        Promise.resolve({ browser: null, result: { state: 'failed', reason: 'unavailable' } }),
    }
  }
  const secret = options.secret ?? process.env.CF_LAB_SECRET ?? ''
  if (!labSecretPattern.test(secret))
    throw new Error('CF_LAB_SECRET is required when CF_LAB_URLS is configured.')

  const busyMs = options.busyMs ?? labBusyMs
  const healthTimeoutMs = options.healthTimeoutMs ?? 1500
  const cooldownMs = options.cooldownMs ?? 10_000
  const unhealthyUntil = new Map<string, number>()
  let cursor = 0

  return {
    urls: list,
    async ready(signal) {
      const checks = list.map((url) => checkHealth(url, secret, signal, healthTimeoutMs))
      return (await Promise.all(checks)).some(Boolean)
    },
    async measure(input, signal) {
      if (signal.aborted) return { browser: null, result: { state: 'failed', reason: 'interrupted' } }
      // A target outside the public contract is refused as blocked, like the former
      // in-worker check. Throwing here would leave the run in the running state.
      const parsed = LabMeasureInput.safeParse(input)
      if (!parsed.success) return { browser: null, result: { state: 'failed', reason: 'blocked' } }
      const payload = parsed.data
      const body = JSON.stringify(payload)
      const first = cursor
      cursor = (cursor + 1) % list.length

      const patienceEnd = Date.now() + busyMs
      const patient = AbortSignal.timeout(busyMs)
      const until = AbortSignal.any([signal, patient])
      const requestTimeoutMs =
        options.requestTimeoutMs ??
        // Queue wait, browser start (up to 20 s inside the page budget) and the
        // service's own 10 s margin before it answers on its side.
        (payload.timeout ?? labTimeoutBounds.standard) + labQueueWaitMs + 20_000

      for (;;) {
        const now = Date.now()
        const rotated = list.map((_, i) => list[(first + i) % list.length] ?? '')
        const healthy = rotated.filter((u) => (unhealthyUntil.get(u) ?? 0) <= now)
        const cooling = rotated.filter((u) => (unhealthyUntil.get(u) ?? 0) > now)
        const order = [...healthy, ...cooling]

        let anyBusy = false
        let wait = 60

        for (const baseUrl of order) {
          if (until.aborted) break
          const attempt = AbortSignal.any([until, AbortSignal.timeout(requestTimeoutMs)])
          const reply = await postMeasure(baseUrl, secret, body, attempt)
          if (reply.status === 200) {
            unhealthyUntil.delete(baseUrl)
            return reply.output
          }
          if (reply.status === 'busy') {
            if (reply.unhealthy) unhealthyUntil.set(baseUrl, Date.now() + cooldownMs)
            anyBusy = true
            wait = Math.min(wait, reply.retryAfter)
            continue
          }
          if (reply.status === 'down') unhealthyUntil.set(baseUrl, Date.now() + cooldownMs)
        }

        if (signal.aborted) return { browser: null, result: { state: 'failed', reason: 'interrupted' } }
        if (!anyBusy) return { browser: null, result: { state: 'failed', reason: 'unavailable' } }
        if (until.aborted || Date.now() + wait * 1000 > patienceEnd)
          return { browser: null, result: { state: 'failed', reason: 'timeout' } }

        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait * 1000)
          until.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              resolve()
            },
            { once: true },
          )
        })
        if (until.aborted)
          return {
            browser: null,
            result: {
              state: 'failed',
              reason: signal.aborted ? 'interrupted' : 'timeout',
            },
          }
      }
    },
  }
}

export type LabRun = {
  browser: string | null
  state: Exclude<LabState, 'pending' | 'queued' | 'running' | 'disabled'>
  pages: [string, LabResult][]
  // Rule set 13. The desktop profile, measured after every mobile page while the run's
  // budget lasts. 'budget': the budget ended before a desktop page could start.
  desktop?: { state: DesktopLabState; pages: [string, LabResult][] }
}

export async function measureLabRun(
  client: LabClient,
  origin: string,
  paths: readonly string[],
  signal: AbortSignal,
  options: {
    timeout?: number
    contact?: string | undefined
    concurrency?: number
    onPage?: ((path: string, result: LabResult) => Promise<unknown>) | undefined
    // Rule set 13. Measure the desktop profile after the mobile pages.
    desktop?: boolean
    onDesktop?: ((path: string, result: LabResult) => Promise<unknown>) | undefined
    now?: () => number
  } = {},
): Promise<LabRun> {
  if (!paths.length) return { browser: null, state: 'measured', pages: [] }
  const failAll = (reason: LabFailure): LabRun => ({
    browser: null,
    state: reason === 'interrupted' ? 'interrupted' : 'failed',
    pages: paths.map((path) => [path, { state: 'failed', reason }]),
  })
  if (client.urls.length === 0) return failAll('unavailable')
  const url = URL.parse(origin)
  if (!url || url.protocol !== 'https:' || url.port) return failAll('blocked')
  const targetOrigin = url.origin
  // The contact only extends the user agent. An unusable value is left out
  // instead of refusing every page.
  const contact = LabMeasureInput.shape.contact.safeParse(options.contact).data

  const pages: [string, LabResult][] = paths.map((path) => [
    path,
    { state: 'failed', reason: 'unavailable' },
  ])
  const now = options.now ?? Date.now
  const deadline = now() + labRunPerPage * paths.length
  const workers = Math.max(1, Math.min(options.concurrency ?? client.urls.length, paths.length, 16))
  let next = 0
  let cut = false
  let browser: string | null = null
  const measure = async (path: string, desktop: boolean): Promise<LabResult> => {
    // A page never fails the run. An unexpected client error counts as unavailable.
    const output = await client
      .measure(
        {
          origin: targetOrigin,
          path,
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          ...(contact !== undefined && { contact }),
          ...(desktop && { profile: desktopLabProfile }),
        },
        signal,
      )
      .catch((): LabMeasureOutput => ({
        browser: null,
        result: { state: 'failed', reason: 'unavailable' },
      }))
    if (!browser && output.browser) browser = output.browser.slice(0, 80)
    return output.result
  }

  async function worker() {
    while (next < paths.length) {
      const index = next++
      const path = paths[index]
      if (path === undefined) return
      cut ||= now() >= deadline
      const result: LabResult =
        signal.aborted || cut ? { state: 'failed', reason: 'interrupted' } : await measure(path, false)
      pages[index] = [path, result]
      await options.onPage?.(path, result)?.catch(() => undefined)
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()))
  const measured = pages.filter(([, r]) => r.state === 'measured').length
  // Rule set 13. Desktop after mobile, for the pages measured on mobile. A desktop page
  // starts only while a whole page still fits the run's budget, so a tight budget
  // leaves desktop out first and never cuts a mobile page.
  let desktop: LabRun['desktop']
  if (options.desktop) {
    const wanted = pages.filter(([, r]) => r.state === 'measured').map(([path]) => path)
    const done: [string, LabResult][] = []
    let index = 0
    const desktopWorker = async () => {
      while (index < wanted.length && !signal.aborted && deadline - now() >= labRunPerPage) {
        const path = wanted[index++]
        if (path === undefined) return
        const result = await measure(path, true)
        done.push([path, result])
        await options.onDesktop?.(path, result)?.catch(() => undefined)
      }
    }
    await Promise.all(Array.from({ length: Math.min(workers, wanted.length) }, () => desktopWorker()))
    const ok = done.filter(([, r]) => r.state === 'measured').length
    desktop = {
      state: !wanted.length
        ? 'none'
        : !done.length
          ? 'budget'
          : ok === wanted.length
            ? 'measured'
            : 'partial',
      pages: done,
    }
  }
  return {
    ...(desktop && { desktop }),
    browser,
    state: signal.aborted
      ? 'interrupted'
      : measured === pages.length && !cut
        ? 'measured'
        : measured
          ? 'partial'
          : 'failed',
    pages,
  }
}
