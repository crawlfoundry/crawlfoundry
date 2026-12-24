import { spawn } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import { dirname, join, resolve, basename } from 'node:path'
import { mkdir, mkdtemp, realpath, rm, unlink } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { cleanEnv, execute, release, supports } from './docker.ts'
import { composeArgs, connectSide, type Installation, prepare, open, compose } from './config.ts'
import { assets } from './assets.ts'
import { atomicFile } from './files.ts'
import { control, firstDatabase, secureDatabase, databaseOnly, down } from './control.ts'
import { requireRecoveryReady } from './backup-readiness.ts'
import { reviewedReceipts, type ReceiptInput } from './receipts.ts'
import { seal, unlock, makeKey, type Snapshot } from './archive.ts'
import { captureDump, completed } from './dump.ts'
import { prepareTrackingDatabase, quarantineTracking } from './tracking-control.ts'
import {
  preflightRoles,
  readRecoveryReview,
  retireSource,
  saveRoles,
  type RecoveryRequest,
} from './recovery-roles.ts'

export const defaultKey = (i: Installation) => join(dirname(i.home), 'recovery', i.id + '.key')
function postgres(i: Installation, args: string[]) {
  const child = spawn(
    'docker',
    [...composeArgs(i), 'exec', '-T', '-u', 'postgres', 'postgres', ...args],
    { cwd: i.home, env: cleanEnv, stdio: 'pipe', windowsHide: true },
  )
  child.stderr.resume()
  return child
}
type DatabaseName = 'crawl' | 'cf_umami'

export function dumpArgs(database: DatabaseName) {
  return [
    'pg_dump',
    '--no-owner',
    '--format=custom',
    '--no-password',
    ...(database === 'cf_umami' ? ['--no-privileges'] : []),
    '-U',
    'postgres',
    '-d',
    database,
  ]
}

export async function sealDatabases(
  file: string,
  key: string,
  web: string,
  description: Snapshot,
  dump: (database: DatabaseName) => ReturnType<typeof captureDump>,
) {
  const main = dump('crawl')
  let tracking: ReturnType<typeof captureDump> | undefined
  try {
    if (description.tracking) tracking = dump('cf_umami')
    await seal(file, key, web, description, main.database, main.finished, tracking)
  } finally {
    main.close()
    tracking?.close()
  }
}
// A disconnected installation retains its Connect side. Check the imported
// database too, including archives made before this guard was introduced.
const SettledConnect = z.object({
  connect: z.object({ pending: z.literal(0) }),
  reserved: z.literal('0'),
})
function recoveryStatus(i: Installation) {
  const { recovery, ...status } = control(i, { action: 'status', recovery: true })
  const blocked = connectSide(i) && !SettledConnect.safeParse(status).success
  const result = typeof recovery === 'string' ? recovery : ''
  requireRecoveryReady(blocked && (!result || result === 'ok') ? 'connect' : result)
  return status
}
export function databaseSnapshot(i: Installation, schema: unknown, at: number): Snapshot {
  const side = connectSide(i)
  return {
    version: i.version,
    schema: z.int().positive().parse(schema),
    source: i.id,
    at,
    ...(i.agentKeyMode ? { agentKeyMode: i.agentKeyMode } : {}),
    ...(i.cloud ? { cloud: true } : {}),
    ...(side ? { connectSide: side } : {}),
    ...(i.tracking ? { tracking: { id: i.tracking.id, version: i.tracking.version } } : {}),
  }
}

export async function backup(i: Installation, file: string, key: string, update?: Installation) {
  if (i.tracking?.state === 'preparing') throw new Error('Complete tracking setup before backup')
  // An older image need not know the new check. Keep its database and archive identity.
  const status = recoveryStatus(
    update ? { ...i, images: { ...i.images, CF_APP_IMAGE: update.images.CF_APP_IMAGE } } : i,
  )
  if (status.paused !== !!update || !status.installed)
    throw new Error('Complete setup or reconciliation before backup')
  const description = databaseSnapshot(i, status.schema, Date.now())
  await sealDatabases(file, key, assets(i), description, (database) =>
    captureDump(postgres(i, dumpArgs(database))),
  )
  await using checked = await unlock(file, key, i.home)
  if (
    checked.info.source !== i.id ||
    checked.info.agentKeyMode !== i.agentKeyMode ||
    checked.info.cloud !== i.cloud ||
    checked.info.connectSide !== connectSide(i) ||
    checked.info.tracking?.id !== i.tracking?.id
  )
    throw new Error('Inconsistent backup')
  control(i, { action: 'backup', at: description.at })
  return {
    version: description.version,
    at: description.at,
    files: checked.info.files.length,
    ...(i.tracking ? { tracking: i.tracking.version } : {}),
  }
}
export function inactive(id: string) {
  if (execute(['ps', '--quiet', '--filter', 'label=com.docker.compose.project=' + id]))
    throw new Error('Stop the previous installation first')
}
async function restoreDatabase(target: Installation, name: 'crawl' | 'cf_umami', stream: Readable) {
  const child = postgres(target, [
    'pg_restore',
    '--no-password',
    '--exit-on-error',
    '--single-transaction',
    '--no-owner',
    ...(name === 'crawl' ? ['--role=cf_migrate'] : ['--role=cf_umami_owner', '--no-privileges']),
    '-U',
    'postgres',
    '-d',
    name,
  ])
  child.stdout.resume()
  try {
    await Promise.all([completed(child), pipeline(stream, child.stdin)])
  } finally {
    if (child.exitCode === null) child.kill()
  }
}
export async function restoreInto(
  home: string,
  file: string,
  key: string,
  origin: string,
  mode: 'caddy' | 'nginx',
  port: number,
  offline: boolean,
  verifyFor?: Installation,
) {
  await mkdir(dirname(home), { recursive: true, mode: 0o700 })
  await using archive = await unlock(file, key, dirname(home))
  if (!supports(archive.info.version, archive.info.schema))
    throw new Error('Restore using the matching package before upgrading')
  if (verifyFor) {
    if (
      archive.info.source !== verifyFor.id ||
      archive.info.agentKeyMode !== verifyFor.agentKeyMode ||
      archive.info.cloud !== verifyFor.cloud ||
      archive.info.connectSide !== connectSide(verifyFor) ||
      archive.info.tracking?.id !== verifyFor.tracking?.id
    )
      throw new Error('Archive does not belong to this installation')
  } else inactive(archive.info.source)
  const target = prepare(home, origin, mode, port, offline, false, {
    agentKeyMode: archive.info.agentKeyMode,
    disconnected: archive.info.connectSide,
    cloud: archive.info.cloud,
  })
  const record = {
    source: archive.info.source,
    at: archive.info.at,
    check: Boolean(verifyFor),
    target: target.id,
  }
  const marker = join(home, 'restored.json')
  // An incomplete import remains visible to cleanup but cannot be resumed.
  atomicFile(marker, JSON.stringify(record))
  await archive.restoreAssets(assets(target))
  firstDatabase(target)
  await restoreDatabase(target, 'crawl', archive.database())
  if (archive.info.tracking) {
    if (!archive.tracking) throw new Error('Missing tracking archive')
    prepareTrackingDatabase(target, { ...archive.info.tracking, state: 'preparing' })
    await restoreDatabase(target, 'cf_umami', archive.tracking())
    quarantineTracking(target, archive.info.tracking)
  }
  control(target, { action: 'restore' })
  const db = recoveryStatus(target)
  if (!db.paused || db.installed || db.schema !== release.schema)
    throw new Error('Restore quarantine check failed')
  // A verification copy is deleted right away.
  if (!verifyFor) {
    secureDatabase(target)
    await makeKey(defaultKey(target))
    atomicFile(
      marker,
      JSON.stringify({ ...record, epoch: target.epoch, fingerprint: archive.fingerprint }),
    )
  }
  return {
    source: archive.info.source,
    at: archive.info.at,
    fingerprint: archive.fingerprint,
    sourceVersion: archive.info.version,
    sourceSchema: archive.info.schema,
    assets: archive.info.files.length,
    ...(archive.info.tracking ? { tracking: archive.info.tracking.version } : {}),
    db,
  }
}
export function recoveryInfo(i: Installation) {
  const info = z
    .strictObject({
      source: z.string().regex(/^cf[a-f0-9]{16}$/),
      at: z.int().positive(),
      fingerprint: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      target: z.literal(i.id),
      epoch: z.literal(i.epoch),
      check: z.literal(false),
    })
    .parse(JSON.parse(readFileSync(join(i.home, 'restored.json'), 'utf8')))
  return info
}
export function retirePrevious(
  i: Installation,
  sourceDir: string | undefined,
  lost: boolean,
  request: RecoveryRequest,
  input: ReceiptInput,
) {
  const info = recoveryInfo(i)
  const { source } = info
  const target = (cmd: Record<string, unknown>) => control(i, cmd)
  if (!sourceDir) {
    const label = 'label=com.docker.compose.project=' + source
    if (
      !lost ||
      execute(['ps', '-aq', '--filter', label]) ||
      execute(['volume', 'ls', '--quiet', '--filter', label]) ||
      execute(['volume', 'ls', '--quiet', '--filter', 'name=^' + source + '_database$'])
    )
      throw new Error('Provide --from DIR for the stopped source')
    const state = { mode: 'manual', review: readRecoveryReview(request.reviewFile, info) } as const
    const receipts = reviewedReceipts(i.home, i.epoch, input, state.review)
    const admission = preflightRoles(state, request, target)
    saveRoles(i, source, state)
    return { receipts, admission }
  }
  if (request.reviewFile !== undefined) throw new Error('Use the stopped source for reconciliation')
  const supplied = z.array(z.string().regex(/^[0-9a-f]{64}$/)).parse(input.receipt ?? [])
  const old = open(resolve(sourceDir))
  if (source !== old.id || old.id === i.id) throw new Error('Incorrect source installation')
  const lock = join(old.home, 'retired')
  const retiring = existsSync(lock)
  if (!retiring) inactive(source)
  else if (readFileSync(lock, 'utf8') !== i.id) throw new Error('A different recovery was selected')
  // Only postgres can be started for a retired source, even after an interrupted handoff.
  databaseOnly(old)
  let result: ReturnType<typeof retireSource>
  try {
    // The target's controller understands the role handoff even if the
    // previous application image predates it. Only its DB network is used.
    const runner = { ...old, images: { ...old.images, CF_APP_IMAGE: i.images.CF_APP_IMAGE } }
    result = retireSource(i, old, request, target, (cmd) => control(runner, cmd))
  } finally {
    down(old)
  }
  inactive(source)
  if (old.preview) compose(old, ['down'])
  return { ...result, receipts: [...result.receipts, ...supplied] }
}
async function removeCheck(parent: string, source: string) {
  const marker = join(parent, '.backup-check.json')
  if (!existsSync(marker)) return
  const { name } = z
    .strictObject({ source: z.literal(source), name: z.string().regex(/^\.check-[A-Za-z0-9]{6}$/) })
    .parse(JSON.parse(readFileSync(marker, 'utf8')))
  const dir = join(parent, name)
  if (existsSync(dir)) {
    if (dirname(dir) !== parent || (await realpath(dir)) !== dir)
      throw new Error('Check the temporary backup directory')
    const home = join(dir, 'copy')
    if (existsSync(join(home, 'restored.json'))) {
      const temp = open(home)
      z.object({ target: z.literal(temp.id), source: z.literal(source), check: z.literal(true) }).parse(
        JSON.parse(readFileSync(join(home, 'restored.json'), 'utf8')),
      )
      if (temp.id === source || (await realpath(home)) !== home)
        throw new Error('Check the temporary installation')
      compose(temp, ['down', '--volumes'])
    }
    await rm(dir, { recursive: true })
  }
  await unlink(marker)
}
export async function verifyArchive(i: Installation, file: string, key: string) {
  const parent = await realpath(i.home)
  await removeCheck(parent, i.id)
  const dir = await mkdtemp(join(parent, '.check-'))
  atomicFile(join(parent, '.backup-check.json'), JSON.stringify({ name: basename(dir), source: i.id }))
  const home = join(dir, 'copy')
  try {
    const proof = await restoreInto(home, file, key, i.origin, i.mode, i.port, true, i)
    control(i, { action: 'verified', at: Date.now(), archiveAt: proof.at })
    return {
      checked: true,
      archiveAt: proof.at,
      fingerprint: proof.fingerprint,
      sourceSchema: proof.sourceSchema,
      sourceVersion: proof.sourceVersion,
      files: proof.assets,
      ...(proof.tracking ? { tracking: proof.tracking } : {}),
    }
  } finally {
    await removeCheck(parent, i.id)
  }
}
