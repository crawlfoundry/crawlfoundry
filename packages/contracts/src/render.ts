import { z } from 'zod'
import { ContentSecurityPolicies, CrawlPath, PagePath, PublicHttpsOrigin } from './fetch.ts'

// Only public website bytes cross the render boundary. No task, tenant or auth identifiers.
export const scriptLimit = 4
export const renderTimeoutMs = 15_000
// After DOMContentLoaded a page counts as settled once the DOM stayed quiet for
// renderQuietMs and no replayed request is open. At the soft deadline the current
// DOM is returned with settled 'deadline'. renderTimeoutMs stays the hard limit.
export const renderQuietMs = 250
export const renderSoftDeadlineMs = 3000
// The longest time a page may wait in the renderer queue before it answers 429.
export const renderQueueWaitMs = 30_000
export const documentBytes = 512 * 1024
export const inputBytes = (scriptLimit + 1) * documentBytes * 6 + 128 * 1024
export const outputBytes = documentBytes * 6 + 128 * 1024
const body = z
  .string()
  .max(documentBytes)
  .refine((value) => new TextEncoder().encode(value).length <= documentBytes)
const Sha256 = z.string().regex(/^[a-f0-9]{64}$/)
// A random value per run that partitions the renderer's script cache. It names no
// organization, workspace or task, and two runs never share cached scripts.
export const RenderScope = z.string().regex(/^[A-Za-z0-9_-]{22,64}$/)
// A script is sent with its source, or only as the hash of a source sent earlier
// in the same scope. A hash with a source is checked and cached by the renderer.
const RenderScript = z
  .strictObject({
    path: PagePath.refine((path) => /\.m?js$/i.test(path)),
    source: body.optional(),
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
    scripts: z
      .array(RenderScript)
      .max(scriptLimit)
      .refine((items) => new Set(items.map((item) => item.path)).size === items.length),
  })
  .refine((input) => input.scope !== undefined || input.scripts.every((s) => s.source !== undefined))
export type RenderInput = z.infer<typeof RenderInput>
// HTTP 409 of POST /render: these hashes are not cached in the scope. Send them again with source.
export const RenderMissing = z.strictObject({ missing: z.array(Sha256).min(1).max(scriptLimit) })
export const RenderFailure = z.enum(['unavailable', 'timeout', 'unsupported', 'oversize', 'script'])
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
export type Renderer = {
  ready(signal: AbortSignal): Promise<boolean>
  render(input: RenderInput, signal: AbortSignal): Promise<RenderResult>
}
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
