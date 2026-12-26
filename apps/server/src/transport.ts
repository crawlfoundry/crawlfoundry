import { randomUUID } from 'node:crypto'
import type { Context, MiddlewareHandler, TypedResponse } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { routePath } from 'hono/route'
import { z } from 'zod'
import {
  FieldIssue,
  Problem,
  errorRules,
  problemBody,
  type ErrorCode,
} from '@crawlfoundry/contracts/errors'
import { imagePreviewBytes, sniffImage, type ImageType } from '@crawlfoundry/contracts/fetch'
import { Fault } from '@crawlfoundry/core'
import { fieldIssues } from './field-issues.ts'
import type { Services } from './services.ts'
import { logContext, logError, logEvent, withLogContext, type LogFields } from '@crawlfoundry/core/log'
import { StorageError } from '@crawlfoundry/database'

export type { FailureStatus } from '@crawlfoundry/contracts/errors'
export function input<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw)
  if (!result.success) throw new Fault('invalid_request')
  return result.data
}
// The same for programs. They learn which field to correct and what it takes, the app marks its
// fields itself.
export function programInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw)
  if (!result.success)
    throw new Fault('invalid_request', { fields: fieldIssues(schema, result.error, raw) })
  return result.data
}
// The first middleware: one ID per request, sent back as X-Request-Id on every
// answer and carried by every log line written while the request runs. The
// server always creates it. A client value is never taken over.
export const requestContext: MiddlewareHandler = async (c, next) => {
  const requestId = randomUUID()
  await withLogContext({ requestId, method: c.req.method }, next)
  try {
    c.res.headers.set('X-Request-Id', requestId)
  } catch {
    // Headers of a passed-through response may be immutable. The body still names the ID.
  }
}
// Account and operator endpoints accept only a session, with no URL parameters.
export function sessionOnly(actor: Services['actor']) {
  return function session(request: Request) {
    if (new URL(request.url).search) throw new Fault('invalid_request')
    if (!request.headers.get('X-Crawl-Session') || request.headers.has('Authorization'))
      throw new Fault('forbidden')
    return actor(request)
  }
}

export function checked<T>(schema: z.ZodType<T>, raw: T): T {
  const value = schema.safeParse(raw)
  if (!value.success) throw new Fault('internal_error')
  return value.data
}
export function respond<T extends object, Status extends 200 | 202>(
  c: Context,
  schema: z.ZodType<T>,
  data: NoInfer<T>,
  status: Status,
) {
  const payload: object = checked(schema, data)
  const response: Response = c.json(payload, status)
  return response as Response & TypedResponse<T, Status, 'json'>
}
// A raster image whose bytes prove its type, with a fixed type and no active content.
// Only the user's browser may keep it, for maxAge seconds.
export function respondImage(c: Context, type: ImageType, bytes: Uint8Array, maxAge: number) {
  if (bytes.byteLength > imagePreviewBytes || sniffImage(bytes) !== type)
    throw new Fault('internal_error')
  const response: Response = c.body(new Uint8Array(bytes), 200, {
    'Content-Type': type,
    'Content-Length': String(bytes.byteLength),
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': `private, max-age=${maxAge}`,
  })
  return response
}
// A streamed download the browser saves and never renders. The file name holds
// only IDs, rule codes and an extension.
export function respondDownload(
  c: Context,
  file: { name: string; type: string; body: AsyncIterable<string | Uint8Array> },
) {
  if (!/^[a-z0-9_.-]{1,120}$/.test(file.name)) throw new Fault('internal_error')
  // Pulls the next parts only when the client reads, so a slow reader holds one batch.
  const parts = file.body[Symbol.asyncIterator]()
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunks: Uint8Array[] = []
      let size = 0
      while (size < 65536) {
        const next = await parts.next()
        if (next.done) {
          if (size) controller.enqueue(Buffer.concat(chunks))
          controller.close()
          return
        }
        const chunk = typeof next.value === 'string' ? encoder.encode(next.value) : next.value
        chunks.push(chunk)
        size += chunk.length
      }
      controller.enqueue(Buffer.concat(chunks))
    },
    async cancel() {
      await parts.return?.()
    },
  })
  const response: Response = c.body(body, 200, {
    'Content-Type': file.type,
    'Content-Disposition': 'attachment; filename="' + file.name + '"',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  })
  return response
}
export function codeFor(error: unknown): ErrorCode {
  if (error instanceof Fault || error instanceof StorageError) return error.code
  if (error instanceof HTTPException && error.status === 400) return 'invalid_request'
  if (error instanceof HTTPException && error.status === 413) return 'too_large'
  return 'internal_error'
}
const rpcId = z.union([z.int(), z.string().max(120)])
const version = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const rpcError = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: rpcId.nullable(),
  error: z.strictObject({
    code: z.int(),
    message: z.string(),
    data: z
      .union([
        z.strictObject({ supported: z.array(version), requested: version }),
        z.strictObject({ fields: z.array(FieldIssue) }),
      ])
      .optional(),
  }),
})
export class HeaderMismatch extends Fault {
  constructor() {
    super('invalid_request')
  }
}
export function protocolProblem(
  raw: unknown,
  header: string | null,
  cause: unknown,
  supported: string[],
) {
  const id = z.object({ id: rpcId }).safeParse(raw)
  const init = z.object({ params: z.object({ protocolVersion: version }) }).safeParse(raw)
  const requested = version.safeParse(init.success ? init.data.params.protocolVersion : header)
  const message = codeFor(cause)
  const requestId = logContext().requestId ?? randomUUID()
  if (message === 'internal_error') logError('protocol_failed', cause, { requestId, code: message })
  const code =
    cause instanceof HeaderMismatch
      ? -32020
      : message === 'unsupported_version'
        ? -32022
        : message === 'not_found'
          ? -32601
          : message === 'invalid_request'
            ? -32602
            : -32603
  const body = rpcError.parse({
    jsonrpc: '2.0',
    id: id.success ? id.data.id : null,
    error: {
      code,
      message,
      ...(code === -32602 && cause instanceof Fault && cause.details.fields
        ? { data: { fields: cause.details.fields } }
        : {}),
      ...(code === -32022 && requested.success
        ? { data: { supported, requested: requested.data } }
        : {}),
    },
  })
  return Response.json(body, {
    status: code === -32603 ? 500 : code === -32601 && header === '2026-07-28' ? 404 : 400,
    headers: { 'X-Request-Id': requestId },
  })
}
// Answers every refused request with RFC 9457 problem details. A defect is
// logged with its frames and an unavailable service with its code, both under
// the same request ID, so a quoted reference leads to the cause. Clients that
// ask for application/problem+json get that media type, the others
// application/json until every client accepts it.
export function problem(c: Context, error: unknown): Response {
  const code = codeFor(error)
  const { status } = errorRules[code]
  const requestId = logContext().requestId ?? randomUUID()
  logFailure('request', error, { requestId, status, code, route: routePath(c) })
  const body = checked(
    Problem,
    problemBody(code, requestId, error instanceof Fault ? error.details : {}),
  )
  const headers: Record<string, string> = { 'X-Request-Id': requestId }
  if (body.retryAfter) headers['Retry-After'] = String(body.retryAfter)
  if (c.req.header('Accept')?.includes('application/problem+json'))
    headers['Content-Type'] = 'application/problem+json'
  return c.json(body, status, headers)
}
// Shared by HTTP and MCP answers. Refusals (4xx) are no defects and stay out of the log.
export function logFailure(
  kind: 'request' | 'tool',
  error: unknown,
  fields: LogFields & { status: number; code: ErrorCode },
) {
  if (fields.code === 'internal_error')
    logError(kind === 'request' ? 'request_failed' : 'tool_failed', error, fields)
  else if (fields.status >= 500)
    logEvent('warn', kind === 'request' ? 'request_unavailable' : 'tool_unavailable', fields)
}
// A stored document, always for one person. The page itself decides where to show it.
export function respondPdf(c: Context, name: string, bytes: Uint8Array) {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(name)) throw new Fault('internal_error')
  const response: Response = c.body(new Uint8Array(bytes), 200, {
    'Content-Type': 'application/pdf',
    'Content-Length': String(bytes.byteLength),
    'Content-Disposition': 'attachment; filename="' + name + '.pdf"',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  })
  return response
}
