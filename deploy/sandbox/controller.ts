import { createHash } from 'node:crypto'
import { once as waitForEvent } from 'node:events'
import { createReadStream } from 'node:fs'
import { chmod, chown, lstat, mkdir, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { kvmDevice, MissingKvm } from '@crawlfoundry/core/sandboxd'
import { exchange, frame } from '../../apps/worker/src/sandboxd/protocol.ts'
import {
  destroy,
  inventory,
  label,
  nameOf,
  provision,
  root,
  runtime,
  state,
  type Profile,
} from './engine.ts'
import { bindOnce, once, owned, type Host } from './lifecycle.ts'

const client = runtime + '/control'
const endpoint = client + '/worker.sock'
async function protectedPath(path: string, directory = false) {
  const file = await lstat(path)
  if (file.uid !== 0 || file.mode & 0o022 || (directory ? !file.isDirectory() : !file.isFile()))
    throw new Error('Unprotected sandbox host path')
}
async function verified(): Promise<Profile> {
  const kvm = kvmDevice()
  if (!kvm) throw new MissingKvm()
  if (!kvm.gid) throw new Error('Invalid KVM device group')
  for (const path of ['/opt', root, root + '/vm']) await protectedPath(path, true)
  await protectedPath(root + '/manifest.json')
  const pins = z
    .object({
      image: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
    })
    .parse(JSON.parse(await readFile(root + '/manifest.json', 'utf8')))
  for (const file of [
    'vm/firecracker',
    'vm/vmlinux',
    'vm/guest.cpio',
    'vm/main.mjs',
    'vm/images.json',
    'seccomp.json',
    'controller.mjs',
  ]) {
    const path = root + '/' + file
    await protectedPath(path)
    const hash = createHash('sha256')
    for await (const part of createReadStream(path)) hash.update(part as Buffer)
    if (hash.digest('hex') !== pins.files[file]) throw new Error('Sandbox host release mismatch')
  }
  return {
    image: pins.image,
    kvmGroup: kvm.gid,
    seccomp: await readFile(root + '/seccomp.json', 'utf8'),
  }
}

const info = (path: string) =>
  lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
async function removeSocket(path: string) {
  const file = await info(path)
  if (!file) return
  if (!file.isSocket()) throw new Error('Unexpected control path')
  await unlink(path)
}

// systemd waits for this probe after exec. A socket left by a dead process
// must not signal readiness. Connect without submitting a job or touching Docker.
async function ready() {
  const main = z.coerce.number().int().positive().parse(process.env.MAINPID)
  const signal = AbortSignal.timeout(20_000)
  for (;;) {
    // A failed preflight (for example no KVM) must not wait out the start timeout.
    await lstat('/proc/' + main)
    const file = await info(endpoint)
    if (file?.isSocket() && file.uid === 0 && file.gid === 1000 && (file.mode & 0o777) === 0o660) {
      const peer = createConnection({ path: endpoint, signal })
      try {
        await waitForEvent(peer, 'connect')
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ECONNREFUSED') throw error
      } finally {
        peer.destroy()
      }
    }
    await wait(50, undefined, { signal })
  }
}
async function cleanup(only?: string, expected?: string) {
  const entries = await inventory()
  let removed = false
  for (const entry of entries) {
    if (only && entry.Names[0] !== '/' + nameOf(only)) continue
    if (expected && entry.Id !== expected) throw new Error('Unexpected sandbox container')
    await owned(state, entry.Names[0]!, entry.Labels[label])
    await destroy(entry.Id)
    removed = true
  }
  if (expected && !removed) throw new Error('Missing sandbox teardown evidence')
  const dirs = only ? [nameOf(only)] : await readdir(runtime)
  for (const name of dirs) {
    if (!name.startsWith('cf-offline-')) continue
    const run = z.uuid().parse(name.slice('cf-offline-'.length))
    const dir = runtime + '/' + nameOf(run)
    const current = await info(dir)
    if (!current) continue
    if (!current.isDirectory() || !(await lstat(state + '/' + run)).isFile())
      throw new Error('Unexpected sandbox runtime path')
    await removeSocket(dir + '/worker.sock')
    await rmdir(dir)
  }
}

function slot(profile: Profile, stop: () => void): Host {
  const active = new Map<string, string>()
  const halt = () => {
    process.exitCode = 1
    stop()
  }
  return {
    bind: (run, job) => bindOnce(state, run, job),
    async start(run, job, signal) {
      const directory = runtime + '/' + nameOf(run)
      await mkdir(directory, { mode: 0o700 })
      await chown(directory, 1000, 1000)
      try {
        active.set(run, await provision(profile, run, job, signal))
      } catch (error) {
        // An unacknowledged engine operation needs reconciliation before reuse.
        if (!signal.aborted || error !== signal.reason) halt()
        throw error
      }
    },
    async submit(request, signal) {
      const socket = runtime + '/' + nameOf(request.runId) + '/worker.sock'
      for (;;) {
        const file = await info(socket)
        if (file?.isSocket() && file.uid === 1000 && (file.mode & 0o777) === 0o600) break
        await wait(30, undefined, { signal })
      }
      return exchange(socket, request, signal)
    },
    async cleanup(run) {
      try {
        await cleanup(run, active.get(run))
        active.delete(run)
      } catch (error) {
        halt()
        throw error
      }
    },
  }
}

async function serve(profile: Profile) {
  await mkdir(client, { recursive: true })
  if (!(await lstat(client)).isDirectory()) throw new Error('Invalid worker socket directory')
  await chown(client, 0, 1000)
  await chmod(client, 0o710)
  await removeSocket(endpoint)
  const shutdown = new AbortController()
  const pending = new Set<Promise<void>>()
  const stop = () => {
    shutdown.abort()
    server.close()
  }
  const host = slot(profile, stop)
  const server = createServer((socket) => {
    if (pending.size >= 2 || shutdown.signal.aborted) {
      socket.destroy()
      return
    }
    const cancelled = new AbortController()
    const cancel = () => cancelled.abort()
    socket.on('error', cancel).once('end', cancel).once('close', cancel)
    const signal = AbortSignal.any([shutdown.signal, cancelled.signal, AbortSignal.timeout(20_000)])
    const execute = async () => {
      const reply = await once(host, JSON.parse(await frame(socket, signal)), signal)
      signal.throwIfAborted()
      socket.end(JSON.stringify(reply) + '\n')
    }
    const work = execute()
      .catch(() => {
        socket.destroy()
      })
      .finally(() => pending.delete(work))
    pending.add(work)
  })
  server.maxConnections = 2
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  await new Promise<void>((resolve, reject) => {
    server.once('close', resolve).once('error', reject)
    server.listen(endpoint, () => {
      chown(endpoint, 0, 1000)
        .then(() => chmod(endpoint, 0o660))
        .catch(() => {
          process.exitCode = 1
          stop()
        })
    })
  })
  await Promise.allSettled(pending)
  await cleanup()
}

async function main() {
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.getuid?.() !== 0 ||
    process.env.CF_SANDBOX_HOST !== 'isolated-lab'
  )
    throw new Error('Unsupported sandbox host')
  process.umask(0o077)
  const command = z.enum(['serve', 'cleanup', 'ready']).parse(process.argv[2])
  await protectedPath(runtime, true)
  await protectedPath(state, true)
  if (command === 'ready') return ready()
  await cleanup()
  if (command === 'cleanup') return
  await serve(await verified())
}
main().catch((error) => {
  process.exitCode = error instanceof MissingKvm ? MissingKvm.exitCode : 1
})
