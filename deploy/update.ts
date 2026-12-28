import { optionalBackup, provisionBackupKey, startBackups, stopBackups } from './backup-host.ts'
import { existsSync, readFileSync, unlinkSync, statfsSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { z } from 'zod'
import { rendererUpgrade } from './renderer.ts'
import { stageWeb } from './assets.ts'
import { isDeepStrictEqual } from 'node:util'
import { keyFrom, unlock } from './archive.ts'
import { atomicFile } from './files.ts'
import { sourceDigest } from './hash.ts'
import {
  checkProviderFiles,
  compose,
  configure,
  deliveredServices,
  environment,
  Instance,
  open,
  type Installation,
} from './config.ts'
import { providerServices } from './providers.ts'
import { stopAgent } from './agent.ts'
import { requireRepositoryIdle } from './sandbox/prepare.ts'
import { requireWalIdle } from './wal-session.ts'
import {
  automaticUpdateReady,
  control,
  diagnose,
  up,
  databaseOnly,
  inspectSource,
  installRenderer,
  refreshAgentRole,
} from './control.ts'
import { matchesSource, sourceInstructions } from './source-release.ts'
import { installedSource, localPredecessor, recordSource, Source, sourceOf } from './source-build.ts'
import { checkTracking } from './tracking-control.ts'
import {
  buildImages,
  localBuild,
  publishedRenderer,
  release,
  samePublisher,
  supports,
  templates,
} from './docker.ts'
import { backup, verifyArchive } from './recovery.ts'
import {
  changedServices,
  currentServices,
  installedBundle,
  renewDelivered,
  sameServices,
  updateBlocker,
  upgradeServices,
} from './check-update.ts'

const Upgrade = z.strictObject({
  before: Instance,
  after: Instance,
  path: z.string().min(1),
  phase: z.enum(['prepare', 'migrate', 'start']),
  automatic: z.literal(true).optional(),
  bundle: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  // A build from source is resumed with the package it began with.
  builds: z.strictObject({ from: Source.optional(), to: Source }).optional(),
  at: z.int().positive(),
  fingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
type Upgrade = z.infer<typeof Upgrade>
const installedBuild = (home: string) => {
  const source = installedSource(home)
  return source && sourceOf(source)
}
const stateFile = (i: Installation) => join(i.home, 'update.json')
export const updating = (i: Installation) => existsSync(stateFile(i))

type Predecessor = { version: string; schema: number } | undefined

// Names what stops the update of a source build before anything is checked for a single service.
function requireDelivered(i: Installation) {
  const delivered = deliveredServices(i)
  const changed = changedServices(i, templates, delivered)
  if (!changed.length) return
  throw new Error(
    'Review changed service definitions before updating: ' +
      changed.join(', ') +
      (Object.keys(delivered).length
        ? '. Move your own changes out of these files.'
        : '. The installation has no record of its original files and the package it was installed with is missing. ' +
          'Check out the commit you installed from, run "corepack pnpm install --frozen-lockfile", ' +
          '"corepack pnpm build" and "corepack pnpm package", return to the new commit and repeat the update.'),
  )
}

function plan(i: Installation, source: Predecessor, path: string, offline: boolean): Upgrade {
  const { home, ...before } = i
  if (source && localBuild?.replaces) requireDelivered(i)
  checkProviderFiles(i)
  checkTracking(i)
  if (!source)
    throw new Error(
      'This package does not support that predecessor' +
        (i.images.CF_APP_IMAGE.includes('@')
          ? ''
          : '. Update your own build with "node deploy/start.mjs --update" in the Git checkout.'),
    )
  const status = control(i, { action: 'status' })
  if (updateBlocker(status, source.schema))
    throw new Error('Check setup, schema, pending work and reservations before updating')
  if (existsSync(path)) throw new Error('Use a new archive path')
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  for (const folder of [home, dirname(path)]) {
    const space = statfsSync(folder)
    if (space.bavail * space.bsize < release.minimumFreeMiB * 1048576)
      throw new Error('Insufficient free space')
  }
  if (!sameServices(i, templates, deliveredServices(i)))
    throw new Error('Review changed service definitions before updating')
  if (
    i.images.CF_APP_IMAGE.includes('@') &&
    !process.env.CF_RELEASE_EVIDENCE &&
    !samePublisher(i.images.CF_APP_IMAGE)
  )
    throw new Error('Signed installations require a signed update')
  const images = buildImages(offline, i.mode, i.version)
  const after = Instance.parse({
    ...rendererUpgrade(before, !!publishedRenderer),
    images,
    version: release.version,
  })
  compose(i, ['config', '--quiet'])
  return Upgrade.parse({
    before,
    after,
    path,
    at: Date.now(),
    phase: 'prepare',
    ...(localBuild && { builds: { from: installedBuild(home), to: sourceOf(localBuild) } }),
    ...(after.images.CF_APP_IMAGE.includes('@') && { bundle: sourceDigest(import.meta.dirname) }),
  })
}

function validateUpgrade(
  i: Installation,
  state: Upgrade,
  source: Predecessor,
  path: string,
  offline: boolean,
) {
  const { home, ...installed } = i
  const old = { home, ...state.before }
  const current = { home, ...state.after }
  const expectedInstallation =
    (state.phase !== 'start' && isDeepStrictEqual(installed, state.before)) ||
    (state.phase !== 'prepare' && isDeepStrictEqual(installed, state.after))
  const signed = current.images.CF_APP_IMAGE.includes('@')
  const verified = signed ? buildImages(offline, current.mode, old.version) : undefined
  if (
    (state.bundle && (!signed || sourceDigest(import.meta.dirname) !== state.bundle)) ||
    (signed && state.phase !== 'prepare' && !state.fingerprint) ||
    (old.images.CF_APP_IMAGE.includes('@') && !signed) ||
    (verified &&
      Object.entries(verified).some(([k, v]) => v !== current.images[k as keyof typeof current.images]))
  )
    throw new Error('Resume with the same signed release')
  if (
    state.path !== path ||
    !isDeepStrictEqual(
      {
        ...rendererUpgrade(state.before, !!publishedRenderer),
        images: current.images,
        version: current.version,
      },
      state.after,
    ) ||
    !expectedInstallation ||
    current.version !== release.version ||
    !source ||
    (!signed &&
      Object.entries(release.images).some(
        ([name, sum]) =>
          current.images[('CF_' + name.toUpperCase() + '_IMAGE') as keyof typeof current.images] !==
          'crawlfoundry.local/' + name + ':' + sum.slice(0, 20),
      ))
  )
    throw new Error('Resume with the original package, installation and archive')
  const fromSource = signed && !old.images.CF_APP_IMAGE.includes('@')
  if (fromSource) {
    if (
      state.automatic ||
      !matchesSource(
        old,
        release,
        current.images.CF_POSTGRES_IMAGE,
        process.env.CF_RELEASE_PUBLIC_KEY,
        process.env,
        inspectSource(i, updating(i)),
        state.phase !== 'prepare',
      )
    )
      throw new Error(sourceInstructions)
  } else if (old.images.CF_POSTGRES_IMAGE !== current.images.CF_POSTGRES_IMAGE)
    throw new Error('Database image transitions require separate validation')
  return { old, current, signed, fromSource }
}

export async function update(
  i: Installation,
  file: string,
  key: string,
  offline: boolean,
  admit?: () => boolean,
) {
  const { home } = i
  const path = resolve(file)
  const resume = updating(i)
  if (resume && admit) throw new Error('Resume the interrupted update first')
  requireRepositoryIdle(i)
  requireWalIdle(i.home)
  const saved = resume ? Upgrade.parse(JSON.parse(readFileSync(stateFile(i), 'utf8'))) : undefined
  const before = { home, ...(saved?.before ?? i) }
  const local = localPredecessor(
    before,
    localBuild,
    release,
    inspectSource(i, true),
    !!saved && saved.phase !== 'prepare',
  )
  const source = local ?? release.predecessors.find((p) => p.version === before.version)
  const state = saved ?? plan(i, source, path, offline)
  const { old, current, signed, fromSource } = validateUpgrade(i, state, source, path, offline)
  // New commits need not change what runs, for example when only a guide was corrected.
  if (
    !saved &&
    localBuild &&
    local?.schema === release.schema &&
    isDeepStrictEqual(state.before.images, state.after.images) &&
    currentServices(i, templates)
  ) {
    renewDelivered(home, templates, deliveredServices(i))
    recordSource(home, localBuild, templates)
    return { from: old.version, version: current.version, schema: local.schema, unchanged: true }
  }
  const advance = (phase: Upgrade['phase']) => {
    atomicFile(stateFile(i), JSON.stringify({ ...state, phase }))
    state.phase = phase
  }
  // No schema change is attempted until the saved state has actually been restored in quarantine.
  // configure() replaces .env immediately before instance.json. A crash between
  // these writes can leave the prepared target environment in place.
  const staged =
    state.phase === 'migrate' && readFileSync(join(home, '.env'), 'utf8') === environment(current)
  checkProviderFiles(staged ? current : i)
  if (state.phase === 'prepare') await keyFrom(key)
  // Image downloads can outlast the window. Until this final admission no
  // service has been restarted or drained and no resume marker is needed.
  if (!resume) {
    if (admit) {
      if (!signed || fromSource || !admit()) return null
      state.automatic = true
    }
    atomicFile(stateFile(i), JSON.stringify(state))
  }
  // Automatic admission already proved the live database and tracking profile.
  if (!admit) {
    if (!resume || !fromSource) databaseOnly(i)
    checkTracking(i)
  }
  const ready = await provisionBackupKey(current, key).then(
    () => true,
    () => {
      console.warn('Automatic backups unavailable. Check the recovery key.')
      return false
    },
  )
  if (state.phase === 'prepare') {
    let stopped = false
    optionalBackup(() => {
      stopped = stopBackups(old)
    })
    try {
      stopAgent(old)
      control(old, { action: 'drain' })
      if (!existsSync(path)) await backup(old, path, key, current)
      const check = await verifyArchive(old, path, key, local)
      if (
        check.archiveAt < state.at ||
        !supports(old.version, check.sourceSchema, local) ||
        check.sourceVersion !== old.version
      )
        throw new Error('Unexpected restore point')
      state.fingerprint = check.fingerprint
      stageWeb(old.home)
      compose(old, [
        'stop',
        '--timeout',
        '45',
        'app',
        'worker',
        'mail',
        'browser',
        ...(old.renderer ? ['renderer'] : []),
        ...(old.github ? ['github'] : []),
        ...providerServices(old.providers),
        ...(old.tracking?.state === 'enabled' ? ['umami'] : []),
      ])
      advance('migrate')
    } catch (error) {
      if (control(old, { action: 'status' }).paused) {
        control(old, { action: 'restart' })
        up(old)
      }
      unlinkSync(stateFile(i))
      if (stopped) optionalBackup(() => compose(old, ['--profile', 'backup', 'start', 'backup']))
      throw error
    }
  }
  if (state.phase === 'migrate') {
    await using snapshot = await unlock(path, key, home)
    if (snapshot.fingerprint !== state.fingerprint)
      throw new Error('Provide the verified update archive before continuing')
    const delivered = deliveredServices(old)
    if (!sameServices(old, templates, delivered))
      throw new Error('Review changed service definitions before updating')
    control(current, { action: 'migrate' })
    refreshAgentRole(current)
    upgradeServices(old, templates, delivered)
    configure(home, state.after)
    advance('start')
  }
  control(current, { action: 'restart' })
  const started = up(current)
  const active = open(home)
  // A manual resume of an automatic upgrade must prove the same profiles.
  const readyForUpdate = state.automatic
    ? started && automaticUpdateReady(active)
    : diagnose(active).readyForUpdate
  const db = control(active, { action: 'status' })
  if (!readyForUpdate || db.schema !== release.schema || !db.installed || db.paused)
    throw new Error('Check the upgraded services and resume the same update')
  if (state.bundle) atomicFile(installedBundle(home), state.bundle)
  if (localBuild) recordSource(home, localBuild, templates)
  unlinkSync(stateFile(i))
  const runtime = installRenderer(active, offline)
  if (ready) startBackups(runtime)
  return { from: old.version, version: current.version, schema: db.schema, verifiedAt: db.verifiedAt }
}

// Older controllers silently ignore an extra callback argument.
update.guardedAdmission = true
