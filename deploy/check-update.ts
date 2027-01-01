import { existsSync, lstatSync, readFileSync, realpathSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { backupHealth } from '@crawlfoundry/contracts/session'
import { Notes, StableNotes, type updateBlock } from '@crawlfoundry/contracts/update-notice'
import { signedRelease } from './attestation.ts'
import type { Installation } from './config.ts'
import { Release, upgradeFrom } from './manifest.ts'
import { crawlTemplate } from './crawl-template.ts'
import { atomicFile } from './files.ts'
import { serviceDigest } from './hash.ts'
import { updateEvidence } from './update-index.ts'
import { capturing, stopFirst } from './wal-session.ts'

import { signedPredecessor } from './release-predecessor.ts'
import { matchesSource, sourceInstructions, type SourceProbe } from './source-release.ts'
import { definitionMode, labFiles, optionalFiles, type OptionalServices } from './optional-services.ts'

export { Notes }

function completeNotes(info: z.infer<typeof Notes> | null): info is z.infer<typeof StableNotes> {
  return StableNotes.safeParse(info).success
}

export function readStableNotes(bundle: string) {
  try {
    const file = join(bundle, 'templates/release-notes.json')
    return StableNotes.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    throw new Error(
      'Check the release notes for the date, update class, downtime and all five lists in German and English.',
    )
  }
}

const timestamp = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive()).nullable()
const Status = z.object({
  installed: z.boolean(),
  paused: z.boolean(),
  schema: z.int().positive(),
  pending: z.int().nonnegative(),
  reserved: z.string().regex(/^\d+$/),
  backupAt: timestamp,
  verifiedAt: timestamp,
  failedAt: timestamp,
})

function blocker(status: Record<string, unknown>, schema: number) {
  if (!status.installed || status.paused)
    return { reason: 'setup', next: 'Complete setup or recovery before updating.' } as const
  if (status.schema !== schema)
    return {
      reason: 'schema',
      next: 'Check the installed schema against the required predecessor.',
    } as const
  if (status.pending !== 0 || status.reserved !== '0')
    return {
      reason: 'orders',
      next: 'Finish outstanding work and reconcile reservations before updating.',
    } as const
  return null
}

export function updateBlocker(status: Record<string, unknown>, schema: number) {
  return blocker(status, schema)?.next ?? null
}

type Services = OptionalServices & Pick<Installation, 'home' | 'mode' | 'siteCrawl' | 'fastStart'>
// Digests of the files a source build delivered to its installation (source-build.ts).
export type Delivered = Readonly<Record<string, string>>

// Pin both ends of each supported template change.
export function serviceFileMatches(
  name: string,
  installed: string,
  template: string,
  delivered: Delivered = {},
) {
  if (installed === template) return true
  const hash = serviceDigest(installed)
  if (delivered[name] === hash) return true
  const target = serviceDigest(template)
  if (name === 'nginx.yaml')
    return (
      target === 'b145c8580d372dfa5a8c5d513298653d406ce2b4e5c610b6d6c51f0af86bfb3f' &&
      hash === 'b8fbc4b0888fdb966370ce53a1a79666c80135a8df00882de41e70007dc48d54'
    )
  if (name === 'suggestions.yaml')
    return (
      target === 'd66b47590e666131efe82adaf8e06c05e5cae86c5ebd2570eb19b0f7ad1aff09' &&
      hash === 'dfa0b89b8bf3ebc2b47ae7a38e2dee96f2e5b0ee3a1c6ec764f8f6af9c6a4667'
    )
  if (name === 'agent.yaml')
    return (
      target === '4249c15ffbe92c2134c4ffa263a0e0abc8c61abc5032ecfa57d3f61815860314' &&
      (hash === 'b2276301e4943f4610c9eefd5c83e641efe0194d3e4f8a0727bd2a129c4f0073' ||
        hash === '1cc6b9523f7ac09a3da653f4369aa121d4dced624ea9a59b905294ea184e1b5f' ||
        hash === '70ff56f5d4a893633eed775013bd6f5b8901575f333a28c169ca2faf7c1acf6f')
    )
  if (name === 'renderer.yaml')
    return (
      target === '24ad7cc2d985ac190f89c43d31b0e826fd56044659b8408179ecda2d074bbde6' &&
      (hash === '2b0505dc484a136e56678ee6a4b5b93e827410d6a051e674677d0ddd5155bc7d' || hash === target)
    )
  return (
    name === 'compose.yaml' &&
    target === 'd44b5fd0eb80c7b24fc08023371252b631c79a9be52d66ad7758483efed0a3ff' &&
    // Schema 641, backups, renderer state, then computer support.
    (hash === 'c8c09954b307ea2bddc63475fde71e2ce96afda29e64d88f4c55cf6b732501b2' ||
      hash === 'ea56743ffbb69da2d51e6d74748e70b15fb0a4ede4b23e9d6dac8f4774feee0f' ||
      hash === 'ec4b4d2f9f5585f11ee372a6006536918330a0eb005df86e46848cf60092e6b1' ||
      hash === '53ce2045c66ad02f57d52ec4f7adca65125f435280183008ab0f04a07f892cd7')
  )
}
const serviceFiles = (i: Services) => [
  'compose.yaml',
  'preview.yaml',
  i.mode + '.yaml',
  ...optionalFiles(i),
]
const startFiles = (i: Services) => (i.fastStart ? ['start.yaml'] : [])
// Whether an update would leave every service file as it is.
export function currentServices(i: Services, templates: string) {
  const names = [
    ...serviceFiles(i),
    ...(i.lab ? labFiles(i) : []),
    ...startFiles(i),
    ...(i.siteCrawl ? ['site-crawl.yaml'] : []),
  ]
  return names.every((name) => {
    if (!lstatSync(join(i.home, name), { throwIfNoEntry: false })?.isFile()) return false
    const [installed, next] = [i.home, templates].map((dir) => readFileSync(join(dir, name), 'utf8'))
    return installed === next
  })
}
export function changedServices(i: Services, templates: string, delivered: Delivered = {}) {
  const names = [...serviceFiles(i), ...(delivered['start.yaml'] ? startFiles(i) : [])]
  const changed = names.filter(
    (name) =>
      !serviceFileMatches(
        name,
        readFileSync(join(i.home, name), 'utf8'),
        readFileSync(join(templates, name), 'utf8'),
        delivered,
      ),
  )
  return crawlTemplate(i, templates, 'check', delivered) ? changed : [...changed, 'site-crawl.yaml']
}
export const sameServices = (i: Services, templates: string, delivered: Delivered = {}) =>
  !changedServices(i, templates, delivered).length

// Any file can change between two commits, also one of a service that is switched off. Only files
// the installation still holds as its build delivered them are replaced.
export function renewDelivered(home: string, templates: string, delivered: Delivered) {
  for (const [name, digest] of Object.entries(delivered)) {
    const [installed, next] = [home, templates].map((dir) => join(dir, name))
    if (!installed || !next || !existsSync(installed) || !existsSync(next)) continue
    if (!lstatSync(installed).isFile()) continue
    const [before, after] = [installed, next].map((file) => readFileSync(file, 'utf8'))
    if (before !== after && serviceDigest(String(before)) === digest)
      atomicFile(installed, String(after), definitionMode(name))
  }
}

// Recheck the installed selection, including a renderer temporarily detached for the update.
export function upgradeServices(i: Services, templates: string, delivered: Delivered = {}) {
  if (!sameServices(i, templates, delivered) || !crawlTemplate(i, templates, 'upgrade', delivered))
    throw new Error('Review changed service definitions before updating')
  const replace = (name: string) =>
    atomicFile(join(i.home, name), readFileSync(join(templates, name), 'utf8'), definitionMode(name))
  // A release pins each supported change above.
  renewDelivered(i.home, templates, delivered)
  replace('compose.yaml')
  if (i.mode === 'nginx') replace('nginx.yaml')
  if (i.renderer) replace('renderer.yaml')
  if (i.lab)
    for (const name of labFiles(i)) {
      if (!existsSync(join(i.home, name))) replace(name)
    }
  if (i.agentKeyMode) replace('agent.yaml')
  // A disabled suggestions service can leave a shipped file in the installation.
  const name = 'suggestions.yaml'
  const path = join(i.home, name)
  if (existsSync(path) && lstatSync(path).isFile() && existsSync(join(templates, name))) {
    const installed = readFileSync(path, 'utf8')
    const next = readFileSync(join(templates, name), 'utf8')
    if (installed !== next && serviceFileMatches(name, installed, next)) replace(name)
  }
}

type Local = Services & {
  version: string
  images: Partial<Installation['images']> & { CF_POSTGRES_IMAGE: string }
}

export function releaseAutomation(previousVersion: string, info: z.infer<typeof Notes>, now: number) {
  if (
    !completeNotes(info) ||
    info.automation === 'manual' ||
    Date.parse(info.published) > now ||
    info.version.localeCompare(previousVersion, 'en', { numeric: true }) <= 0
  )
    return 'manual'
  const [major, minor] = previousVersion.split('.')
  const [nextMajor, nextMinor] = info.version.split('.')
  const patch = info.automation === 'patch'
  if (major !== nextMajor || (minor === nextMinor) !== patch) return 'manual'
  for (const n of [info.en, info.de]) {
    if (
      n.steps.length ||
      n.breaking.length ||
      (patch ? n.features.length || !(n.fixes.length || n.security.length) : !n.features.length)
    )
      return 'manual'
  }
  return info.automation
}

function installed(i: Local, record: ReturnType<typeof signedRelease>) {
  const { images } = i
  return (
    record.version === i.version &&
    record.images.app === images.CF_APP_IMAGE &&
    record.images.worker === images.CF_WORKER_IMAGE &&
    record.images.browser === images.CF_BROWSER_IMAGE &&
    record.images.postgres === images.CF_POSTGRES_IMAGE &&
    record.images.valkey === images.CF_VALKEY_IMAGE &&
    (i.mode !== 'caddy' || record.images.proxy === images.CF_CADDY_IMAGE)
  )
}

// Pin the successful installation, independently of newer offers accepted for preview.
export const installedBundle = (home: string) => join(home, 'installed-bundle')

export function activeController(i: Installation, starter: z.infer<typeof Release>) {
  try {
    const key = process.env.CF_RELEASE_PUBLIC_KEY
    if (!key || i.version.localeCompare(starter.version, 'en', { numeric: true }) <= 0)
      throw new Error('Require a newer signed installation')
    const root = join(realpathSync(i.home), 'updates', i.version)
    const bundle = join(root, 'dist')
    const proof = join(root, 'evidence')
    const metadata = join(bundle, 'images/release.json')
    const controller = join(bundle, 'cf.mjs')
    if (
      realpathSync(bundle) !== bundle ||
      realpathSync(proof) !== proof ||
      realpathSync(metadata) !== metadata ||
      updateEvidence.some((name) => !lstatSync(join(proof, name)).isFile()) ||
      !lstatSync(installedBundle(i.home)).isFile() ||
      !lstatSync(controller).isFile()
    )
      throw new Error('Expected the local installed controller')
    const manifest = Release.parse(JSON.parse(readFileSync(metadata, 'utf8')))
    const record = signedRelease(proof, key, bundle, manifest)
    if (
      readFileSync(installedBundle(i.home), 'utf8') !== record.bundle ||
      !installed(i, record) ||
      manifest.schema !== starter.schema ||
      !isDeepStrictEqual(manifest.migrations, starter.migrations) ||
      !sameServices(i, join(bundle, 'templates'))
    )
      throw new Error('Unexpected installed package')
    return { controller, evidence: proof }
  } catch {
    throw new Error('Use the verified controller matching the installed version')
  }
}

function eligible(
  i: Local,
  info: z.infer<typeof Notes> | null,
  release: z.infer<typeof Release>,
  key: string,
  env: NodeJS.ProcessEnv,
) {
  const bundle = env.CF_PREDECESSOR_DIST
  const proof = env.CF_PREDECESSOR_EVIDENCE
  if (!bundle || !proof || !info || releaseAutomation(i.version, info, Date.now()) === 'manual')
    return false
  try {
    const old = signedPredecessor(bundle, proof, key, release.version, release.migrations)
    return old.schema === release.schema && installed(i, old)
  } catch {
    return false
  }
}

type Preview = {
  automation?: 'manual' | 'patch' | 'feature'
  policy?: 'manual' | 'patch' | 'feature'
  matchesPolicy?: boolean
  current: string
  compatibility: 'unknown' | 'blocked' | 'compatible'
  reason?: z.infer<typeof updateBlock>
  next: string
  target?: string
  targetSchema?: number
  requiredVersion?: string
  fromSource?: true
  notes?: z.infer<typeof Notes> | null
  notesStatus?: 'unknown'
  schema?: number
  backup?: ReturnType<typeof backupHealth>['status']
  backupAt?: number | null
  verifiedAt?: number | null
}

function automationFor(
  i: Local,
  state: Pick<Preview, 'notes' | 'fromSource' | 'backup' | 'verifiedAt' | 'schema'>,
  release: z.infer<typeof Release>,
  key: string,
  env: NodeJS.ProcessEnv,
) {
  const choice = env.CF_UPDATE_POLICY
  const policy = choice === 'patch' || choice === 'feature' ? choice : 'manual'
  const automation =
    !state.fromSource &&
    state.backup === 'verified' &&
    state.verifiedAt != null &&
    state.verifiedAt <= Date.now() &&
    state.schema === release.schema &&
    eligible(i, state.notes ?? null, release, key, env)
      ? (state.notes?.automation ?? 'manual')
      : 'manual'
  return { policy, automation, matchesPolicy: automation !== 'manual' && policy === automation } as const
}

// Only the installed controller may run. Treat the candidate as data, including its notes.
export function checkUpdate(
  i: Local,
  bundle: string,
  proof: string | undefined,
  key: string | undefined,
  readStatus: () => Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
  probe?: SourceProbe,
): Preview {
  const current = i.version
  if (!proof || !key)
    return {
      current,
      compatibility: 'unknown',
      next: 'Supply release evidence and an independent public key.',
    }
  let release
  let evidence
  let info
  const templates = join(bundle, 'templates')
  try {
    release = Release.parse(JSON.parse(readFileSync(join(bundle, 'images', 'release.json'), 'utf8')))
    evidence = signedRelease(proof, key, bundle, release)
    const file = join(templates, 'release-notes.json')
    info = existsSync(file) ? Notes.parse(JSON.parse(readFileSync(file, 'utf8'))) : null
    if ((info && info.version !== release.version) || release.migrations.length !== release.schema)
      throw new Error('Release metadata mismatch')
  } catch {
    return {
      current,
      compatibility: 'blocked',
      next: 'Verify the package, release evidence and public key.',
    }
  }
  const target = {
    current,
    target: release.version,
    targetSchema: release.schema,
    notes: info,
    ...(!completeNotes(info) && { notesStatus: 'unknown' as const }),
  }
  const previous = evidence.previousVersion
  if (previous.localeCompare(current, 'en', { numeric: true }) > 0 && upgradeFrom(release, previous))
    return {
      ...target,
      requiredVersion: previous,
      reason: 'intermediate',
      compatibility: 'blocked',
      next:
        'Preview the signed intermediate package ' +
        previous +
        ' with check-update and install it manually first. Keep the latest channel state.',
    }
  const source = upgradeFrom(release, current)
  if (previous !== current || !source)
    return {
      ...target,
      compatibility: 'blocked',
      reason: 'predecessor',
      next: 'Choose a newer release that supports this installation.',
    }
  const local = i.images.CF_APP_IMAGE?.startsWith('crawlfoundry.local/')
  if (local && !matchesSource(i, release, evidence.images.postgres, key, env, probe))
    return { ...target, compatibility: 'blocked', reason: 'source', next: sourceInstructions }
  if (!local && i.images.CF_POSTGRES_IMAGE !== evidence.images.postgres)
    return {
      ...target,
      compatibility: 'blocked',
      reason: 'postgres',
      next: 'Review the PostgreSQL image transition separately.',
    }
  try {
    if (!sameServices(i, templates))
      return {
        ...target,
        compatibility: 'blocked',
        reason: 'services',
        next: 'Review changed service definitions.',
      }
    const space = statfsSync(i.home)
    if (space.bavail * space.bsize < release.minimumFreeMiB * 1048576)
      return {
        ...target,
        compatibility: 'blocked',
        reason: 'space',
        next: 'Free space in the installation directory.',
      }
    const db = Status.parse(readStatus())
    const state = {
      ...target,
      ...(local && { fromSource: true as const }),
      schema: db.schema,
      backup: backupHealth(db, Date.now()).status,
      backupAt: db.backupAt,
      verifiedAt: db.verifiedAt,
    }
    const hold =
      blocker(db, source.schema) ??
      (capturing(i.home) ? ({ reason: 'wal', next: stopFirst } as const) : null)
    if (hold) return { ...state, compatibility: 'blocked', ...hold }
    return {
      ...state,
      ...automationFor(i, state, release, key, env),
      compatibility: 'compatible',
      next: 'Review the release steps and reserve a new backup path before a manual update.',
    }
  } catch {
    return {
      ...target,
      compatibility: 'unknown',
      next: 'Check local files and database status, then retry.',
    }
  }
}
