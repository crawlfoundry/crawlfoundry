import { RendererInactive } from '@crawlfoundry/contracts/provider-settings'
import { serviceFileMatches } from './check-update.ts'
import { AllowedOrigin } from '@crawlfoundry/core/connect-profile'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  copyFileSync,
  renameSync,
  existsSync,
  statfsSync,
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { z } from 'zod'
import { crawlTemplate } from './crawl-template.ts'
import { stageWeb } from './assets.ts'
import { atomicFile, localFile, recordFile } from './files.ts'
import { PreviewOrigin, Slot, previewNetwork } from '@crawlfoundry/contracts/fetch'
import { buildImages, templates, release, execute, localBuild, localTag } from './docker.ts'
import { installedSource, recordSource } from './source-build.ts'

import { ImageRef } from './attestation.ts'
import {
  checkMarketFiles,
  marketService,
  prepareProviders,
  ProviderSet,
  providerTemplates,
} from './providers.ts'
import { MapProfile } from '@crawlfoundry/contracts/documents'
import { Tracking } from './tracking.ts'
import { RendererImage, rendererReady, launchRenderer } from './renderer.ts'
import { definitionMode, optionalFiles } from './optional-services.ts'
import { proxyDefinition } from './proxy.ts'
import { derivedMailKey, derivedProviderKey } from './mail.ts'
const image = z.union([ImageRef, z.string().regex(/^crawlfoundry\.local\/[a-z]+:[0-9a-f]{16,20}$/)])
export const Mode = z.enum(['caddy', 'nginx'])
export const ConnectTicket = z
  .string()
  .regex(/^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/, 'Copy the complete command from Crawl Foundry')
export const Instance = z.strictObject({
  id: z.string().regex(/^cf[a-f0-9]{16}$/),
  origin: z.url(),
  mode: Mode,
  port: z.int().min(1).max(65535),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  epoch: z.uuid(),
  // Newer installations use start.yaml. The service definitions of older ones stay unchanged.
  fastStart: z.literal(true).optional(),
  // The proxy definition of this installation names the visitor's address itself.
  // Older ones would pass on whatever a visitor claims, so they stay without it.
  proxyAddress: z.literal(true).optional(),
  agentKeyMode: z.literal('isolated').optional(),
  agentSlots: z.int().min(1).max(8).optional(),
  cloud: z.literal(true).optional(),
  disconnected: z.enum(['local', 'cloud']).optional(),
  // The one-time code of install --connect. It is worthless after one hour.
  connectTicket: ConnectTicket.optional(),
  providers: ProviderSet.optional(),
  mapProfile: MapProfile.optional(),
  tracking: Tracking.optional(),
  lab: RendererImage.or(ImageRef).or(z.literal('auto')).optional(),
  renderer: RendererImage.optional(),
  // A local ID waiting for activation after an update or kept after a failed launch.
  rendererLocal: RendererImage.optional(),
  rendererState: RendererInactive.or(z.literal('auto')).optional(),
  // Site crawls of every workspace website through site-crawl.yaml (ADR 0008).
  siteCrawl: z.strictObject({ contact: z.email().max(254).optional() }).optional(),
  // Website changes through GitHub. The keys live only in the volume of the service.
  github: z.literal(true).optional(),
  preview: z
    .strictObject({
      organization: z.uuid(),
      origin: PreviewOrigin,
      slot: Slot,
      directory: z.string().regex(/^\/[a-zA-Z0-9_./-]+$/),
    })
    .optional(),
  images: z.strictObject({
    CF_APP_IMAGE: image,
    CF_WORKER_IMAGE: image,
    CF_BROWSER_IMAGE: image,
    CF_POSTGRES_IMAGE: image,
    CF_VALKEY_IMAGE: image,
    CF_CADDY_IMAGE: image.optional(),
  }),
})
export type Installation = z.infer<typeof Instance> & { home: string }
function requireCloudOrigin(origin: string) {
  if (!AllowedOrigin.safeParse(origin).success)
    throw new Error('Use a dedicated HTTPS origin on port 443 for Cloud')
}

export function connectSide(config: z.infer<typeof Instance>) {
  if (config.cloud) requireCloudOrigin(config.origin)
  const set = config.providers
  if (
    config.cloud
      ? config.disconnected || set?.connect || set?.external || set?.marketLibrary
      : set?.cloudMetrics
  )
    throw new Error('Review the Cloud installation and market profile')
  if (config.disconnected && (set?.connect || set?.external))
    throw new Error('Review the disconnected Connect profile')
  return config.providers?.connect?.side ?? config.disconnected
}
export function serviceMode(config: z.infer<typeof Instance>) {
  const side = connectSide(config)
  return config.cloud ? 'cloud' : side ? 'connect-' + side : 'selfhost'
}
export function address(input: string) {
  const url = new URL(input)
  if (
    url.origin !== input ||
    !url.hostname ||
    !/^[a-z0-9.-]+$/.test(url.hostname) ||
    url.hostname.startsWith('.') ||
    url.hostname.endsWith('.')
  )
    throw new Error('Enter a single origin without a path, credentials or trailing slash')
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('Use HTTPS or loopback HTTP')
  return {
    local,
    hostname: url.hostname,
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
    secure: url.protocol === 'https:',
  }
}
export function environment(config: z.infer<typeof Instance>) {
  const { origin, port } = config
  const mode = serviceMode(config)
  const { local, port: publicPort } = address(origin)
  const network = config.preview ? previewNetwork(config.preview.slot) : undefined
  const env = {
    ...(network && config.preview
      ? {
          CF_PREVIEW_ROOT: config.preview.directory,
          CF_PREVIEW_SLOT: config.preview.slot,
          CF_PREVIEW_SUBNET: network.subnet,
          CF_PREVIEW_SITE: network.site,
          CF_PREVIEW_BROWSER: network.browser,
          CF_PREVIEW_DNS: network.dns,
          CF_PREVIEW_ORIGIN: config.preview.origin,
        }
      : {}),
    ...config.images,
    ...(config.rendererState && config.rendererState !== 'auto'
      ? { CF_JAVASCRIPT_STATE: config.rendererState }
      : {}),
    ...(config.renderer ? { CF_RENDER_IMAGE: config.renderer } : {}),
    ...(config.siteCrawl?.contact ? { CF_CRAWL_CONTACT: config.siteCrawl.contact } : {}),
    CF_ORIGIN: origin,
    ...(config.mapProfile && { CF_MAP_PROVIDER: config.mapProfile.provider }),
    ...(config.mapProfile?.provider === 'google' && {
      CF_MAP_BROWSER_KEY: config.mapProfile.browserKey,
      CF_MAP_MAX_USD: config.mapProfile.maximumUsd,
    }),
    CF_EPOCH: config.epoch,
    ...(config.agentSlots !== undefined && { CF_AGENT_SLOTS: String(config.agentSlots) }),
    ...(mode !== 'selfhost' && { CF_SERVICE_MODE: mode }),
    ...(config.proxyAddress && { CF_PROXY_ADDRESS: '1' }),
    ...(config.disconnected && { CF_CONNECT_DISABLED: '1' }),
    ...(config.connectTicket && { CF_CONNECT_TICKET: config.connectTicket }),
    ...(config.providers ? { CF_PROVIDER_SET: config.providers.id } : {}),
    ...(config.providers?.connect ? { CF_CONNECT_PROFILE: config.providers.connect.id } : {}),
    ...(config.providers?.direct ? { CF_SUGGESTION_SOURCE: config.providers.direct } : {}),
    // Keep the previous .env exact during an upgrade. Its recovery command also
    // opens the new instance.json and rejects unknown fields.
    ...(!/^0\.0\.[0-3]$/.test(config.version) &&
      config.providers?.suggestions &&
      !marketService(config.providers) &&
      !mode.startsWith('connect-') && { CF_FREE_RESEARCH: '1' }),
    ...(config.tracking?.state === 'enabled'
      ? { CF_TRACKING_ID: config.tracking.id, CF_UMAMI_IMAGE: localTag('umami') }
      : {}),
    CF_BIND: local ? '127.0.0.1' : '0.0.0.0',
    CF_PORT: publicPort,
    CF_UPSTREAM: port,
  }
  return Object.entries(env)
    .map(([k, v]) => k + '=' + v + '\n')
    .join('')
}
export function configure(home: string, config: z.infer<typeof Instance>) {
  atomicFile(join(home, '.env'), environment(config))
  atomicFile(join(home, 'instance.json'), JSON.stringify(config, null, 2) + '\n')
}
// While the next source build takes over, the files its predecessor delivered count as unchanged.
export const deliveredServices = (i: Installation) =>
  localBuild?.replaces?.installation === i.id
    ? (installedSource(i.home)?.services ?? localBuild.replaces.services ?? {})
    : {}
export function checkProviderFiles(
  i: Installation,
  mode: boolean | 'replace' | 'inspect' | 'staged' = false,
) {
  // An expired agreement must prevent a restart, but never prevent removal.
  if (mode !== 'replace') checkMarketFiles(i)
  const prepare = mode === true
  const delivered = deliveredServices(i)
  if (mode !== 'replace' && !crawlTemplate(i, templates, 'check', delivered))
    throw new Error('Review changed service definitions before enabling website crawls')
  const overlays = optionalFiles(i)
  if (!i.providers && !i.lab && !overlays.length) {
    const file = join(i.home, '.env')
    if (
      !prepare &&
      mode !== 'staged' &&
      existsSync(file) &&
      /^CF_PROVIDER_SET=/m.test(readFileSync(file, 'utf8'))
    )
      throw new Error('Review the environment for optional services')
    return
  }
  // The market worker of the installation account opens the provider
  // settings with a derived key. Older installations receive it here.
  const providerKey = join(i.home, 'secrets', 'providers-key')
  if (
    (i.providers?.cloudMetrics || providerTemplates(i.providers).includes('market-installation.yaml')) &&
    !existsSync(providerKey)
  ) {
    if (mode === 'inspect' || mode === 'staged')
      throw new Error('Review the missing provider key before continuing')
    localFile(
      providerKey,
      derivedProviderKey(readFileSync(join(i.home, 'secrets', 'signing'), 'utf8').trim(), i.epoch) +
        '\n',
      0o444,
    )
  }
  for (const name of [
    'compose.yaml',
    i.mode + '.yaml',
    ...(i.preview ? ['preview.yaml'] : []),
    ...overlays,
  ]) {
    const file = join(i.home, name)
    const source = readFileSync(join(templates, name), 'utf8')
    if (prepare && overlays.includes(name) && !existsSync(file))
      localFile(file, source, definitionMode(name))
    if (
      !lstatSync(file).isFile() ||
      !serviceFileMatches(name, readFileSync(file, 'utf8'), source, delivered)
    )
      throw new Error('Review changed service definitions before enabling optional services')
  }
  if (!prepare && mode !== 'staged' && readFileSync(join(i.home, '.env'), 'utf8') !== environment(i))
    throw new Error('Review the environment for optional services')
  if (i.providers?.google) {
    const proxy = proxyDefinition(i.mode, i.origin, i.port)
    const earlier = proxyDefinition(i.mode, i.origin, i.port, false)
    const file = join(i.home, proxy.name)
    if (
      !lstatSync(file).isFile() ||
      ![proxy.content, earlier.content].includes(readFileSync(file, 'utf8'))
    )
      throw new Error('Review the generated proxy configuration before enabling Google callbacks')
  }
}
export function prepare(
  home: string,
  origin: string,
  mode: 'caddy' | 'nginx',
  port: number,
  offline: boolean,
  initialize = false,
  profile: Pick<Installation, 'agentKeyMode' | 'disconnected' | 'cloud' | 'connectTicket'> = {},
): Installation {
  const { agentKeyMode, disconnected, cloud, connectTicket } = profile
  const { port: publicPort } = address(origin)
  if (cloud) requireCloudOrigin(origin)
  if (connectTicket && (cloud || disconnected))
    throw new Error('Use --connect only for a self-hosted installation')
  if (cloud && disconnected) throw new Error('Cannot combine Cloud and Connect')
  if (existsSync(home) || resolve(home) === resolve('.') || home.includes(',') || /[\r\n]/.test(home))
    throw new Error('Use a new empty installation path')
  if (mode === 'nginx' && port === publicPort) throw new Error('Use a distinct local upstream port')
  mkdirSync(dirname(home), { recursive: true, mode: 0o700 })
  const fs = statfsSync(dirname(home))
  if (fs.bavail * fs.bsize < release.minimumFreeMiB * 1048576)
    throw new Error('At least 2 GiB free disk space is required')
  const images = buildImages(offline, mode)
  const config = Instance.parse({
    id: 'cf' + randomBytes(8).toString('hex'),
    version: release.version,
    origin,
    mode,
    port,
    epoch: randomUUID(),
    fastStart: true,
    proxyAddress: true,
    agentKeyMode,
    disconnected,
    cloud,
    connectTicket,
    ...(initialize && !offline && !cloud && !disconnected && { siteCrawl: {} }),
    // Restores and offline installs need an explicit choice before contacting a tile service.
    ...((!initialize || offline || cloud) && { mapProfile: { provider: 'off' } }),
    images,
  })
  const destination = home
  home = join(dirname(home), '.provision-' + config.id)
  mkdirSync(home, { mode: 0o700 })
  const secrets = join(home, 'secrets')
  mkdirSync(secrets, { mode: 0o700 })
  stageWeb(home)
  // A new installation can buy data as soon as the operator enters an account in
  // the app. Restores, Cloud and Connect select their providers explicitly.
  if (initialize && !cloud && !disconnected)
    config.providers = prepareProviders(
      { home, epoch: config.epoch, origin },
      {
        external: true,
        ...(!offline && !connectTicket && { autocomplete: { direct: 'google-web' as const } }),
      },
    )
  configure(home, config)
  for (const file of ['compose.yaml', 'start.yaml', 'preview.yaml', 'site-crawl.yaml', mode + '.yaml'])
    copyFileSync(join(templates, file), join(home, file))
  for (const name of ['app', 'auth', 'worker', 'signing', 'postgres', 'migrate', 'valkey']) {
    const value = randomBytes(32).toString('hex')
    // Individual read-only file mounts are exposed only inside their designated containers.
    localFile(join(secrets, name), value + '\n', 0o444)
    if (name === 'signing')
      localFile(join(secrets, 'mail'), derivedMailKey(value, config.epoch) + '\n', 0o444)
    if (name === 'valkey')
      localFile(
        join(secrets, 'valkeyconf'),
        'requirepass ' +
          value +
          '\nsave ""\nappendonly no\nmaxmemory 64mb\nmaxmemory-policy allkeys-lru\n',
        0o444,
      )
  }
  const proxy = proxyDefinition(mode, origin, port)
  localFile(join(home, proxy.name), proxy.content, proxy.mode)
  if (config.mapProfile) copyFileSync(join(templates, 'maps.yaml'), join(home, 'maps.yaml'))
  if (config.agentKeyMode) copyFileSync(join(templates, 'agent.yaml'), join(home, 'agent.yaml'))
  if (config.providers) checkProviderFiles({ home, ...config }, true)
  if (localBuild) recordSource(home, localBuild, templates)
  if (initialize) {
    localFile(join(home, 'initializing'), config.id)
    recordFile(join(home, 'database-pending'), config.epoch)
  }
  if (existsSync(destination)) throw new Error('Installation directory already exists')
  renameSync(home, destination)
  return { home: destination, ...config }
}
export function open(home: string): Installation {
  for (const path of [home, join(home, 'secrets')]) {
    const stat = lstatSync(path)
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
    )
      throw new Error('Protect the installation and secret directories with mode 0700')
  }
  const config = Instance.parse(JSON.parse(readFileSync(join(home, 'instance.json'), 'utf8')))
  connectSide(config)
  address(config.origin)
  return { ...config, home }
}
export const composeArgs = (i: Installation) => [
  'compose',
  '--project-name',
  i.id,
  '--env-file',
  '.env',
  '-f',
  'compose.yaml',
  '-f',
  i.mode + '.yaml',
  ...(i.fastStart ? ['-f', 'start.yaml'] : []),
  ...providerTemplates(i.providers).flatMap((name) => ['-f', name]),
  ...(i.tracking?.state === 'enabled' ? ['-f', 'tracking.yaml'] : []),
  ...(i.renderer ? ['-f', 'renderer.yaml'] : []),
  ...(i.mapProfile ? ['-f', 'maps.yaml'] : []),
  ...(i.preview ? ['-f', 'preview.yaml'] : []),
  ...(i.siteCrawl ? ['-f', 'site-crawl.yaml'] : []),
  ...(i.github ? ['-f', 'github.yaml'] : []),
  ...(i.agentKeyMode ? ['-f', 'agent.yaml'] : []),
]
export function compose(i: Installation, args: string[], input?: string) {
  return execute([...composeArgs(i), ...args], {
    cwd: i.home,
    ...(input !== undefined ? { input } : {}),
    wait: 600000,
  })
}
// The final checkpoint can outlast the grace period of the other services on a
// slow disk. A killed database has to replay its log at the next start.
export const stopDatabase = (i: Installation) => compose(i, ['stop', '--timeout', '300', 'postgres'])
// A readiness check never changes the installation.
export function rendererRuntime(i: Installation, start = false): Installation {
  if (!i.renderer) return i
  const check = start ? launchRenderer : rendererReady
  const ready = check(
    i.renderer,
    (args) => execute([...composeArgs(i), ...args], { cwd: i.home, wait: 60_000 }),
    (args) => execute(args, { wait: 10_000 }),
  )
  return ready ? i : { ...i, renderer: undefined }
}

export const inPostgres = ['exec', '-T', '-u', 'postgres', 'postgres']
export const psql = (i: Installation, sql: string[]) =>
  compose(
    i,
    [...inPostgres, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'crawl'],
    sql.join('\n') + '\n',
  )
