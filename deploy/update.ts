import { optionalBackup, provisionBackupKey, startBackups, stopBackups } from './backup-host.ts'
import { randomUUID } from 'node:crypto'
import { requireKeptTarget } from './kept-path.ts'
import { upgradeFrom } from './manifest.ts'
import { existsSync, readFileSync, unlinkSync, statfsSync, mkdirSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { z } from 'zod'
import { labService, removeLab } from './lab-control.ts'
import { rendererUpgrade } from './renderer.ts'
import { assets, stageWeb } from './assets.ts'
import { isDeepStrictEqual } from 'node:util'
import { assetManifest, keyFrom, unlock } from './archive.ts'
import { checkFreeSpace, requireSpace, spaceNeeded } from './backup-files.ts'
import { atomicFile, recordFile, syncParent } from './files.ts'
import { sourceDigest } from './hash.ts'
import {
  checkProviderFiles,
  compose,
  configure,
  deliveredServices,
  environment,
  inPostgres,
  Instance,
  open,
  psql,
  type Installation,
} from './config.ts'
import { providerServices } from './providers.ts'
import { stopAgent } from './agent.ts'
import { requireRepositoryIdle } from './sandbox/prepare.ts'
import { requireWalIdle } from './wal-session.ts'
import {
  automaticUpdateReady,
  runningImages,
  control,
  diagnose,
  up,
  databaseOnly,
  inspectSource,
  installRenderer,
  refreshAgentRole,
  requireMigrationIdle,
} from './control.ts'
import { matchesSource, sourceInstructions } from './source-release.ts'
import { installedSource, localPredecessor, recordSource, Source, sourceOf } from './source-build.ts'
import { checkTracking } from './tracking-control.ts'
import {
  buildImages,
  localBuild,
  published,
  publishedRefs,
  publishedLab,
  publishedRenderer,
  release,
  samePublisher,
  supports,
  templates,
} from './docker.ts'
import { backup, defaultKey, removeCheck, verifyArchive } from './recovery.ts'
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
  partial: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional(),
  phase: z.enum(['prepare', 'migrate', 'start']),
  restartBackup: z.literal(true).optional(),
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
const savedUpgrade = (i: Installation) =>
  updating(i) ? Upgrade.parse(JSON.parse(readFileSync(stateFile(i), 'utf8'))) : undefined

const messages =
  process.env.CRAWLFOUNDRY_UPDATE_LANG === 'de'
    ? {
        current: 'Crawl Foundry ist bereits aktuell.',
        stopped:
          'Deine Version ist aktuell. Die Installation ist angehalten. Führe „start“ mit demselben Namen aus und wiederhole die Prüfung.',
        required: 'Diese Dienste müssen laufen',
        mismatch: 'Prüfe, ob die laufenden Dienste zur installierten Version gehören.',
        done: 'Crawl Foundry ist aktualisiert.',
        older: 'Du hast schon eine neuere Version. Eine Rückstufung ist nicht möglich.',
        source: 'Du hast selbst gebaut. Nutze im Projektordner „node deploy/start.mjs --update“.',
        renderer: 'Die Seitenansicht konnte nicht starten. Prüfe den Zustand und wiederhole „start“.',
        unavailable: 'Nicht verfügbar',
      }
    : {
        current: 'Crawl Foundry is already up to date.',
        stopped:
          'Your version is up to date. The installation is stopped. Run "start" with the same name and repeat the check.',
        required: 'These services must be running',
        mismatch: 'Check the running service images against the installed version.',
        done: 'Crawl Foundry has been updated.',
        older: 'A newer version is installed. Downgrades are not supported.',
        source: 'Update your own build with "node deploy/start.mjs --update" in the Git checkout.',
        renderer: 'Rendering could not start. Check status and repeat start.',
        unavailable: 'Unavailable',
      }

function imageArchive(i: Installation) {
  const folder = join(dirname(i.home), 'updates')
  const path =
    savedUpgrade(i)?.path ?? join(folder, i.id + '-' + release.version + '-' + randomUUID() + '.cfb')
  if (dirname(resolve(path)) !== folder) throw new Error('Repeat the original update command')
  requireKeptTarget('update', { archive: path })
  return path
}

export async function imageUpdate(
  i: Installation,
  options: { offline?: boolean | undefined; key?: string | undefined; archive?: string | undefined },
  report: (error: unknown) => void,
) {
  try {
    if (options.archive === undefined && (!published || options.key !== undefined))
      throw new Error('Specify an archive for a custom key')
    const path =
      options.archive === undefined ? imageArchive(i) : z.string().min(1).parse(options.archive)
    const key = options.key ? resolve(options.key) : defaultKey(i)
    const result = await update(i, path, key, !!options.offline)
    console.log(JSON.stringify(result))
    if (result && 'stopped' in result) return console.log(messages.stopped)
    console.log(result && 'unchanged' in result ? messages.current : messages.done)
  } catch (error) {
    if (!updating(i)) throw error
    report(error)
    process.exitCode = 2
  }
}

type Predecessor = { version: string; schema: number } | undefined

function publishedServices(i: Installation, phase: 'current' | 'before' | 'after') {
  const services = runningImages(i)
  if (!services) throw new Error(messages.mismatch)
  const { missing, required, stopped } = services
  if (phase === 'current' && stopped && compose(i, ['ps', '-a', '-q', '--status', 'exited', 'postgres']))
    return services
  if (missing.length && phase !== 'after') console.warn(messages.unavailable + ': ' + missing.join(', '))
  if (required.length) throw new Error(messages.required + ': ' + required.join(', '))
  return services
}

function currentPublication(i: Installation) {
  if (!published) return
  if (!i.images.CF_APP_IMAGE.includes('@')) throw new Error(messages.source)
  if (release.version.localeCompare(i.version, 'en', { numeric: true }) < 0)
    throw new Error(messages.older)
  if (release.version !== i.version) return
  const bundle = installedBundle(i.home)
  if (
    !isDeepStrictEqual(i.images, publishedRefs(published.images, i.mode)) ||
    (existsSync(bundle) && readFileSync(bundle, 'utf8') !== sourceDigest(import.meta.dirname)) ||
    (i.lab && !i.lab.startsWith('sha256:') && i.lab !== (publishedLab?.reference ?? 'auto')) ||
    (i.renderer &&
      i.rendererState === 'auto' &&
      (!publishedRenderer || inspectSource(i).image(publishedRenderer.reference) !== i.renderer))
  )
    throw new Error('Check the installed and running images against this release')
  const { missing: unavailable, stopped } = publishedServices(i, 'current')
  if (stopped) return { version: i.version, stopped: true }
  checkPublishedHistory(i, 'start', release.schema, false)
  return {
    from: i.version,
    version: i.version,
    schema: release.schema,
    unchanged: true,
    ...(unavailable.length && { unavailable }),
  }
}

function publishedPredecessor(before: Installation, saved: Upgrade | undefined) {
  const source = upgradeFrom(release, before.version)
  const proof = source?.publication
  if (
    !proof ||
    !proof.installer.startsWith('ghcr.io/crawlfoundry/crawlfoundry@') ||
    !published ||
    !samePublisher(before.images.CF_APP_IMAGE) ||
    !isDeepStrictEqual(before.images, publishedRefs(proof.images, before.mode)) ||
    before.images.CF_POSTGRES_IMAGE !== published.images.postgres ||
    (saved && (!saved.bundle || saved.bundle !== sourceDigest(import.meta.dirname))) ||
    (before.lab && !before.lab.startsWith('sha256:') && before.lab !== (proof.lab ?? 'auto')) ||
    (before.renderer &&
      before.rendererState === 'auto' &&
      (!proof.renderer || inspectSource(before).image(proof.renderer) !== before.renderer))
  )
    throw new Error('Check the installed images against the signed predecessor')
  if (!saved) publishedServices(before, 'before')
  return source
}

function checkPublishedHistory(
  i: Installation,
  phase: Upgrade['phase'],
  schema: number,
  resume: boolean,
) {
  const rows = inspectSource(i, resume).history().split('\n')
  if (
    rows.length < schema ||
    rows.length > release.schema ||
    (phase === 'prepare' && rows.length !== schema) ||
    (phase === 'start' && rows.length !== release.schema) ||
    rows.some((row, index) => row !== index + 1 + '|' + release.migrations[index]?.digest)
  )
    throw new Error('Unexpected installed migration history')
}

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

function upgradedServices(before: Upgrade['before']) {
  const next = rendererUpgrade(before, !!publishedRenderer)
  if (before.lab && !before.lab.startsWith('sha256:')) next.lab = publishedLab?.reference ?? 'auto'
  return next
}

async function plan(
  i: Installation,
  source: Predecessor,
  path: string,
  offline: boolean,
): Promise<Upgrade> {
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
  await updateSpace(i, path)
  for (const folder of [home, dirname(path)]) {
    const space = statfsSync(folder)
    checkFreeSpace(space.bavail * space.bsize, release.minimumFreeMiB * 1048576)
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
    ...upgradedServices(before),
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
        ...upgradedServices(state.before),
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
  const saved = savedUpgrade(i)
  const resume = !!saved
  if (resume && admit) throw new Error('Resume the interrupted update first')
  requireRepositoryIdle(i)
  requireWalIdle(i.home)
  if (saved) requireMigrationIdle(i)
  const before = { home, ...(saved?.before ?? i) }
  const unchanged = !saved && currentPublication(i)
  if (unchanged) return unchanged
  const local = localPredecessor(
    before,
    localBuild,
    release,
    inspectSource(i, true),
    !!saved && saved.phase !== 'prepare',
  )
  const source = published
    ? publishedPredecessor(before, saved)
    : (local ?? release.predecessors.find((p) => p.version === before.version))
  const state = saved ?? (await plan(i, source, path, offline))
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
    recordFile(stateFile(i), JSON.stringify({ ...state, phase }), true)
    state.phase = phase
  }
  // No schema change is attempted until the saved state has actually been restored in quarantine.
  // configure() replaces .env immediately before instance.json. A crash between
  // these writes can leave the prepared target environment in place.
  const staged =
    state.phase === 'migrate' && readFileSync(join(home, '.env'), 'utf8') === environment(current)
  checkProviderFiles(staged ? current : i)
  if (published && source) checkPublishedHistory(i, state.phase, source.schema, resume)
  if (published && process.env.CRAWLFOUNDRY_IMAGE) console.log(path)
  if (state.phase === 'prepare') await keyFrom(key)
  // Image downloads can outlast the window. Until this final admission no
  // service has been restarted or drained and no resume marker is needed.
  if (!resume) {
    if (admit) {
      if (!signed || fromSource || !admit()) return null
      state.automatic = true
    }
    recordFile(stateFile(i), JSON.stringify(state))
  }
  // Automatic admission already proved the live database and tracking profile.
  if (!admit) {
    if (!resume || (!fromSource && !published)) databaseOnly(i)
    checkTracking(i)
  }
  const ready = await provisionBackupKey(current, key).then(
    () => true,
    () => {
      console.warn('Automatic backups unavailable. Check the recovery key.')
      return false
    },
  )
  if (state.phase === 'prepare') await prepareUpgrade(old, current, key, state, local, advance)
  if (state.phase === 'migrate' || published) {
    await using snapshot = await unlock(path, key, home)
    if (snapshot.fingerprint !== state.fingerprint)
      throw new Error('Provide the verified update archive before continuing')
  }
  if (state.phase === 'migrate') {
    const delivered = deliveredServices(old)
    if (!sameServices(old, templates, delivered))
      throw new Error('Review changed service definitions before updating')
    control(current, { action: 'migrate', defer: true })
    refreshAgentRole(current)
    const labFiles = upgradeFrom(release, old.version)?.publication?.labFiles
    upgradeServices(old, templates, { ...delivered, ...labFiles })
    configure(home, state.after)
    advance('start')
  }
  return finishUpgrade(old, current, state, offline, ready)
}

async function updateSpace(i: Installation, path: string) {
  const tracking = i.tracking?.state === 'enabled' ? " + pg_database_size('cf_umami')" : ''
  const size = z.coerce
    .number()
    .int()
    .positive()
    .parse(psql(i, ['SELECT pg_database_size(current_database())' + tracking + ';']))
  const web = (await assetManifest(assets(i))).reduce((sum, entry) => sum + entry.bytes, 0)
  const saved = existsSync(path) ? statSync(path).size : undefined
  // The copy and the source migrate in sequence. Budget one extra database for
  // new indexes, sort spill and WAL on top of the restored database and archive.
  const need = spaceNeeded(size, web, saved, size)
  const allocations: [string, number][] = [[i.home, need.check + web]]
  if (saved === undefined) allocations.push([dirname(path), need.archive])
  await requireSpace(allocations)
  // Named database volumes may be on a different device from the installer.
  const disk = compose(i, [...inPostgres, 'df', '-Pk', '/var/lib/postgresql'])
  const blocks = disk.split('\n').at(-1)?.trim().split(/\s+/)[3]
  const available = z.coerce.number().int().nonnegative().parse(blocks) * 1024
  checkFreeSpace(available, need.check - need.archive + 64 * 1048576)
}

async function prepareUpgrade(
  old: Installation,
  current: Installation,
  key: string,
  state: Upgrade,
  local: Predecessor,
  advance: (phase: Upgrade['phase']) => void,
) {
  const { path } = state
  await removeCheck(old.home, old.id)
  const stopped = stopBackups(old, () => {
    // A resumed rollback can no longer see that the service was running.
    if (published && !state.restartBackup) {
      state.restartBackup = true
      advance('prepare')
    }
  })
  try {
    if (published && state.partial) {
      const partial = path + '.' + state.partial + '.partial'
      if (existsSync(partial)) unlinkSync(partial)
      delete state.partial
    }
    if (published) {
      // Rollback may have reopened writes just before the controller stopped.
      if (existsSync(path) && control(old, { action: 'status' }).paused !== true)
        throw new Error('The previous backup predates a restart. Repeat the update with a new archive.')
    }
    await updateSpace(old, path)
    stopAgent(old)
    control(old, { action: 'drain' })
    if (!existsSync(path)) {
      const progress = published && {
        opened(token: string) {
          state.partial = token
          advance('prepare')
        },
        sealed() {
          delete state.partial
          return updateSpace(old, path)
        },
      }
      await backup(old, path, key, current, progress)
    }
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
    if (old.lab) removeLab(old)
    advance('migrate')
  } catch (error) {
    // A directory sync can fail after the migration marker was renamed.
    if (savedUpgrade(old)?.phase !== 'prepare' || existsSync(join(old.home, '.backup-check.json')))
      throw error
    requireMigrationIdle(old)
    if (control(old, { action: 'status' }).paused) {
      control(old, { action: 'restart' })
      up(old)
    }
    if (stopped || state.restartBackup)
      optionalBackup(() => compose(old, ['--profile', 'backup', 'start', 'backup']))
    unlinkSync(stateFile(old))
    throw error
  }
}

function finishUpgrade(
  old: Installation,
  current: Installation,
  state: Upgrade,
  offline: boolean,
  ready: boolean,
) {
  const { home } = current
  control(current, { action: 'restart' })
  const started = up(current, offline)
  const active = open(home)
  // A manual resume of an automatic upgrade must prove the same profiles.
  const readyForUpdate = state.automatic
    ? started && automaticUpdateReady(active)
    : diagnose(active, !!published).readyForUpdate
  const unavailable = published && !state.automatic ? publishedServices(active, 'after').missing : []
  const db = control(active, { action: 'status' })
  if (
    !readyForUpdate ||
    (published &&
      state.automatic &&
      !runningImages(active)?.missing.every((name) => !labService(name))) ||
    db.schema !== release.schema ||
    !db.installed ||
    db.paused
  )
    throw new Error('Check the upgraded services and resume the same update')
  control(active, { action: 'finish-upgrade' })
  if (state.bundle) atomicFile(installedBundle(home), state.bundle)
  if (localBuild) recordSource(home, localBuild, templates)
  unlinkSync(stateFile(current))
  syncParent(stateFile(current))
  let runtime = active
  try {
    runtime = installRenderer(active, offline)
  } catch (error) {
    if (!published) throw error
    console.warn(messages.renderer)
    unavailable.push('renderer')
  }
  if (ready) startBackups(runtime)
  return {
    from: old.version,
    version: current.version,
    schema: db.schema,
    verifiedAt: db.verifiedAt,
    ...(unavailable.length && { unavailable }),
  }
}

// Older controllers silently ignore an extra callback argument.
update.guardedAdmission = true
