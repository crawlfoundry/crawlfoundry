import { z } from 'zod'
import { reasonEnum } from './errors.ts'
import {
  ContentSecurityPolicies,
  CrawlPath,
  ownedPageLimit,
  PublicHttpsOrigin,
  pathOnly,
} from './fetch.ts'

// Only public website bytes cross the render boundary. No task, tenant or auth identifiers.
// Same-site scripts per page: the explicit ones of the document and the chunks a page
// loaded in an earlier render of the run. A Next.js or Nuxt page needs 10 to 30.
export const scriptLimit = 48
export const renderTimeoutMs = 15_000
// After DOMContentLoaded a page counts as settled once the DOM stayed quiet for
// renderQuietMs and no replayed request is open. At the soft deadline the current
// DOM is returned with settled 'deadline'. renderTimeoutMs stays the hard limit.
export const renderQuietMs = 250
export const renderSoftDeadlineMs = 3000
// The longest time a page may wait in the renderer queue before it answers 429.
export const renderQueueWaitMs = 30_000
export const documentBytes = 512 * 1024
// One script and all scripts of one page. Googlebot reads up to 2 MB of a resource.
export const scriptBytes = 2 * 1024 * 1024
export const pageScriptBytes = 8 * 1024 * 1024
// JSON escaping of ordinary source stays far below a factor of two. A larger message
// is refused by the client as oversize before it is sent.
export const inputBytes = (documentBytes + pageScriptBytes) * 2 + 128 * 1024
export const outputBytes = documentBytes * 6 + 128 * 1024
const sized = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((value) => new TextEncoder().encode(value).length <= limit)
const body = sized(documentBytes)
// A same-site script, optionally with its normalized query such as ?dpl=… or ?v=3.
export const ScriptPath = CrawlPath.refine((path) => /\.m?js$/i.test(pathOnly(path)))
const Sha256 = z.string().regex(/^[a-f0-9]{64}$/)
// A random value per run that partitions the renderer's script cache. It names no
// organization, workspace or task, and two runs never share cached scripts.
export const RenderScope = z.string().regex(/^[A-Za-z0-9_-]{22,64}$/)
// A script is sent with its source, or only as the hash of a source sent earlier
// in the same scope. A hash with a source is checked and cached by the renderer.
const RenderScript = z
  .strictObject({
    path: ScriptPath,
    source: sized(scriptBytes).optional(),
    sha256: Sha256.optional(),
  })
  .refine((item) => item.source !== undefined || item.sha256 !== undefined)
export const RenderInput = z
  .strictObject({
    origin: PublicHttpsOrigin,
    path: CrawlPath,
    html: body,
    csp: ContentSecurityPolicies.optional(),
    scope: RenderScope.optional(),
    // Rule set 13. The viewport the page renders in: mobile (absent) as Google indexes
    // it, desktop for the desktop version of a template whose versions differ.
    device: z.literal('desktop').optional(),
    scripts: z
      .array(RenderScript)
      .max(scriptLimit)
      .refine((items) => new Set(items.map((item) => item.path)).size === items.length),
  })
  .refine((input) => input.scope !== undefined || input.scripts.every((s) => s.source !== undefined))
  .refine(
    (input) =>
      input.scripts.reduce((sum, s) => sum + (s.source ? s.source.length : 0), 0) <= pageScriptBytes,
  )
export type RenderInput = z.infer<typeof RenderInput>
// HTTP 409 of POST /render: these hashes are not cached in the scope. Send them again with source.
export const RenderMissing = z.strictObject({ missing: z.array(Sha256).min(1).max(scriptLimit) })
export const renderFailureFamily = {
  unavailable: 'transient',
  timeout: 'site',
  unsupported: 'site',
  oversize: 'site',
  script: 'site',
} as const
export const RenderFailure = reasonEnum(renderFailureFamily)
export type RenderFailure = z.infer<typeof RenderFailure>

// Bounded diagnostics of one render. Texts are cut, lists capped and addresses reduced
// to origin and path, so a page can never make the renderer return unbounded data.
export const diagnosticLimit = { console: 20, errors: 10, requests: 20, text: 300 } as const
const Text = z.string().max(diagnosticLimit.text)
const Count = z.number().int().nonnegative().max(1_000_000)
export const RenderDiagnostics = z.strictObject({
  // Navigation start until DOMContentLoaded, then DOMContentLoaded until the DOM snapshot.
  responseMs: z.number().int().nonnegative().max(600_000),
  renderMs: z.number().int().nonnegative().max(600_000),
  console: z
    .array(
      z.strictObject({
        level: z.enum(['error', 'warning']),
        text: Text,
        // A known framework hydration message (React, Vue, Nuxt, Next).
        hydration: z.boolean().optional(),
      }),
    )
    .max(diagnosticLimit.console),
  errors: z.array(Text).max(diagnosticLimit.errors),
  // Requests the replay did not serve. 'absent' was not supplied, 'policy' was refused by
  // the content security policy or an integrity check, 'limit' exceeded the request budget.
  requests: z
    .array(
      z.strictObject({
        url: Text,
        type: z.string().max(32),
        reason: z.enum(['absent', 'policy', 'limit']),
      }),
    )
    .max(diagnosticLimit.requests),
  // Totals before the caps above.
  counts: z.strictObject({ console: Count, errors: Count, requests: Count }),
  // Where script, a refresh, history or a popup moved away from the page.
  redirect: z.strictObject({ to: Text, by: z.enum(['navigation', 'history', 'popup']) }).optional(),
  // Same-site scripts the page requested that the replay did not have, such as chunks
  // loaded at runtime. The worker may fetch them through the gateway and render again.
  wanted: z.array(ScriptPath).max(diagnosticLimit.requests).optional(),
})
export type RenderDiagnostics = z.infer<typeof RenderDiagnostics>
export const RenderResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    html: body,
    // 'quiet' when the page settled, 'deadline' when the soft deadline returned the current DOM.
    settled: z.enum(['quiet', 'deadline']).optional(),
    diagnostics: RenderDiagnostics.optional(),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: RenderFailure,
    diagnostics: RenderDiagnostics.optional(),
  }),
])
export type RenderResult = z.infer<typeof RenderResult>
// POST /pdf: one finished page of this installation, printed without network and script. It
// carries its styles, fonts and pictures itself. The answer is the PDF.
export const printBytes = 4 * 1024 * 1024
export const pdfBytes = 20 * 1024 * 1024
export type PrintResult = { ok: true; pdf: Uint8Array } | { ok: false; reason: RenderFailure }
// Every instance stayed busy for the caller's patience. Never stored, only a signal to
// take back parallel pages and ask again after retryAfter seconds.
export type RenderBusy = { ok: false; reason: 'busy'; retryAfter: number }
export type Renderer = {
  ready(signal: AbortSignal): Promise<boolean>
  // Without `patience` the client waits up to renderBusyMs for a free tab. With it, a
  // full renderer answers RenderBusy after that many milliseconds.
  render: {
    (input: RenderInput, signal: AbortSignal): Promise<RenderResult>
    (input: RenderInput, signal: AbortSignal, patience: number): Promise<RenderResult | RenderBusy>
  }
}
export type Printer = { print(page: Uint8Array, signal: AbortSignal): Promise<PrintResult> }
export const renderSocket = '/srv/crawl/render/render.sock'
// CF_RENDER_SOCKETS lists the sockets of several renderer instances, separated by commas.
export function renderSockets(value: string | undefined) {
  const list = (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (list.some((s) => !/^(\/srv\/crawl\/render[\w-]*\/[\w-]+\.sock|\\\\\.\\pipe\\[\w.-]+)$/.test(s)))
    throw new Error('CF_RENDER_SOCKETS accepts only local renderer sockets.')
  return list.length ? [...new Set(list)] : [renderSocket]
}

const Total = z.number().int().nonnegative()
// GET /metrics of one renderer instance.
export const RenderMetrics = z.strictObject({
  slots: z.number().int().positive(),
  active: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  scopes: z.number().int().nonnegative(),
  rendered: Total,
  failed: Total,
  rejected: Total,
  perMinute: z.number().nonnegative(),
  restarts: Total,
  browserPages: Total,
  memoryBytes: z.number().int().nonnegative().nullable(),
  memoryLimitBytes: z.number().int().nonnegative().nullable(),
  cache: z.strictObject({ bytes: Total, entries: Total, hits: Total, misses: Total }),
})
export type RenderMetrics = z.infer<typeof RenderMetrics>

// Rule set 11. Rendering inside a site crawl. 'auto' renders samples per template and
// every page of a template whose raw HTML differs from its rendered DOM, 'all' every
// page up to the page limit, 'off' none. Jobs store only 'all' and 'off'.
export const RenderMode = z.enum(['auto', 'all', 'off'])
export type RenderMode = z.infer<typeof RenderMode>
export const RenderReason = z.enum([
  'shell',
  'script_only',
  'noscript',
  'framework',
  'title',
  'robots',
  'canonical',
  'heading',
  'content',
  'links',
  'structured',
  'redirect',
  'control',
  'failed',
  'all',
])
export type RenderReason = z.infer<typeof RenderReason>
// Templates kept with their decision, largest first. With more of them those whose HTML is
// enough give way.
export const renderGroupLimit = 40
const pageCount = z.int().min(0).max(ownedPageLimit)
// One template: pages sharing a path pattern and a markup skeleton. 'render': its
// pages are rendered, 'html': its samples matched the raw HTML, 'failed': its samples
// could not be rendered, 'open': the budget ended before a decision.
export const RenderGroup = z.strictObject({
  pattern: z
    .string()
    .min(1)
    .max(160)
    .regex(/^\/[^\s?#\\]*$/),
  pages: pageCount.min(1),
  rendered: pageCount,
  failed: pageCount,
  decision: z.enum(['render', 'html', 'failed', 'open']),
  reasons: z.array(RenderReason).max(RenderReason.options.length),
  // A page of a template whose HTML is not enough, since several templates can share a
  // pattern. Absent for older runs.
  example: z.string().min(1).max(200).startsWith('/').optional(),
})
export type RenderGroup = z.infer<typeof RenderGroup>
// The rendering of one run. 'partial' when the time, page or renderer budget ended
// first (`stop`), 'unavailable' when no renderer answered. `pages` counts the HTML
// pages that could be rendered, `skipped` those kept as raw HTML.
export const RenderSummary = z
  .strictObject({
    mode: z.enum(['auto', 'all']),
    state: z.enum(['complete', 'partial', 'unavailable']),
    stop: z.enum(['time', 'pages', 'busy']).optional(),
    pages: pageCount,
    rendered: pageCount,
    failed: pageCount,
    skipped: pageCount,
    groups: pageCount,
    control: pageCount,
    controlHits: pageCount,
    ms: z.int().min(0).max(86_400_000),
    list: z.array(RenderGroup).max(renderGroupLimit),
  })
  .refine(
    (s) =>
      s.rendered + s.failed + s.skipped === s.pages &&
      s.controlHits <= s.control &&
      (s.state === 'partial') === (s.stop !== undefined),
  )
export type RenderSummary = z.infer<typeof RenderSummary>
