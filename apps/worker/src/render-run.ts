import { randomBytes } from 'node:crypto'
import type { FetchPage, Fetched, Permit } from '@crawlfoundry/contracts/fetch'
import {
  type Renderer,
  type RenderFailure,
  type RenderInput,
  RenderResult,
} from '@crawlfoundry/contracts/render'
import { collect, scriptPaths, type Discovery } from '@crawlfoundry/core/worker'

// Pages handed to the renderer at the same time by one run. The renderer still
// limits each run to its own share of tabs and serves runs in turn.
export function renderParallel(value = process.env.CF_RENDER_PARALLEL) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 1 && n <= 16 ? n : 4
}

// One crawl and one page budget. Reuse the original documents if the optional
// service fails, never a mix of DOM and HTML presented as one measurement.
export async function collectRendered(
  origin: string,
  run: string,
  limit: number,
  fetch: FetchPage,
  signal: AbortSignal,
  canFetch: Permit,
  renderer?: Renderer,
  discovery?: Discovery,
) {
  const docs = new Map<string, Fetched>()
  // Each script is fetched once per run, also when parallel pages need it at once.
  const assets = new Map<string, Promise<Fetched>>()
  // A random scope per run keeps the renderer's script cache apart from every other run.
  const scope = randomBytes(18).toString('base64url')
  let requests = 0
  const html: FetchPage = async (job, signal) => {
    const cached = docs.get(job.path)
    if (cached) return cached
    if (requests >= limit) return { ok: false, reason: 'unsupported' }
    requests++
    const reply = await fetch(job, signal)
    docs.set(job.path, reply)
    if (reply.ok && reply.path !== job.path) docs.set(reply.path, reply)
    return reply
  }
  let failure: RenderFailure | undefined
  const stop = (reason: RenderFailure) => {
    failure = reason
    return { ok: false, reason: 'interrupted' } as const
  }
  const denied = { ok: false, reason: 'denied' } as const
  // Up to 30 seconds per page for the renderer and its script requests, as in auditRunBudget().
  const budget = AbortSignal.any([signal, AbortSignal.timeout(25_000 + 30_000 * limit)])
  let ready = false
  const dom: FetchPage = async (job, signal) => {
    const reply = await html(job, signal)
    if (!reply.ok || reply.status !== 200) return reply
    signal.throwIfAborted()
    if (!renderer) return stop('unavailable')
    if (!ready) {
      ready = await renderer.ready(budget).catch(() => false)
      if (!ready) return stop('unavailable')
    }
    let paths
    try {
      paths = scriptPaths(reply.html, origin, reply.path)
    } catch {
      return stop('oversize')
    }
    if (!paths) return stop('unsupported')
    const scripts: RenderInput['scripts'] = []
    for (const path of paths) {
      if (budget.aborted) return stop('timeout')
      let pending = assets.get(path)
      if (!pending) {
        pending = fetch({ origin, run, path, resource: 'script' }, budget)
        assets.set(path, pending)
      }
      const file = await pending
      signal.throwIfAborted()
      if (!file.ok || file.status !== 200 || file.path !== path || file.redirects !== 0) {
        if (!(await canFetch())) return denied
        return stop(
          budget.aborted
            ? 'timeout'
            : !file.ok && file.reason === 'oversize'
              ? 'oversize'
              : 'unsupported',
        )
      }
      scripts.push({ path, source: file.html })
    }
    if (!(await canFetch())) return denied
    signal.throwIfAborted()
    if (budget.aborted) return stop('timeout')
    try {
      const result = RenderResult.parse(
        await renderer.render(
          {
            origin,
            path: reply.path,
            html: reply.html,
            csp: reply.csp,
            scope,
            scripts,
          },
          budget,
        ),
      )
      if (!result.ok) return stop(result.reason)
      if (!result.html.trim()) return stop('unsupported')
      if (budget.aborted) return stop('timeout')
      if (!(await canFetch())) return denied
      return { ...reply, html: result.html }
    } catch {
      return stop(budget.aborted ? 'timeout' : 'unavailable')
    }
  }
  const result = await collect(origin, run, limit, dom, signal, {
    ...discovery,
    parallel: renderParallel(),
  })
  signal.throwIfAborted()
  if (!failure) {
    if (!result.ok && result.reason !== 'oversize') return result
    if (result.ok && result.details.pages.some((p) => p.facts)) {
      result.details.rendering = 'rendered'
      return result
    }
    failure = result.ok ? 'unsupported' : 'oversize'
  }
  if (!(await canFetch())) return denied
  const fallback = await collect(origin, run, limit, html, signal, discovery)
  if (!fallback.ok) return fallback
  fallback.details.rendering = 'fallback'
  for (const page of fallback.details.pages) if (page.facts) page.facts.renderFailure = failure
  return { ...fallback, coverage: 'partial' as const }
}
