import { frame } from '@crawlfoundry/core/socket-frame'
import { lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createConnection } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { SandboxProgram, SandboxResult } from '@crawlfoundry/core/agent-sandbox'
import { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'

export { frame }

// Only this UDS directory is shared between the two trusted containers.
export const control = '/run/cf-sandboxd'
export const endpoint = control + '/worker.sock'
export const Identity = z.strictObject({
  v: z.literal(1),
  runId: z.uuid(),
  generation: z.int().positive(),
})
const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const Snapshot = z.strictObject({ binding: digest, files: RepositoryFiles })
export type Snapshot = z.infer<typeof Snapshot>
export const Request = Identity.extend({ program: SandboxProgram, snapshot: Snapshot.optional() })
export type Request = z.infer<typeof Request>
export const Response = Identity.extend({ job: digest, result: SandboxResult })
export const jobDigest = (input: unknown) =>
  createHash('sha256').update(JSON.stringify(input)).digest('hex')
export function checkedReply(request: Request, raw: unknown) {
  const reply = Response.parse(raw)
  if (
    reply.job !== jobDigest(request) ||
    reply.runId !== request.runId ||
    reply.generation !== request.generation ||
    (request.snapshot && reply.result.status === 'ok' && !['pass', 'fail'].includes(reply.result.output))
  )
    throw new Error('Invalid sandbox result')
  return reply
}
export const guestPort = 5200
export async function privateEndpoint(client: boolean) {
  const uid = process.getuid?.()
  const dir = await lstat(control)
  if (
    process.platform !== 'linux' ||
    !uid ||
    !dir.isDirectory() ||
    (client
      ? dir.uid !== 0 || dir.gid !== 1000 || (dir.mode & 0o777) !== 0o710
      : dir.uid !== uid || (dir.mode & 0o777) !== 0o700)
  )
    throw new Error('Invalid sandbox control directory')
  if (client) {
    const socket = await lstat(endpoint)
    if (!socket.isSocket() || socket.uid !== 0 || socket.gid !== 1000 || (socket.mode & 0o777) !== 0o660)
      throw new Error('Invalid sandbox endpoint')
  }
}

async function connect(path: string, signal: AbortSignal, guest: boolean) {
  for (;;) {
    signal.throwIfAborted()
    const socket = createConnection({ path })
    socket.on('error', () => socket.destroy())
    if (!guest) return socket
    try {
      socket.write('CONNECT ' + guestPort + '\n')
      if (/^OK [0-9]+$/.test(await frame(socket, signal, 64))) return socket
    } catch {
      // Only retry the empty handshake while the guest boots.
    }
    socket.destroy()
    await wait(40, undefined, { signal })
  }
}

export async function exchange(
  path: string,
  message: unknown,
  signal: AbortSignal,
  guest = false,
): Promise<unknown> {
  const socket = await connect(path, signal, guest)
  try {
    signal.throwIfAborted()
    socket.write(JSON.stringify(message) + '\n')
    return JSON.parse(await frame(socket, signal)) as unknown
  } finally {
    socket.destroy()
  }
}
