import { signedRelease } from './attestation.ts'
import { sourceDigest } from './hash.ts'
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pinnedImage, pinnedReference, Release, Upstream } from './manifest.ts'
export { Release } from './manifest.ts'

export const templates = join(import.meta.dirname, 'templates')
const images = join(import.meta.dirname, 'images')
const base = Upstream.parse(JSON.parse(readFileSync(join(templates, 'images.json'), 'utf8')))
export const release = Release.parse(JSON.parse(readFileSync(join(images, 'release.json'), 'utf8')))

if (release.migrations.length !== release.schema) throw new Error('Incomplete schema manifest')
export function supports(version: string, schema: number) {
  return (
    (version === release.version && schema === release.schema) ||
    release.predecessors.some((v) => v.version === version && v.schema === schema)
  )
}
export const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('CF_') && !key.startsWith('COMPOSE_')),
)
export function execute(
  args: string[],
  options: { cwd?: string; input?: string | Buffer; optional?: boolean; wait?: number } = {},
) {
  const settings: SpawnSyncOptionsWithStringEncoding = {
    encoding: 'utf8',
    env: cleanEnv,
    windowsHide: true,
    timeout: options.wait ?? 300000,
    maxBuffer: 4 * 1024 * 1024,
  }
  if (options.input !== undefined) settings.input = options.input
  if (options.cwd) settings.cwd = options.cwd
  const result = spawnSync('docker', args, settings)
  if (result.status !== 0) {
    if (options.optional) return ''
    throw new Error(
      'Docker ' +
        (args[0] ?? 'operation') +
        ' failed. Verify the local daemon, version and service health.',
    )
  }
  return result.stdout.trim()
}
export function localEngine() {
  if (process.env.DOCKER_HOST && !/^(unix|npipe):\/\//.test(process.env.DOCKER_HOST))
    throw new Error('A local Docker engine is required')
  const endpoint = execute(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
  if (!/^(unix|npipe):\/\//.test(endpoint)) throw new Error('Switch to a local Docker context')
  const details = execute(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
  if (details !== 'linux/amd64') throw new Error('A Linux amd64 Docker engine is required')
  execute(['compose', 'version', '--short'])
}
const inspect = (name: string) =>
  execute(['image', 'inspect', '--format', '{{.Id}}', name], { optional: true })
export function runningImage(id: string, reference: string) {
  if (!/^[0-9a-f]{12,64}$/.test(id)) return false
  const expected = inspect(reference)
  return (
    /^sha256:[0-9a-f]{64}$/.test(expected) &&
    execute(['container', 'inspect', '--format', '{{.Image}} {{.State.Running}}', id]) ===
      expected + ' true'
  )
}
export function localTag(name: string) {
  const info = base[name]
  if (!info) throw new Error('Missing pinned image')
  return 'crawlfoundry.local/' + name + ':' + info.id.slice(7, 23)
}
function baseImage(name: string, offline: boolean) {
  const info = base[name]
  if (!info) throw new Error('Missing pinned image')
  const tag = localTag(name)
  const ref = info.image + '@' + info.manifest
  const local = inspect(tag)
  if (pinnedImage(info, local)) return tag
  if (local) throw new Error('Unexpected local tag for ' + name)
  const find = () => {
    if (inspect(info.id) === info.id) return info.id
    return [ref, info.image].find((item) => pinnedImage(info, inspect(item)))
  }
  let source = find()
  if (!source) {
    if (offline) throw new Error('The offline image store is missing ' + name)
    execute(['pull', '--platform', 'linux/amd64', ref], { wait: 900000 })
    source = find()
  }
  if (!source) throw new Error('Image identity mismatch for ' + name)
  if (inspect(tag)) throw new Error('Unexpected local tag for ' + name)
  execute(['tag', source, tag])
  if (!pinnedImage(info, inspect(tag))) throw new Error('Image changed while tagging ' + name)
  return tag
}

export function trackingImage(offline: boolean) {
  const info = base.umami
  if (info?.image !== 'ghcr.io/umami-software/umami:3.5.1') throw new Error('Wrong tracking version')
  const tag = baseImage('umami', offline)
  if (
    execute(['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', tag]) !== 'linux/amd64' ||
    !pinnedImage(info, inspect(tag))
  )
    throw new Error('Unverified tracking image')
  return tag
}

export function checkTrackingContainer(id: string, network: string) {
  const info = base.umami
  const format =
    '{{.Image}} {{.State.Running}} {{.HostConfig.PublishAllPorts}} ' +
    '{{if .HostConfig.PortBindings}}published{{else}}private{{end}} ' +
    '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}'
  const result = execute(['container', 'inspect', '--format', format, id])
  if (
    !info ||
    ![info.id, info.manifest].some((digest) => result === digest + ' true false private ' + network)
  )
    throw new Error('Review the running tracking image, ports and networks')
}

// BuildKit's incremental directory transfer can keep stale files when a
// restored bundle has identical names, sizes and timestamps. Send all bytes.
function buildContext(dir: string) {
  const packed = spawnSync('tar', ['-cf', '-', '.'], {
    cwd: dir,
    env: { ...cleanEnv, TAR_OPTIONS: '' },
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 128 * 1024 * 1024,
  })
  if (packed.status !== 0 || !packed.stdout.length)
    throw new Error('Cannot archive the Docker build context. Check tar and bundle size.')
  return packed.stdout
}

export function buildImages(offline: boolean, mode: 'caddy' | 'nginx', previous?: string) {
  if (sourceDigest(join(images, 'app', 'web')) !== release.web) throw new Error('Web build mismatch')
  const proof = process.env.CF_RELEASE_EVIDENCE
  const key = process.env.CF_RELEASE_PUBLIC_KEY
  if (proof !== undefined || key !== undefined) {
    if (!proof || !key) throw new Error('Provide both a release record and an independent public key')
    const data = signedRelease(proof, key, import.meta.dirname, release)
    if (
      previous !== undefined &&
      (data.previousVersion !== previous ||
        data.version.localeCompare(previous, 'en', { numeric: true }) <= 0 ||
        !release.predecessors.some(
          (p) => p.version === previous && !p.fixture && p.webCompatible && p.schema <= release.schema,
        ))
    )
      throw new Error('Require signed upgrade evidence for the installed version')
    const pinned: Record<string, string> = {}
    for (const name of ['app', 'worker', 'browser', 'postgres', 'valkey', 'proxy'] as const) {
      if (name === 'proxy' && mode !== 'caddy') continue
      const ref = data.images[name]
      const service = name === 'proxy' ? 'caddy' : name
      if (!inspect(ref)) {
        if (offline) throw new Error('Signed image missing for ' + name)
        execute(['pull', '--platform', 'linux/amd64', ref], { wait: 900000 })
      }
      if (execute(['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', ref]) !== 'linux/amd64')
        throw new Error('Wrong platform for ' + name)
      if (name === 'app' || name === 'worker' || name === 'browser') {
        if (
          execute([
            'image',
            'inspect',
            '--format',
            '{{index .Config.Labels "org.crawlfoundry.source"}}',
            ref,
          ]) !== release.images[name]
        )
          throw new Error('Signed image mismatch')
      } else {
        const expected = base[service]
        if (!pinnedReference(expected, ref, inspect(ref))) throw new Error('Base image mismatch')
      }
      pinned['CF_' + service.toUpperCase() + '_IMAGE'] = ref
    }
    return pinned
  }
  console.warn('Using a local source build without a signed release record.')
  const pinned: Record<string, string> = {}
  for (const service of ['postgres', 'valkey', ...(mode === 'caddy' ? ['caddy'] : [])]) {
    pinned['CF_' + service.toUpperCase() + '_IMAGE'] = baseImage(service, offline)
  }
  const node = baseImage('node', offline)
  for (const [name, checksum] of Object.entries(release.images)) {
    const dir = join(images, name)
    if (sourceDigest(dir) !== checksum) throw new Error('Unexpected build content for ' + name)
    const tag = 'crawlfoundry.local/' + name + ':' + checksum.slice(0, 20)
    const label = 'org.crawlfoundry.source'
    const fingerprint = () =>
      execute(['image', 'inspect', '--format', '{{index .Config.Labels "' + label + '"}}', tag], {
        optional: true,
      })
    if (fingerprint() !== checksum) {
      if (inspect(tag)) throw new Error('Local image does not match the selected release')
      console.log('Building ' + name)
      execute(
        [
          'build',
          '--pull=false',
          '--network=none',
          '--build-arg',
          'BASE=' + node,
          '--label',
          label + '=' + checksum,
          '-t',
          tag,
          '-',
        ],
        { input: buildContext(dir), wait: 900000 },
      )
    }
    if (fingerprint() !== checksum) throw new Error('Unverified image ' + name)
    pinned['CF_' + name.toUpperCase() + '_IMAGE'] = tag
  }
  return pinned
}
