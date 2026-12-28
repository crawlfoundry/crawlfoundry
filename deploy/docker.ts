import { operatorRefusal } from '@crawlfoundry/contracts/operator-refusal'
import { signedRelease } from './attestation.ts'
import { sourceDigest } from './hash.ts'
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { pinnedImage, pinnedReference, Published, Release, Upstream, upgradeFrom } from './manifest.ts'
import { readSourceBuild } from './source-build.ts'
export { Release } from './manifest.ts'

export const templates = join(import.meta.dirname, 'templates')
const images = join(import.meta.dirname, 'images')
const base = Upstream.parse(JSON.parse(readFileSync(join(templates, 'images.json'), 'utf8')))
export const release = Release.parse(JSON.parse(readFileSync(join(images, 'release.json'), 'utf8')))
// Present in the published installer image only.
const lock = join(images, 'published.json')
const published = existsSync(lock) ? Published.parse(JSON.parse(readFileSync(lock, 'utf8'))) : undefined
const platforms: string[] = published?.platforms ?? ['linux/amd64']

if (release.migrations.length !== release.schema) throw new Error('Incomplete schema manifest')
// Signed and published packages never use the rules for somebody's own source build.
export const localBuild =
  published ||
  process.env.CF_RELEASE_EVIDENCE !== undefined ||
  process.env.CF_RELEASE_PUBLIC_KEY !== undefined
    ? undefined
    : readSourceBuild(import.meta.dirname)
type Predecessor = { version: string; schema: number }
export function supports(version: string, schema: number, local?: Predecessor) {
  return (
    (version === local?.version && schema === local.schema) ||
    (version === release.version && schema === release.schema) ||
    release.predecessors.some((v) => v.version === version && v.schema === schema)
  )
}
export const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('CF_') && !key.startsWith('COMPOSE_')),
)
const operatorHints = new Map<string, string>([
  [
    operatorRefusal.pairing,
    'Check the statement account and agreement against the fresh Connect pairing. Verify source retirement, recovery and the statement period.',
  ],
  [
    operatorRefusal.statement,
    'Compare the complete statement with the original Connect book, including amounts, refunds and chargebacks.',
  ],
  [operatorRefusal.recovery, 'Check the installation and complete recovery before continuing.'],
  [
    operatorRefusal.review,
    'Reconcile outstanding orders, reservations and conflicting records before retrying.',
  ],
  [
    operatorRefusal.unknown,
    'Check the command, operator permissions, database version and recovery state.',
  ],
])

export function execute(
  args: string[],
  options: {
    cwd?: string
    input?: string | Buffer
    optional?: boolean
    wait?: number
    failure?: string
  } = {},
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
    if (result.error && 'code' in result.error && result.error.code === 'ENOENT')
      throw new Error(
        'Docker was not found. Install Docker Desktop, or Docker Engine with the Compose plugin ' +
          '(https://docs.docker.com/get-started/get-docker/), and open a new terminal.',
      )
    if (options.optional) return ''
    if (
      args[0] === 'run' &&
      args.at(-1) === 'src/operator.mjs' &&
      result.status === 1 &&
      !result.error &&
      !result.signal &&
      result.stdout === ''
    ) {
      const hint = operatorHints.get(result.stderr)
      if (hint) throw new Error('Local operation refused. ' + hint)
    }
    if (result.stderr?.includes('all predefined address pools have been fully subnetted'))
      throw new Error(
        'Docker has no free network ranges. Check unused networks or assign a non-overlapping address pool, then repeat the command.',
      )
    throw new Error(
      options.failure ??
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
  const details = execute(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'], {
    failure:
      'The Docker engine does not answer. Start Docker Desktop, or on Linux start the docker ' +
      'service and check that this account may use it. Then repeat the command.',
  })
  if (!platforms.includes(details))
    throw new Error(
      'This package supports ' +
        platforms.join(' and ') +
        '. The Docker engine reports ' +
        details +
        '.',
    )
  execute(['compose', 'version', '--short'], {
    failure: 'Docker Compose is missing. Install the Compose plugin and repeat the command.',
  })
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
// A vault accepts only the database engine bundled with the matching controller.
export function postgresImageId(ref: string) {
  const id = inspect(ref)
  if (!base.postgres || !pinnedImage(base.postgres, id))
    throw new Error('Use the pinned PostgreSQL image')
  return id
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
  if (execute(['version', '--format', '{{.Server.Arch}}']) !== 'amd64')
    throw new Error('Internal tracking currently requires an amd64 Docker engine')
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

const repository = (ref: string) => ref.slice(0, ref.lastIndexOf('/'))
// An installation from published images continues with the same publisher only.
export const samePublisher = (ref: string) =>
  !!published && repository(ref) === repository(published.images.app)

// A separately signed source bundle has its own image evidence.
export const publishedRenderer =
  published?.renderer &&
  published.rendererSource &&
  !process.env.CF_RELEASE_EVIDENCE &&
  samePublisher(published.renderer) &&
  published.renderer.startsWith(repository(published.images.app) + '/renderer@')
    ? { reference: published.renderer, source: published.rendererSource }
    : undefined

// The verified installer image names every other image by digest, so Docker
// itself rejects any other content. Compose downloads all of them in parallel.
function publishedImages(refs: z.infer<typeof Published>['images'], offline: boolean, mode: string) {
  const names = (Object.keys(refs) as (keyof typeof refs)[]).filter(
    (name) => name !== 'caddy' || mode === 'caddy',
  )
  const present = () =>
    execute(['image', 'inspect', '--format', '{{.Id}}', ...names.map((name) => refs[name])], {
      optional: true,
    })
  if (!present()) {
    if (offline) throw new Error('Load all images of this release before an offline installation')
    console.log('Downloading images')
    const services = Object.fromEntries(names.map((name) => [name, { image: refs[name] }]))
    execute(['compose', '--project-name', 'crawlfoundry-images', '-f', '-', 'pull', '--quiet'], {
      input: JSON.stringify({ services }),
      wait: 1800000,
      failure: 'The images could not be downloaded. Check the connection and repeat the command.',
    })
    if (!present()) throw new Error('Incomplete image download')
  }
  return Object.fromEntries(names.map((name) => ['CF_' + name.toUpperCase() + '_IMAGE', refs[name]]))
}

export function buildImages(offline: boolean, mode: 'caddy' | 'nginx', previous?: string) {
  if (sourceDigest(join(images, 'app', 'web')) !== release.web) throw new Error('Web build mismatch')
  const proof = process.env.CF_RELEASE_EVIDENCE
  const key = process.env.CF_RELEASE_PUBLIC_KEY
  if (proof !== undefined || key !== undefined) {
    if (!proof || !key) throw new Error('Provide both a release record and an independent public key')
    const data = signedRelease(proof, key, import.meta.dirname, release)
    if (previous !== undefined && (data.previousVersion !== previous || !upgradeFrom(release, previous)))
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
  if (published) return publishedImages(published.images, offline, mode)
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
          ...(name === 'app' ? ['--build-arg', 'PG=' + pinned.CF_POSTGRES_IMAGE] : []),
          '--label',
          label + '=' + checksum,
          '-t',
          tag,
          '-',
        ],
        { input: buildContext(dir), wait: 900000 },
      )
      if (fingerprint() !== checksum) throw new Error('Unverified image ' + name)
    }
    pinned['CF_' + name.toUpperCase() + '_IMAGE'] = tag
  }
  return pinned
}
