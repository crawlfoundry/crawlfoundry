import { lstatSync, readFileSync } from 'node:fs'

// EX_UNAVAILABLE lets an isolated operator distinguish missing hardware from
// a broken installation. Neither failure permits a host-side fallback.
export class MissingKvm extends Error {
  static readonly exitCode = 69
}

export function kvmDevice() {
  const file = lstatSync('/dev/kvm', { throwIfNoEntry: false })
  return file?.isCharacterDevice() && file.rdev === 0x0ae8 ? file : undefined
}

// Inside the per-run Firecracker container, before sandboxd hands over any input.
// These paths require a private cgroup v2 namespace rooted at the container.
export function inspectSandboxContainer(enabled = false) {
  const read = (path: string) => readFileSync(path, 'utf8').trim()
  try {
    const result = checkSandboxContainer({
      linux: process.platform === 'linux',
      kvm: !!kvmDevice(),
      status: read('/proc/self/status'),
      devices: read('/proc/self/net/dev'),
      cpu: read('/sys/fs/cgroup/cpu.max'),
      memory: read('/sys/fs/cgroup/memory.max'),
      pids: read('/sys/fs/cgroup/pids.max'),
    })
    // The host daemon additionally requires immutable pinned images, a private
    // control directory and a successful Firecracker boot. Never run on this alone.
    return enabled && result === 'execution-disabled' ? 'profile-matched' : result
  } catch {
    return 'unavailable'
  }
}

function bounded(value: string, maximum: number) {
  return /^[1-9]\d*$/.test(value) && Number(value) <= maximum
}

export function checkSandboxContainer(snapshot: {
  linux: boolean
  kvm: boolean
  status: string
  devices: string
  cpu: string
  memory: string
  pids: string
}) {
  if (!snapshot.linux) return 'kvm'
  const lines = snapshot.status.split('\n')
  function field(key: string) {
    const matches = lines.filter((line) => line.startsWith(key + ':'))
    return matches.length === 1 ? matches[0]?.slice(key.length + 1).trim() : undefined
  }
  const uid = field('Uid')?.split(/\s+/)
  if (
    uid?.length !== 4 ||
    !uid.every((id) => id === uid[0] && bounded(id, 4294967294)) ||
    field('NoNewPrivs') !== '1' ||
    field('Seccomp') !== '2' ||
    !['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb'].every((key) => field(key) === '0000000000000000')
  )
    return 'privileges'
  const [header, columns, loopback, ...extra] = snapshot.devices.trim().split('\n')
  if (
    !header?.startsWith('Inter-|') ||
    !columns?.trimStart().startsWith('face |') ||
    !/^\s*lo:(?:\s*\d+)(?:\s+\d+){15}$/.test(loopback ?? '') ||
    extra.length
  )
    return 'network'
  const [quota, period, surplus] = snapshot.cpu.split(/\s+/)
  if (
    surplus !== undefined ||
    !bounded(period ?? '', 1000000) ||
    !bounded(quota ?? '', 2 * Number(period)) ||
    !bounded(snapshot.memory, 1536 * 1024 ** 2) ||
    Number(snapshot.memory) <= 1024 ** 3 ||
    !bounded(snapshot.pids, 64)
  )
    return 'limits'
  return snapshot.kvm ? 'execution-disabled' : 'kvm'
}
