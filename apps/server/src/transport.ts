import { randomUUID } from 'node:crypto'
import type { Context, TypedResponse } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { Problem, type ErrorCode } from '@crawlfoundry/contracts/access'
import { imagePreviewBytes, sniffImage, type ImageType } from '@crawlfoundry/contracts/fetch'
import { Fault } from '@crawlfoundry/core'
import { StorageError } from '@crawlfoundry/database'

const codes = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  limit_reached: 429,
  quotes_open: 429,
  detail_expired: 410,
  recovery_required: 503,
  unavailable: 503,
  internal_error: 500,
  too_large: 413,
  unsupported_version: 400,
} as const satisfies Record<ErrorCode, number>
export type FailureStatus = (typeof codes)[keyof typeof codes]
export function input<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw)
  if (!result.success) throw new Fault('invalid_request')
  return result.data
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
  file: { name: string; type: string; body: AsyncIterable<string> },
) {
  if (!/^[a-z0-9_.-]{1,120}$/.test(file.name)) throw new Fault('internal_error')
  // Pulls the next parts only when the client reads, so a slow reader holds one batch.
  const parts = file.body[Symbol.asyncIterator]()
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let text = ''
      while (text.length < 65536) {
        const next = await parts.next()
        if (next.done) {
          if (text) controller.enqueue(encoder.encode(text))
          controller.close()
          return
        }
        text += next.value
      }
      controller.enqueue(encoder.encode(text))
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
    data: z.strictObject({ supported: z.array(version), requested: version }).optional(),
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
      ...(code === -32022 && requested.success
        ? { data: { supported, requested: requested.data } }
        : {}),
    },
  })
  return Response.json(body, {
    status: code === -32603 ? 500 : code === -32601 && header === '2026-07-28' ? 404 : 400,
  })
}
export function problem(c: Context, error: unknown): Response {
  const code = codeFor(error)
  const requestId = randomUUID()
  if (code === 'internal_error') console.error('Response rejected', requestId)
  return c.json(checked(Problem, { error: code, requestId }), codes[code])
}
