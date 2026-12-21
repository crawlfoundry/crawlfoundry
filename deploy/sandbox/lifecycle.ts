import { lstat, open, readFile } from 'node:fs/promises'
import { z } from 'zod'
import { checkedReply, jobDigest, Request } from '../../apps/worker/src/sandboxd/protocol.ts'

// An append-only marker survives restarts. Never replay a run after an
// unacknowledged create, a disconnect, a timeout or missing cleanup evidence.
export async function bindOnce(directory: string, run: string, job: string) {
  const file = await open(directory + '/' + z.uuid().parse(run).toLowerCase(), 'wx', 0o600)
  try {
    await file.writeFile(job)
    await file.sync()
  } finally {
    await file.close()
  }
  if (process.platform === 'linux') {
    const dir = await open(directory, 'r')
    try {
      await dir.sync()
    } finally {
      await dir.close()
    }
  }
}
export async function owned(directory: string, name: string, label: string | undefined) {
  const matched = /^\/cf-offline-([a-f0-9-]{36})$/.exec(name)
  if (!matched || !label || !/^[a-f0-9]{64}$/.test(label)) throw new Error('Unrecognized sandbox owner')
  const run = z.uuid().parse(matched[1])
  const file = directory + '/' + run
  const info = await lstat(file)
  if (!info.isFile() || info.size !== 64 || (await readFile(file, 'utf8')) !== label)
    throw new Error('Unexpected sandbox binding')
  return run
}
export type Host = {
  bind(run: string, job: string): Promise<void>
  start(run: string, job: string, signal: AbortSignal): Promise<void>
  submit(request: Request, signal: AbortSignal): Promise<unknown>
  cleanup(run: string): Promise<void>
}
export async function once(host: Host, raw: unknown, signal: AbortSignal) {
  const request = Request.parse(raw)
  const run = request.runId.toLowerCase()
  const job = jobDigest(request)
  signal.throwIfAborted()
  await host.bind(run, job)
  try {
    signal.throwIfAborted()
    await host.start(run, job, signal)
    signal.throwIfAborted()
    const response = checkedReply(request, await host.submit(request, signal))
    signal.throwIfAborted()
    return response
  } finally {
    await host.cleanup(run)
  }
}
