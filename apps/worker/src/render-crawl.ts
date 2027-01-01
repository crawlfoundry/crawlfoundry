import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  CrawlData,
  RenderFacts,
  type RenderReason,
  type RenderSummary,
  type RenderWhy,
} from '@crawlfoundry/contracts/evidence'
import { ProofPath, type CrawlScope, type FetchPage, type Fetched } from '@crawlfoundry/contracts/fetch'
import {
  documentBytes,
  pageScriptBytes,
  RenderResult,
  scriptBytes,
  scriptLimit,
  type RenderDiagnostics,
  type RenderInput,
  type Renderer,
} from '@crawlfoundry/contracts/render'
import {
  comparisonView,
  PageBudgetExceeded,
  check,
  compareRender,
  rawSignals,
  RenderPlanner,
  scriptPaths,
} from '@crawlfoundry/core/worker'

type Page = Extract<Fetched, { ok: true }>
// Pages handed to the renderer at the same time by one run. The renderer still
// limits each run to its own share of tabs and serves runs in turn.
export function renderParallel(value = process.env.CF_RENDER_PARALLEL) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 1 && n <= 16 ? n : 4
}
// Rendering time of one site crawl, CF_RENDER_RUN_MINUTES (1 to 240, standard 50).
// Pages beyond it keep their raw HTML and the run is marked as partly rendered.
export function renderRunMs(value = process.env.CF_RENDER_RUN_MINUTES) {
  const n = Number(value)
  return (Number.isSafeInteger(n) && n >= 1 && n <= 240 ? n : 50) * 60_000
}
// A page waits this long for a free tab before the run takes back parallel pages.
const patience = 15_000
// A run whose renderer stayed full this long stops rendering and keeps raw HTML.
const busyLimit = 120_000
// Script sources one run keeps in memory for reuse. Beyond it scripts are fetched per page.
const cacheBytes = 32 * 1024 * 1024
// Raw documents waiting for a tab. The crawl waits beyond either bound.
const queuedPages = 16
const queuedBytes = 32 * 1024 * 1024

export class RenderDenied extends Error {}

// Same-site scripts of one run: each fetched once through the gateway, chunks that
// pages loaded at runtime remembered, robots.txt refusals noted. A failed or refused
// script never fails a page. Without access the run stops.
export function scriptSupply(origin: string, run: string, fetch: FetchPage, signal: AbortSignal) {
  const files = new Map<string, Promise<Fetched>>()
  const chunks = new Map<string, number>()
  let bytes = 0
  const get = (path: string) => {
    const known = files.get(path)
    if (known) return known
    const pending = fetch({ origin, run, path, resource: 'script' }, signal).catch(
      () => ({ ok: false, reason: 'unreachable' }) as const,
    )
    if (bytes < cacheBytes) {
      files.set(path, pending)
      pending
        .then((file) => {
          if (file.ok) bytes += file.html.length
        })
        .catch(() => undefined)
    }
    return pending
  }
  return {
    // Learns the chunks a render asked for, so later pages get them up front.
    learn(paths: readonly string[]) {
      for (const path of paths)
        if (chunks.has(path) || chunks.size < 200) chunks.set(path, (chunks.get(path) ?? 0) + 1)
    },
    async scripts(html: string, path: string, extra: readonly string[] = []) {
      const learned = [...chunks].toSorted((a, b) => b[1] - a[1]).map(([chunk]) => chunk)
      const required = new Set([...scriptPaths(html, origin, path), ...extra])
      const wanted = [...new Set([...required, ...learned])].slice(0, scriptLimit)
      const files = await Promise.all(wanted.map(get))
      const scripts: RenderInput['scripts'] = []
      const blocked: string[] = []
      let total = 0
      for (const [index, file] of files.entries()) {
        const script = wanted[index] ?? ''
        if (!file.ok) {
          if (file.reason === 'denied') throw new RenderDenied()
          if (file.reason === 'robots' && !file.unreadable && required.has(script)) blocked.push(script)
          continue
        }
        const size = Buffer.byteLength(file.html)
        if (file.status !== 200 || file.path !== script || file.redirects !== 0) continue
        if (size > scriptBytes || total + file.html.length > pageScriptBytes) continue
        total += file.html.length
        scripts.push({ path: script, source: file.html })
      }
      const missing = scripts.filter((s) => required.has(s.path)).length < required.size
      return { scripts, blocked, missing }
    },
  }
}

// A counting gate whose width follows the renderer: halved when it is full, widened
// again by one after a series of answers.
class Gate {
  #active = 0
  #streak = 0
  #waiting: (() => void)[] = []
  limit: number
  readonly max: number
  constructor(max: number) {
    this.max = max
    this.limit = max
  }
  async enter() {
    while (this.#active >= this.limit) await new Promise<void>((r) => this.#waiting.push(r))
    this.#active++
  }
  leave() {
    this.#active--
    this.#waiting.shift()?.()
  }
  shrink() {
    this.limit = Math.max(1, Math.floor(this.limit / 2))
    this.#streak = 0
  }
  success() {
    if (++this.#streak < 10 || this.limit >= this.max) return
    this.limit++
    this.#streak = 0
    this.#waiting.shift()?.()
  }
}

class Stop extends Error {
  readonly reason: NonNullable<RenderSummary['stop']>
  constructor(reason: NonNullable<RenderSummary['stop']>) {
    super(reason)
    this.reason = reason
  }
}

function diagnosticsFacts(d: RenderDiagnostics | undefined, blocked: string[]): Partial<RenderFacts> {
  const proof = blocked.filter((path) => ProofPath.safeParse(path).success).slice(0, 4)
  return {
    ...(d && { ms: Math.min(d.responseMs + d.renderMs, 600_000) }),
    ...(d?.counts.errors && { errors: d.counts.errors }),
    ...(hydrationCount(d) && { hydration: hydrationCount(d) }),
    ...(blocked.length && { blocked: blocked.length }),
    ...(proof.length && { blockedPaths: proof }),
    ...(d?.counts.requests && { unserved: d.counts.requests }),
  }
}

const hydrationCount = (d: RenderDiagnostics | undefined) =>
  d?.console.filter((entry) => entry.hydration).length ?? 0

export type RenderCrawlOptions = {
  origin: string
  run: string
  mode: 'auto' | 'all'
  pageLimit: number
  renderer: Renderer
  fetch: FetchPage
  signal: AbortSignal
  scope?: CrawlScope | undefined
  stopAt?: number | undefined
  now?: () => number
  parallel?: number
  budgetMs?: number
}
// Rendering inside a site crawl (rule set 11). page() wraps the crawl's page fetch:
// every page passes unchanged, and the pages the planner picks are rendered in the
// background while the crawl continues. finish() renders the pages of templates
// that turned out to need it, stores the raw against rendered differences on the
// pages and returns the run summary. Page facts keep the raw HTML.
export function renderCrawl(options: RenderCrawlOptions) {
  const { origin, run, renderer, signal } = options
  const now = options.now ?? Date.now
  const started = now()
  const until = Math.min(
    started + (options.budgetMs ?? renderRunMs()),
    options.stopAt === undefined ? Infinity : options.stopAt - 15_000,
  )
  const budget = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, until - started))])
  const planner = new RenderPlanner({ mode: options.mode, seed: run })
  const supply = scriptSupply(origin, run, options.fetch, budget)
  const gate = new Gate(options.parallel ?? renderParallel())
  const scope = randomBytes(18).toString('base64url')
  const results = new Map<string, { facts: RenderFacts; added: string[] }>()
  const pending = new Set<Promise<void>>()
  let queued = 0
  let handed = 0
  let stop: RenderSummary['stop']
  let ready: Promise<boolean> | undefined
  let unavailable = false
  let denied = false
  let busySince: number | undefined
  let renderMs = 0

  const halt = (reason: NonNullable<RenderSummary['stop']>) => {
    stop ??= reason
  }
  async function call(input: RenderInput) {
    for (;;) {
      if (budget.aborted) throw new Stop('time')
      const result = await renderer.render(input, budget, patience)
      if (result.ok === false && result.reason === 'busy') {
        gate.shrink()
        busySince ??= now()
        if (now() - busySince > busyLimit) throw new Stop('busy')
        await sleep(result.retryAfter * 1000, undefined, { signal: budget }).catch(() => undefined)
        continue
      }
      busySince = undefined
      gate.success()
      return RenderResult.parse(result)
    }
  }
  function settledTree(facts: Partial<RenderFacts>) {
    return !facts.blocked && !facts.unserved && !facts.errors && !facts.hydration
  }
  async function render(reply: Page, why: RenderWhy) {
    // The renderer accepts documents up to documentBytes. A larger page keeps its HTML.
    if (Buffer.byteLength(reply.html) > documentBytes)
      return { facts: { why, failure: 'oversize' as const }, reasons: [], added: [], failed: true }
    const known = { robots: reply.robots, scope: options.scope, headLinks: reply.headLinks }
    const raw = comparisonView(reply.html, origin, reply.path, known)
    const first = await supply.scripts(reply.html, reply.path)
    const input = (scripts: RenderInput['scripts']): RenderInput => ({
      origin,
      path: reply.path,
      html: reply.html,
      ...(reply.csp && { csp: reply.csp }),
      scope,
      scripts,
    })
    let result = await call(input(first.scripts))
    // Chunks loaded at runtime: fetch them once through the gateway and render again.
    const initial = result.diagnostics
    const supplied = new Set(first.scripts.map((s) => s.path))
    const wanted = (result.diagnostics?.wanted ?? []).filter((path) => !supplied.has(path))
    let blocked = first.blocked
    let missing = first.missing
    if (wanted.length && result.ok) {
      supply.learn(wanted)
      const second = await supply.scripts(reply.html, reply.path, wanted)
      blocked = [...new Set([...blocked, ...second.blocked])]
      if (
        second.scripts.length > first.scripts.length &&
        second.scripts.some((s) => wanted.includes(s.path))
      ) {
        result = await call(input(second.scripts))
        missing = second.missing
      } else missing = true
    }
    const d = result.diagnostics
    renderMs += (d?.responseMs ?? 0) + (d?.renderMs ?? 0)
    const shared = diagnosticsFacts(d, blocked)
    if (!result.ok && initial && initial !== d) {
      if (!shared.errors && initial.counts.errors) shared.errors = initial.counts.errors
      if (!shared.hydration && hydrationCount(initial)) shared.hydration = hydrationCount(initial)
    }
    // A script, refresh or history redirect is what a search engine follows.
    if (!result.ok && d?.redirect && d.redirect.by !== 'popup')
      return {
        facts: { why, ...shared, redirect: true as const },
        reasons: ['redirect'] as RenderReason[],
        added: [],
      }
    if (!result.ok)
      return { facts: { why, ...shared, failure: result.reason }, reasons: [], added: [], failed: true }
    const after = comparisonView(result.html, origin, reply.path, known)
    const incomplete = missing || !d || result.settled !== 'quiet' || !!d.wanted?.length
    const complete =
      !incomplete && !shared.blocked && !shared.unserved && !shared.errors && !shared.hydration
    const delta = compareRender(raw, after, complete)
    const added = delta.added.filter((path) => ProofPath.safeParse(path).success)
    const facts: RenderFacts = {
      why,
      ...delta.facts,
      ...(result.settled === 'quiet' &&
        settledTree(shared) && {
          rawElements: raw.elements,
          elements: after.elements,
        }),
      ...(added.length && { addedPaths: added.slice(0, 4) }),
      ...shared,
      ...(incomplete && { incomplete: true as const }),
      ...(result.settled === 'deadline' && { deadline: true as const }),
    }
    return { facts, reasons: delta.reasons, added: delta.added }
  }
  function start(reply: Page, why: RenderWhy) {
    const size = reply.html.length
    queued += size
    handed++
    const task = (async () => {
      await gate.enter()
      try {
        if (stop || denied || budget.aborted) {
          planner.cancel(reply.path)
          if (budget.aborted && !signal.aborted) halt('time')
          return
        }
        const outcome = await render(reply, why)
        results.set(reply.path, { facts: outcome.facts, added: outcome.added })
        planner.record(reply.path, { failed: !!outcome.failed, reasons: outcome.reasons })
      } catch (error) {
        planner.cancel(reply.path)
        if (error instanceof RenderDenied) denied = true
        else if (error instanceof Stop) halt(error.reason)
        else if (budget.aborted && !signal.aborted) halt('time')
        else {
          // An unparsable page or a broken answer fails this page only.
          const failure = error instanceof PageBudgetExceeded ? 'oversize' : 'unavailable'
          results.set(reply.path, { facts: { why, failure }, added: [] })
          planner.record(reply.path, { failed: true, reasons: [] })
        }
      } finally {
        gate.leave()
        queued -= size
      }
    })()
    pending.add(task)
    task.finally(() => pending.delete(task)).catch(() => undefined)
  }
  async function admit(reply: Page, why: RenderWhy) {
    if (stop || denied || unavailable) return planner.cancel(reply.path)
    if (handed >= options.pageLimit) {
      planner.cancel(reply.path)
      return halt('pages')
    }
    ready ??= renderer.ready(budget).catch(() => false)
    if (!(await ready)) {
      unavailable = true
      return planner.cancel(reply.path)
    }
    // The crawl waits while too many raw documents wait for a tab.
    while (pending.size >= queuedPages || queued > queuedBytes)
      await Promise.race(pending).catch(() => undefined)
    if (budget.aborted) {
      planner.cancel(reply.path)
      if (!signal.aborted) halt('time')
      return
    }
    start(reply, why)
  }
  const page: FetchPage = async (job, jobSignal, authorize) => {
    const reply = await options.fetch(job, jobSignal, authorize)
    // Pages of further hosts (plan 13a) keep their HTML: rendering samples the run's origin.
    if (job.resource || job.origin !== origin || !reply.ok || reply.status !== 200 || !reply.html)
      return reply
    let signals
    try {
      signals = rawSignals(reply.html)
    } catch {
      return reply
    }
    planner.observe(reply.path, signals)
    const why = planner.want(reply.path, signals)
    if (why) await admit(reply, why)
    return reply
  }
  async function finish(details: CrawlData) {
    await Promise.allSettled([...pending])
    if (denied) throw new RenderDenied()
    // Templates that needed rendering after their pages were crawled, and control
    // pages of templates that closed late. The raw document is fetched once more.
    // Failures keep the raw HTML of the page. A control hit opens another round.
    const tried = new Set<string>()
    for (let round = true; round;) {
      round = false
      for (const path of planner.finish()) {
        if (stop || denied || unavailable) break
        if (budget.aborted) {
          if (!signal.aborted) halt('time')
          break
        }
        if (tried.has(path)) continue
        tried.add(path)
        const why = planner.catchUp(path)
        if (!why) continue
        round = true
        const reply = await options.fetch({ origin, run, path }, budget).catch(() => undefined)
        if (!reply?.ok || reply.status !== 200 || !reply.html || reply.path !== path) {
          planner.cancel(path)
          if (reply && !reply.ok && reply.reason === 'denied') denied = true
          continue
        }
        await admit(reply, why)
      }
      await Promise.allSettled([...pending])
    }
    signal.throwIfAborted()
    if (denied) throw new RenderDenied()
    planner.finish()
    const known = new Set(details.pages.filter((p) => !p.host).map((p) => p.path))
    const pages = details.pages.map((record) => {
      const result = record.host ? undefined : results.get(record.path)
      if (!record.facts || !result) return record
      const unknown = result.added.filter((path) => !known.has(path)).length
      // A value outside the contract drops the comparison of this page, never the run.
      const render = RenderFacts.safeParse({
        ...result.facts,
        ...(unknown && { unknown: Math.min(unknown, 1000) }),
      })
      if (!render.success) return record
      const facts = { ...record.facts, render: render.data }
      return { ...record, facts, issues: check(facts, details.ruleVersion) }
    })
    const summary = planner.summary(stop, renderMs)
    return {
      details: CrawlData.parse({ ...details, pages }),
      summary:
        unavailable && !summary.rendered && !summary.failed
          ? { ...summary, state: 'unavailable' as const, stop: undefined }
          : summary,
    }
  }
  return { page, finish }
}
