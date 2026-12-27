import { once } from 'node:events'
import { unlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { z } from 'zod'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import { ErrorCode } from '@crawlfoundry/contracts/errors'
import { listenPrivate, privateEndpoint } from './repository-socket.ts'
import { frame } from './socket-frame.ts'

export const CatalogRequest = z.strictObject({
  proof: z.strictObject({
    runId: AgentRunId,
    generation: z.int().positive(),
    token: z.hex().length(64),
  }),
  callId: z.uuid(),
  capability: z.string().regex(/^[a-z][a-z0-9_.]{0,99}$/),
  input: z.record(z.string(), z.unknown()),
})
export type CatalogRequest = z.infer<typeof CatalogRequest>
// The only two tools of the catalog, whatever a reply names.
export const catalogTools = { query: 'query_data', describe: 'describe_query' } as const
const Reply = z.discriminatedUnion('ok', [
  // help: the wrong fields and the valid input, only with invalid_request.
  z.strictObject({
    ok: z.literal(false),
    error: ErrorCode,
    help: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({ ok: z.literal(true), data: z.unknown() }),
])
// signal ends with the connection, so nobody works for a caller who left.
export type CatalogChannel = (
  request: CatalogRequest,
  signal?: AbortSignal,
) => Promise<z.infer<typeof Reply>>
// Below the frame of socket-frame.ts, in bytes.
const mostReply = 250_000

export const catalogEndpoint = (client: boolean) => privateEndpoint('/run/cf-catalog', client)

// A named volume survives a crash. Only remove a verified, abandoned socket.
async function available() {
  const path = await catalogEndpoint(false)
  const existing = await catalogEndpoint(true).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing) {
    const probe = createConnection(existing)
    try {
      await once(probe, 'connect')
      throw new Error('Catalog already running')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED')) throw error
      await unlink(existing)
    } finally {
      probe.destroy()
    }
  }
  return path
}

export async function listenCatalog(read: CatalogChannel, endpoint?: string) {
  return listenPrivate(endpoint ?? (await available()), async (socket) => {
    const gone = new AbortController()
    const timer = setTimeout(() => socket.destroy(), 10000)
    socket
      .on('error', () => socket.destroy())
      .once('close', () => {
        clearTimeout(timer)
        gone.abort()
      })
    const raw = await frame(socket, AbortSignal.timeout(10000), 140000)
    const request = CatalogRequest.safeParse(JSON.parse(raw))
    const refused = (error: ErrorCode) => JSON.stringify({ ok: false, error })
    const answer = request.success
      ? JSON.stringify(await read(request.data, gone.signal))
      : refused('forbidden')
    if (socket.destroyed) return
    socket.end((Buffer.byteLength(answer) > mostReply ? refused('too_large') : answer) + '\n')
  })
}

export function catalogClient(endpoint = () => catalogEndpoint(true)): CatalogChannel {
  return async (request) => {
    try {
      const socket = createConnection({ path: await endpoint() })
      socket.on('error', () => socket.destroy())
      try {
        socket.write(JSON.stringify(request) + '\n')
        return Reply.parse(JSON.parse(await frame(socket, AbortSignal.timeout(11000))))
      } finally {
        socket.destroy()
      }
    } catch {
      return { ok: false, error: 'unavailable' }
    }
  }
}
