import { once } from 'node:events'
import { lstatSync, readdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { kvmDevice, MissingKvm } from '@crawlfoundry/core/sandboxd'
import { execute } from '../docker.ts'

export async function ready() {
  const hardware = kvmDevice()
  if (!hardware) throw new MissingKvm()
  const parent = lstatSync('/run/cf-sandboxd')
  const directory = '/run/cf-sandboxd/control'
  const dir = lstatSync(directory)
  const socket = lstatSync(directory + '/worker.sock')
  if (
    !hardware.gid ||
    !parent.isDirectory() ||
    parent.uid !== 0 ||
    (parent.mode & 0o777) !== 0o700 ||
    !dir.isDirectory() ||
    dir.uid !== 0 ||
    dir.gid !== 1000 ||
    (dir.mode & 0o777) !== 0o710 ||
    !socket.isSocket() ||
    socket.uid !== 0 ||
    socket.gid !== 1000 ||
    (socket.mode & 0o777) !== 0o660
  )
    throw new Error('Review the dedicated sandbox host')
  // Detect stale sockets without sending a frame or reserving a job.
  const probe = createConnection(directory + '/worker.sock')
  try {
    await once(probe, 'connect', { signal: AbortSignal.timeout(2000) })
  } finally {
    probe.destroy()
  }
}

export const directories = {
  github: { path: '/run/cf-github', uid: 10001, mode: 0o750, socket: 'broker.sock', socketMode: 0o660 },
  repository: {
    path: '/run/cf-repository',
    uid: 1000,
    mode: 0o700,
    socket: 'worker.sock',
    socketMode: 0o600,
  },
}

type Directory = keyof typeof directories
export function socketDirectory(name: Directory, allowMissing = false, endpoint = false) {
  const { path, uid, mode, socket } = directories[name]
  const dir = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!dir && allowMissing) return
  if (
    !dir?.isDirectory() ||
    dir.uid !== BigInt(uid) ||
    dir.gid !== BigInt(uid) ||
    (dir.mode & 0o7777n) !== BigInt(mode) ||
    readdirSync(path).some((entry) => !endpoint || entry !== socket)
  )
    throw new Error('Review the empty repository and broker socket directories')
  return [dir.dev, dir.ino, dir.birthtimeNs].join(':')
}

export function socketIdentity(name: Directory) {
  const { path, uid, socket, socketMode } = directories[name]
  const endpoint = join(path, socket)
  const file = lstatSync(endpoint, { bigint: true, throwIfNoEntry: false })
  if (!file) return
  if (
    !file.isSocket() ||
    file.nlink !== 1n ||
    file.uid !== BigInt(uid) ||
    file.gid !== BigInt(uid) ||
    (file.mode & 0o7777n) !== BigInt(socketMode)
  )
    throw new Error('Review the private repository endpoint')
  return { endpoint, id: [file.dev, file.ino, file.birthtimeNs].join(':') }
}

// A closed port, a timeout and an inaccessible socket are different states.
// Only ECONNREFUSED proves that this exact Unix endpoint is stale.
export async function assertStale(endpoint: string) {
  const probe = createConnection(endpoint)
  try {
    await once(probe, 'connect', { signal: AbortSignal.timeout(2000) })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED') return
  } finally {
    probe.destroy()
  }
  throw new Error('The repository socket is still active or unreachable')
}

export function repositoryOverlay(
  project: string,
  home: string,
  template: string,
  network: string | undefined,
  prepare = false,
) {
  const secret = lstatSync(join(home, 'secrets/github-app'), { throwIfNoEntry: false })
  if (
    !secret?.isFile() ||
    secret.nlink !== 1 ||
    !secret.size ||
    secret.size > 131072 ||
    (secret.mode & 0o7777) !== 0o400 ||
    secret.uid !== 10001
  )
    throw new Error('Review the broker-only GitHub credential')
  socketDirectory('github', prepare)
  socketDirectory('repository', prepare)
  if (
    network !== project + '-github-egress' ||
    execute([
      'network',
      'inspect',
      '--format',
      '{{.Driver}} {{.Scope}} {{len .Containers}}',
      network,
    ]) !== 'bridge local 0'
  )
    throw new Error('Prepare an empty, separately filtered GitHub lab network')
  return template.replace('${CF_GITHUB_EGRESS_NETWORK:?}', network)
}
