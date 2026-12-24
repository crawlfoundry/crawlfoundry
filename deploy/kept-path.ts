import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const volatile = new Set([
  'tmpfs',
  'ramfs',
  'proc',
  'sysfs',
  'devtmpfs',
  'devpts',
  'mqueue',
  'cgroup',
  'cgroup2',
])
// Docker removes a volume without a name together with its container.
const unnamed = /\/volumes\/[0-9a-f]{64}\/_data(?:\/|$)/
const decode = (field: string) =>
  field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))

// Reads a mount table as in /proc/self/mountinfo. The deepest mount decides,
// of two at the same place the later one.
export function survives(path: string, table: string) {
  let deepest = 0
  let kept = false
  for (const line of table.split('\n')) {
    const [mount, source] = line.split(' - ')
    const [, , , root, point] = (mount ?? '').split(' ').map(decode)
    const type = source?.split(' ')[0]
    if (!root || !point || !type || point.length < deepest) continue
    if (point !== '/' && path !== point && !path.startsWith(point + '/')) continue
    deepest = point.length
    kept = point !== '/' && !volatile.has(type) && !unnamed.test(root)
  }
  return kept
}

const targets: Record<string, 'archive' | 'directory' | 'vault'> = {
  update: 'archive',
  'apply-channel': 'archive',
  backup: 'archive',
  snapshot: 'directory',
  'recovery-key': 'directory',
  'wal-start': 'vault',
  'wal-export': 'archive',
}

// The published installer runs in a container that is deleted after every
// command. A backup inside it would be reported as verified and then be gone.
export function requireKeptTarget(
  action: string,
  options: Partial<Record<'archive' | 'directory' | 'vault', string>>,
) {
  const option = targets[action]
  const value = option && options[option]
  if (!process.env.CRAWLFOUNDRY_IMAGE || !value) return
  const folder = option === 'archive' ? dirname(resolve(value)) : resolve(value)
  // The folder may not exist yet. Follow links of the part that does.
  let real = folder
  let missing = ''
  while (!existsSync(real) && dirname(real) !== real) {
    missing = join(basename(real), missing)
    real = dirname(real)
  }
  const table = existsSync('/proc/self/mountinfo') ? readFileSync('/proc/self/mountinfo', 'utf8') : ''
  if (survives(join(realpathSync(real), missing), table)) return
  throw new Error(
    folder +
      ' is not mounted and would be deleted with this container. Add -v "HOST_DIRECTORY:/backups" before the image name and choose a path in /backups.',
  )
}
