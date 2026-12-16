import { z } from 'zod'
import { ContentSecurityPolicies, PagePath, PublicHttpsOrigin } from './fetch.ts'

// Only public website bytes cross the render boundary. No task, tenant or auth identifiers.
export const scriptLimit = 4
export const renderTimeoutMs = 15_000
export const documentBytes = 512 * 1024
export const inputBytes = (scriptLimit + 1) * documentBytes * 6 + 128 * 1024
export const outputBytes = documentBytes * 6 + 1024
const body = z
  .string()
  .max(documentBytes)
  .refine((value) => new TextEncoder().encode(value).length <= documentBytes)
export const RenderInput = z.strictObject({
  origin: PublicHttpsOrigin,
  path: PagePath,
  html: body,
  csp: ContentSecurityPolicies.optional(),
  scripts: z
    .array(z.strictObject({ path: PagePath.refine((path) => /\.m?js$/i.test(path)), source: body }))
    .max(scriptLimit)
    .refine((items) => new Set(items.map((item) => item.path)).size === items.length),
})
export type RenderInput = z.infer<typeof RenderInput>
export const RenderFailure = z.enum(['unavailable', 'timeout', 'unsupported', 'oversize', 'script'])
export type RenderFailure = z.infer<typeof RenderFailure>
export const RenderResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), html: body }),
  z.strictObject({ ok: z.literal(false), reason: RenderFailure }),
])
export type RenderResult = z.infer<typeof RenderResult>
export type Renderer = {
  ready(signal: AbortSignal): Promise<boolean>
  render(input: RenderInput, signal: AbortSignal): Promise<RenderResult>
}
export const renderSocket = '/srv/crawl/render/render.sock'
