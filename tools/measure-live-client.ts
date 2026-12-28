// Browser boundary for the isolated load generator only. Each view has its
// own controller, QueryClient, visibility listeners and HTTP event stream.
// Two views intentionally share one real Better Auth session.
import { AsyncLocalStorage } from 'node:async_hooks'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isMainThread } from 'node:worker_threads'
import { Signal } from '@crawlfoundry/contracts/access'
import type { Observation } from './measure-live-stats.ts'
import { expectedSample } from './measure-sample.ts'

const { QueryClient } = createRequire(new URL('../apps/web/package.json', import.meta.url))(
  '@tanstack/react-query',
) as { QueryClient: new (options: object) => Parameters<typeof liveDashboard>[0] }
export type Account = { id: string; cookie: string }
const active = new AsyncLocalStorage<View>()
function context() {
  const view = active.getStore()
  assert.ok(view)
  return view
}
export const http = globalThis.fetch
export const now = () => performance.timeOrigin + performance.now()

// The server sends one JSON data line per SSE frame. Exercise the real
// streaming response, including UTF-8 / frame splits across TCP packets.
class Stream {
  static readonly CLOSED = 2
  readonly view = context()
  abort = new AbortController()
  readyState = 0
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onerror?: () => void
  received = 0
  constructor(path: string) {
    assert.equal(path, '/api/v1/events')
    this.view.stream = this
    this.connect()
  }
  connect() {
    this.abort = new AbortController()
    const signal = this.abort.signal
    active.run(this.view, () => {
      this.read(signal).catch((error: unknown) => {
        if (!signal.aborted) this.view.fail(error)
      })
    })
  }
  async read(signal: AbortSignal) {
    const view = this.view
    const response = await http(view.origin + '/api/v1/events', {
      headers: { cookie: view.account.cookie, accept: 'text/event-stream' },
      redirect: 'error',
      signal,
    })
    if (signal.aborted) return
    assert.equal(response.status, 200)
    assert.ok(response.body && response.headers.get('content-type')?.startsWith('text/event-stream'))
    this.readyState = 1
    this.onopen?.()
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!signal.aborted) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let end: number
      while (!signal.aborted && (end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trimEnd()
        buffer = buffer.slice(end + 1)
        if (!line) continue
        assert.ok(line.startsWith('data:'))
        const data = line.slice(5).trimStart()
        this.received++
        view.frames++
        const received = now()
        const message = Signal.parse(JSON.parse(data))
        if (message.type === 'revision') {
          const revision = message.versions.find((item) => item.workspaceId === view.target)?.revision
          if (revision !== undefined && !view.signals.has(revision)) view.signals.set(revision, received)
          if (view.lose) {
            view.dropped++
            continue
          }
        }
        this.onmessage?.({ data })
      }
    }
    if (!signal.aborted) throw new Error('Unexpected event stream closure')
  }
  // Simulate CONNECTING during an outage. The controller performs its
  // staggered refresh and real 3–5 second fallback without a timer override.
  interrupt() {
    assert.equal(this.readyState, 1)
    this.abort.abort()
    this.readyState = 0
    this.received = 0
    active.run(this.view, () => this.onerror?.())
  }
  close() {
    this.abort.abort()
    this.readyState = Stream.CLOSED
  }
}

export class View {
  readonly window = Object.assign(new EventTarget(), {
    setInterval,
    setTimeout,
    clearInterval,
    clearTimeout,
  })
  readonly document = Object.assign(new EventTarget(), { hidden: false })
  readonly feed = liveDashboard(
    new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    }),
  )
  readonly account: Account
  readonly origin: string
  readonly target: string
  readonly other: string
  readonly observations = new Map<string, Observation>()
  readonly signals = new Map<number, number>()
  readonly durations: number[] = []
  stream?: Stream
  pending = 0
  frames = 0
  dropped = 0
  lose = false
  denied = false
  private revision = -1
  private stop?: () => void
  hold: Promise<void> | undefined
  held = false
  failure: Error | undefined
  constructor(account: Account, origin: string, target: string, other: string) {
    this.account = account
    this.origin = origin
    this.target = target
    this.other = other
  }
  fail(error: unknown) {
    this.failure ??= error instanceof Error ? error : new Error('Live client failure')
  }
  start() {
    this.stop = active.run(this, () =>
      this.feed.subscribe(() => {
        try {
          this.observe()
        } catch (error) {
          this.fail(error)
        }
      }),
    )
  }
  refresh() {
    active.run(this, this.feed.refresh)
  }
  restart() {
    active.run(this, this.feed.restart)
  }
  close() {
    active.run(this, () => this.stop?.())
  }
  get data() {
    const state = this.feed.getSnapshot()
    return state.phase === 'ready' ? state.data : undefined
  }
  get site() {
    return this.data?.sites.find((item) => item.workspaceId === this.target)
  }
  get ready() {
    const state = this.feed.getSnapshot()
    return (
      state.phase === 'ready' &&
      state.connected &&
      this.pending === 0 &&
      this.stream?.readyState === 1 &&
      this.stream.received > 0
    )
  }
  private observe() {
    const at = now()
    const state = this.feed.getSnapshot()
    if (state.phase === 'error') throw new Error('Dashboard entered error state', { cause: state.error })
    if (state.phase !== 'ready') return
    assert.equal(state.data.identity.subject, this.account.id)
    for (const site of state.data.sites) {
      assert.ok(site.workspaceId === this.target || site.workspaceId === this.other)
      for (const job of site.operations) assert.equal(job.workspaceId, site.workspaceId)
      assert.equal(
        site.operations.find((job) => job.status === 'completed')?.auditId,
        site.latest?.auditId,
      )
      if (site.workspaceId !== this.target) continue
      assert.ok(!this.denied, 'A revoked site reappeared')
      assert.ok(site.revision >= this.revision, 'Dashboard revision regressed')
      this.revision = site.revision
      if (!site.latest) continue
      const audit = site.latest
      assert.equal(audit.workspaceId, this.target)
      assert.ok(audit.revision <= site.revision)
      assert.partialDeepStrictEqual(audit, expectedSample)
      const previous = this.observations.get(audit.auditId)
      if (previous) assert.equal(previous.revision, audit.revision)
      else this.observations.set(audit.auditId, { at, audit: audit.auditId, revision: audit.revision })
    }
  }
  async dashboard(init?: RequestInit) {
    const start = now()
    this.pending++
    try {
      const headers = new Headers(init?.headers)
      headers.set('cookie', this.account.cookie)
      const response = await http(this.origin + '/api/v1/dashboard', {
        ...init,
        headers,
        redirect: 'error',
      })
      const body = await response.arrayBuffer()
      this.durations.push(now() - start)
      if (this.hold && !this.held) {
        assert.equal(response.status, 200)
        const wait = this.hold
        this.held = true
        await wait
      }
      return new Response(body, { status: response.status, headers: response.headers })
    } finally {
      this.pending--
    }
  }
}

// No browser globals or HTTP interception in the app, worker or test runner.
// The scope propagates to all timers, SSE handlers and async query callbacks.
function installClients() {
  assert.equal(isMainThread, false)
  Object.defineProperties(globalThis, {
    document: { get: () => active.getStore()?.document ?? { querySelector: () => null } },
    window: { get: () => active.getStore()?.window },
    // Each simulated page starts with no saved language preference.
    localStorage: { value: { getItem: () => null }, configurable: true },
    EventSource: { value: Stream },
    fetch: {
      value: (path: string, init?: RequestInit) => {
        assert.equal(path, '/api/v1/dashboard')
        return context().dashboard(init)
      },
    },
  })
}

installClients()
const { liveDashboard } = await import('../apps/web/src/live.ts')
