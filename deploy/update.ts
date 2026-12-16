import {
  existsSync,
  readFileSync,
  readdirSync,
  lstatSync,
  unlinkSync,
  statfsSync,
  mkdirSync,
  copyFileSync,
  linkSync,
  constants,
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { unlock } from './archive.ts'
import { atomicFile } from './files.ts'
import {
  checkProviderFiles,
  compose,
  configure,
  environment,
  Instance,
  open,
  type Installation,
} from './config.ts'
import { providerServices } from './providers.ts'
import { control, diagnose, up, databaseOnly } from './control.ts'
import { checkTracking } from './tracking-control.ts'
import { buildImages, release, supports, templates } from './docker.ts'
import { backup, assets, verifyArchive } from './recovery.ts'

const Upgrade = z.strictObject({
  before: Instance,
  after: Instance,
  path: z.string().min(1),
  phase: z.enum(['prepare', 'migrate', 'start']),
  at: z.int().positive(),
  fingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
type Upgrade = z.infer<typeof Upgrade>
const stateFile = (i: Installation) => join(i.home, 'update.json')
export const updating = (i: Installation) => existsSync(stateFile(i))

function stageWeb(i: Installation) {
  const dir = join(import.meta.dirname, 'images', 'app', 'web', 'assets')
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Unsupported asset')
    const src = join(dir, entry.name)
    const dest = join(assets(i), entry.name)
    if (!existsSync(dest)) {
      const tmp = join(i.home, '.asset-' + randomUUID())
      copyFileSync(src, tmp, constants.COPYFILE_EXCL)
      try {
        linkSync(tmp, dest)
      } finally {
        unlinkSync(tmp)
      }
    }
    if (!lstatSync(dest).isFile() || !readFileSync(src).equals(readFileSync(dest)))
      throw new Error('Unexpected public asset with the same name')
  }
}
function plan(i: Installation, path: string, offline: boolean): Upgrade {
  const { home, ...before } = i
  checkProviderFiles(i)
  checkTracking(i)
  const source = release.predecessors.find((p) => p.version === i.version)
  if (!source) throw new Error('This package does not support that predecessor')
  const status = control(i, { action: 'status' })
  if (
    !status.installed ||
    status.paused ||
    status.schema !== source.schema ||
    status.pending !== 0 ||
    status.reserved !== '0'
  )
    throw new Error('Check setup, schema, pending work and reservations before updating')
  if (existsSync(path)) throw new Error('Use a new archive path')
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  for (const folder of [home, dirname(path)]) {
    const space = statfsSync(folder)
    if (space.bavail * space.bsize < release.minimumFreeMiB * 1048576)
      throw new Error('Insufficient free space')
  }
  for (const file of ['compose.yaml', 'preview.yaml', i.mode + '.yaml']) {
    if (!readFileSync(join(templates, file)).equals(readFileSync(join(i.home, file))))
      throw new Error('Review changed service definitions before updating')
  }
  if (i.images.CF_APP_IMAGE.includes('@') && !process.env.CF_RELEASE_EVIDENCE)
    throw new Error('Signed installations require a signed update')
  const images = buildImages(offline, i.mode)
  const after = Instance.parse({ ...before, images, version: release.version })
  if (after.images.CF_POSTGRES_IMAGE !== i.images.CF_POSTGRES_IMAGE)
    throw new Error('Database image transitions require separate validation')
  compose(i, ['config', '--quiet'])
  const state = Upgrade.parse({ before, after, path, at: Date.now(), phase: 'prepare' })
  atomicFile(stateFile(i), JSON.stringify(state))
  return state
}

export async function update(i: Installation, file: string, key: string, offline: boolean) {
  const { home } = i
  const path = resolve(file)
  const state = updating(i)
    ? Upgrade.parse(JSON.parse(readFileSync(stateFile(i), 'utf8')))
    : plan(i, path, offline)
  const old = { home, ...state.before }
  const current = { home, ...state.after }
  const signed = current.images.CF_APP_IMAGE.includes('@')
  const verified = signed ? buildImages(offline, current.mode) : undefined
  if (
    (old.images.CF_APP_IMAGE.includes('@') && !signed) ||
    (verified &&
      Object.entries(verified).some(([k, v]) => v !== current.images[k as keyof typeof current.images]))
  )
    throw new Error('Resume with the same signed release')
  if (
    state.path !== path ||
    old.id !== i.id ||
    current.id !== i.id ||
    old.epoch !== i.epoch ||
    current.epoch !== i.epoch ||
    !isDeepStrictEqual(old.providers, i.providers) ||
    !isDeepStrictEqual(current.providers, i.providers) ||
    !isDeepStrictEqual(old.tracking, i.tracking) ||
    !isDeepStrictEqual(current.tracking, i.tracking) ||
    old.renderer !== i.renderer ||
    current.renderer !== i.renderer ||
    current.version !== release.version ||
    !release.predecessors.some((v) => v.version === old.version) ||
    (!signed &&
      Object.entries(release.images).some(
        ([name, sum]) =>
          current.images[('CF_' + name.toUpperCase() + '_IMAGE') as keyof typeof current.images] !==
          'crawlfoundry.local/' + name + ':' + sum.slice(0, 20),
      ))
  )
    throw new Error('Resume with the original package, installation and archive')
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
  databaseOnly(i)
  checkTracking(i)
  if (state.phase === 'prepare') {
    try {
      control(old, { action: 'drain' })
      if (!existsSync(path)) await backup(old, path, key, true)
      const check = await verifyArchive(old, path, key)
      if (
        check.archiveAt < state.at ||
        !supports(old.version, check.sourceSchema) ||
        check.sourceVersion !== old.version
      )
        throw new Error('Unexpected restore point')
      state.fingerprint = check.fingerprint
      stageWeb(old)
      compose(old, [
        'stop',
        '--timeout',
        '45',
        'app',
        'worker',
        'mail',
        'browser',
        ...(old.renderer ? ['renderer'] : []),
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
      throw error
    }
  }
  if (state.phase === 'migrate') {
    await using snapshot = await unlock(path, key, home)
    if (snapshot.fingerprint !== state.fingerprint)
      throw new Error('Provide the verified update archive before continuing')
    control(current, { action: 'migrate' })
    configure(home, state.after)
    advance('start')
  }
  control(current, { action: 'restart' })
  up(current)
  const active = open(home)
  const { readyForUpdate } = diagnose(active)
  const db = control(active, { action: 'status' })
  if (!readyForUpdate || db.schema !== release.schema || !db.installed || db.paused)
    throw new Error('Check the upgraded services and resume the same update')
  unlinkSync(stateFile(i))
  return { from: old.version, version: current.version, schema: db.schema, verifiedAt: db.verifiedAt }
}
