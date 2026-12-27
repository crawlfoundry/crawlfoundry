import { once } from 'node:events'
import { chmod, lstat } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { isDeepStrictEqual } from 'node:util'
import { RepositoryPermit, RepositorySnapshot } from '@crawlfoundry/contracts/repository-source'
import type { RepositorySource } from './repository-read.ts'
import { frame } from './socket-frame.ts'

type Read = RepositorySource['read']

// Only the app can create the endpoint. The isolated agent sees a read-only
// bind mount. Neither a user-selected path nor a TCP fallback is accepted.
export function repositoryEndpoint(client: boolean) {
  return privateEndpoint('/run/cf-repository', client)
}

export async function privateEndpoint(
  directory: '/run/cf-repository' | '/run/cf-catalog',
  client: boolean,
) {
  const path = directory + '/worker.sock'
  const stat = await lstat(directory)
  const uid = process.getuid?.()
  if (
    process.platform !== 'linux' ||
    !uid ||
    !stat.isDirectory() ||
    stat.uid !== uid ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Invalid repository control directory')
  if (client) {
    const file = await lstat(path)
    if (!file.isSocket() || file.uid !== uid || (file.mode & 0o777) !== 0o600)
      throw new Error('Invalid repository endpoint')
  }
  return path
}

function checked(input: unknown, permit: RepositoryPermit, signal: AbortSignal) {
  signal.throwIfAborted()
  const snapshot = RepositorySnapshot.parse(input)
  if (permit.expiresAt <= Date.now() || !isDeepStrictEqual(snapshot.permit, permit))
    throw new Error('Invalid repository response')
  return snapshot
}

async function serve(socket: Socket, read: Read) {
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(22000)])
  const cancel = () => stop.abort()
  const close = () => socket.destroy()
  socket.once('close', cancel).once('error', cancel).once('end', cancel)
  signal.addEventListener('abort', close, { once: true })
  try {
    const raw = await frame(socket, signal, 8192)
    const permit = RepositoryPermit.parse(JSON.parse(raw))
    if (JSON.stringify(permit) !== raw || permit.expiresAt <= Date.now())
      throw new Error('Invalid grant')
    const result = checked(await read(permit, signal), permit, signal)
    socket.end(JSON.stringify(result) + '\n')
  } catch {
    // All denials and upstream failures have the same empty, closed reply.
    socket.destroy()
  }
}

export async function listenRepository(endpoint: string, read: Read) {
  return listenPrivate(endpoint, (socket) => serve(socket, read))
}

export async function listenPrivate(endpoint: string, serveOne: (socket: Socket) => Promise<void>) {
  const open = new Set<Socket>()
  const server = createServer((socket) => {
    open.add(socket)
    socket.once('close', () => open.delete(socket))
    serveOne(socket).catch(() => socket.destroy())
  })
  server.maxConnections = 16
  server.listen({ path: endpoint, exclusive: true })
  await once(server, 'listening')
  try {
    if (process.platform !== 'win32') await chmod(endpoint, 0o600)
  } catch (error) {
    server.close()
    throw error
  }
  return async () => {
    const closed = once(server, 'close')
    server.close()
    for (const socket of open) socket.destroy()
    await closed
  }
}

// The worker gets only an expiring grant and the requested text files.
// No repository token, model key, credentials or URLs cross this interface.
export function repositoryReader(endpoint: () => Promise<string>): Read {
  return async (input, stop) => {
    const permit = RepositoryPermit.parse(input)
    const remaining = permit.expiresAt - Date.now()
    if (remaining <= 0) throw new Error('Expired grant')
    const signal = AbortSignal.any([stop, AbortSignal.timeout(Math.min(remaining, 23000))])
    const target = await endpoint()
    signal.throwIfAborted()
    const socket = createConnection({ path: target })
    socket.on('error', () => socket.destroy())
    try {
      socket.write(JSON.stringify(permit) + '\n')
      const raw = await frame(socket, signal)
      return checked(JSON.parse(raw), permit, signal)
    } finally {
      socket.destroy()
    }
  }
}
