import { spawnSync } from 'node:child_process'
import { pinnedReference } from '../../deploy/manifest.ts'

export const playwright = {
  image: 'mcr.microsoft.com/playwright:v1.66.0-noble',
  manifest: 'sha256:53d5d5e3cd8179ce4918b00797931f5bc2c4ea4963349bef423e6d43628308e9',
  id: 'sha256:4a2f204daed3246485dcb89b1acf670414e59dbd51aa4e8a49471e9eebcf15bd',
}

function inspect(ref: string) {
  const cmd = spawnSync(
    'docker',
    ['image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', ref],
    { encoding: 'utf8', timeout: 30000 },
  )
  return cmd.status === 0 ? cmd.stdout.trim() : undefined
}

// Docker load may retain just the config ID. Containerd can expose the platform manifest.
export function fixtureImage(pin: Parameters<typeof pinnedReference>[0], read = inspect) {
  if (!pin) throw new Error('Missing fixture pin')
  const ref = pin.image + '@' + pin.manifest
  const local = read(ref)
  if (local === undefined) {
    if (read(pin.id) === pin.id + ' linux/amd64') return pin.id
  } else {
    const [id, platform] = local.split(' ')
    if (platform === 'linux/amd64' && pinnedReference(pin, ref, id)) return ref
  }
  throw new Error('Preload the linux/amd64 fixture ' + ref)
}
