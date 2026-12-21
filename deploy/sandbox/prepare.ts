import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  chownSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Installation } from '../config.ts'
import { atomicFile, localFile } from '../files.ts'
import { requirePlainApp, requireReady } from './active.ts'
import { repositoryProfile, requireRepositoryHost } from './check.ts'
import { assertStale, directories, ready, socketDirectory, socketIdentity } from './host.ts'
import { sandboxUnit, startSandboxUnit, stopSandboxUnit } from './unit.ts'

// Persist the lifecycle before touching /run or Docker. The matching volatile
// lease expires on reboot. Old ownership must never transfer to a new host.
const lease = '/run/cf-repository.owner'
const names = ['github', 'repository'] as const
const hex = z.string().regex(/^[0-9a-f]{64}$/)
const inode = z.string().regex(/^\d+:\d+:\d+$/)
const directory = z.strictObject({ id: inode, owned: z.boolean(), socket: inode.optional() }).optional()
const Journal = z.strictObject({
  owner: hex,
  restoreApp: z.boolean().default(false),
  token: z.uuid(),
  unit: hex,
  invocation: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  directories: z.strictObject({ github: directory, repository: directory }),
  phase: z.enum(['preparing', 'prepared', 'starting', 'active', 'stopping']),
})
type Journal = z.infer<typeof Journal>
// A labelled Docker profile can outlive an old installation journal. Reclaim
// only those verified containers, never a service or directory on that basis.
const session = z.union([
  Journal,
  z.strictObject({ owner: hex, phase: z.literal('stopping'), restoreApp: z.boolean() }),
])
const path = (i: Installation) => join(i.home, 'repository-session.json')
const owner = (i: Installation) =>
  createHash('sha256')
    .update([i.id, i.epoch, realpathSync(i.home)].join('\0'))
    .digest('hex')

function record(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  if (
    !stat.isFile() ||
    stat.uid !== 0 ||
    stat.nlink !== 1 ||
    (stat.mode & 0o7777) !== 0o600 ||
    stat.size > 4096
  )
    throw new Error('Review the protected repository session files')
  return readFileSync(file, 'utf8')
}

function journal(i: Installation) {
  const bytes = record(path(i))
  if (bytes === undefined) return
  const current = session.parse(JSON.parse(bytes))
  if (current.owner !== owner(i)) throw new Error('Repository session belongs to another installation')
  return current
}

export function repositoryPhase(i: Installation) {
  return journal(i)?.phase ?? 'idle'
}

export function restoreAppPending(i: Installation) {
  return journal(i)?.restoreApp ?? false
}

function hostReady(current: z.infer<typeof session>) {
  if (!('unit' in current) || record(lease) !== current.token) return false
  if (current.phase === 'active' && !names.every((name) => remainingSocket(current, name))) return false
  const live = sandboxUnit(current.unit)
  return !!live && (!current.invocation || current.invocation === live)
}

export function repositoryStatus(i: Installation) {
  const current = journal(i)
  if (!current) return
  const status = { phase: current.phase, hostReady: false, servicesReady: false }
  try {
    status.hostReady = hostReady(current)
    if (current.phase === 'active') {
      requireReady(i, ['github', 'app', 'agent'])
      status.servicesReady = true
    }
  } catch {
    // A socket may remain even when its container has stopped.
  }
  return status
}

export function requireRepositoryIdle(i: Installation) {
  if (journal(i)) throw new Error('Run repository-stop before changing this installation')
  if (i.agentKeyMode) requirePlainApp(i)
}

export function markRepository(
  i: Installation,
  phase: 'starting' | 'active' | 'stopping',
  restoreApp = false,
) {
  const current = journal(i)
  if (phase === 'stopping') {
    requireRepositoryHost(false)
    if (!current) {
      localFile(path(i), JSON.stringify({ owner: owner(i), phase, restoreApp }))
      return
    }
  }
  if (
    !current ||
    (phase === 'starting' &&
      current.phase !== 'prepared' &&
      !(current.phase === 'starting' && restoreApp)) ||
    (phase === 'active' && current.phase !== 'starting')
  )
    throw new Error('Review the repository session state')
  if (phase !== 'stopping' && !hostReady(current))
    throw new Error('Repository host changed before activation')
  if (
    phase === 'active' &&
    (!('unit' in current) || !names.every((name) => remainingSocket(current, name)))
  )
    throw new Error('Repository sockets changed before activation')
  atomicFile(
    path(i),
    JSON.stringify({ ...current, phase, restoreApp: phase !== 'active' && restoreApp }),
  )
}

export function rememberRepositorySocket(i: Installation, name: keyof typeof directories) {
  const current = journal(i)
  if (!current || current.phase !== 'starting') throw new Error('Review the repository session state')
  const folder = current.directories[name]
  if (record(lease) !== current.token || !folder || socketDirectory(name, false, true) !== folder.id)
    throw new Error('Review the repository socket directory binding')
  const socket = socketIdentity(name)
  if (!socket || (folder.socket && folder.socket !== socket.id))
    throw new Error('Review the repository socket binding')
  folder.socket = socket.id
  atomicFile(path(i), JSON.stringify(current))
}

export async function prepareRepositoryHost(i: Installation) {
  requireRepositoryHost()
  const previous = journal(i)
  if (previous && previous.phase !== 'preparing' && previous.phase !== 'prepared')
    throw new Error('Run repository-stop before preparing a new session')
  const token = record(lease)
  if (token !== undefined && token !== previous?.token)
    throw new Error('Another installation holds the repository host')
  const profile = repositoryProfile(i, true)
  if (previous && previous.unit !== profile.unit)
    throw new Error('Stop the previous repository host version first')
  sandboxUnit(profile.unit)
  const current: Journal =
    previous && token
      ? previous
      : {
          owner: owner(i),
          restoreApp: false,
          token: randomUUID(),
          unit: profile.unit,
          directories: {},
          phase: 'preparing',
        }
  current.phase = 'preparing'
  const save = () => atomicFile(path(i), JSON.stringify(current))
  if (previous) save()
  else localFile(path(i), JSON.stringify(current))
  if (!token) {
    try {
      localFile(lease, current.token)
    } catch {
      if (!previous) unlinkSync(path(i))
      throw new Error('Could not reserve the repository host')
    }
  }
  for (const name of names) {
    const existing = socketDirectory(name, true)
    if (!existing) {
      const { path, uid, mode } = directories[name]
      mkdirSync(path, { mode: 0o700 })
      chownSync(path, uid, uid)
      chmodSync(path, mode)
      current.directories[name] = { id: inode.parse(socketDirectory(name)), owned: true }
      save()
    } else if (!current.directories[name]) {
      current.directories[name] = { id: existing, owned: false }
      save()
    } else if (current.directories[name].id !== existing) {
      throw new Error('Repository socket directory has been replaced')
    }
  }
  const started = startSandboxUnit(profile.unit)
  if (started) {
    current.invocation = started
    save()
  }
  await ready()
  current.phase = 'prepared'
  save()
  return { agent: profile.agent, repository: profile.repository, source: profile.source }
}

function remainingSocket(current: Journal, name: keyof typeof directories) {
  const folder = current.directories[name]
  const id = socketDirectory(name, true, true)
  if (!id) return
  if (folder && folder.id !== id) throw new Error('Repository socket directory has been replaced')
  const socket = socketIdentity(name)
  if (socket && folder?.socket !== socket.id) throw new Error('Unrecognized repository socket')
  return socket?.endpoint
}

export async function releaseRepositoryHost(i: Installation) {
  const current = journal(i)
  if (!current) return
  if (current.restoreApp) throw new Error('Restore the regular app before releasing this session')
  requirePlainApp(i)
  if (!('unit' in current)) {
    unlinkSync(path(i))
    return
  }
  const token = record(lease)
  if (token !== undefined) {
    if (token !== current.token) throw new Error('Another installation holds the repository host')
    // An unrecognized socket is never removed. Complete the Docker rollback
    // before relinquishing any resource, even if a prior stop was interrupted.
    for (const name of names) {
      const endpoint = remainingSocket(current, name)
      if (endpoint) {
        await assertStale(endpoint)
        if (record(lease) !== token || remainingSocket(current, name) !== endpoint)
          throw new Error('Repository socket changed during shutdown')
        unlinkSync(endpoint)
      }
    }
    if (current.invocation) stopSandboxUnit(current.unit, current.invocation)
    for (const name of names) {
      const folder = current.directories[name]
      if (folder?.owned && folder.id === socketDirectory(name, true)) rmdirSync(directories[name].path)
    }
    unlinkSync(lease)
  }
  unlinkSync(path(i))
}
