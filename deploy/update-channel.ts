import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import { checkUpdate } from './check-update.ts'
import type { Installation } from './config.ts'
import type { update } from './update.ts'
import { readUpdateSource } from './update-source.ts'
import { atomicFile } from './files.ts'
import type { SourceProbe } from './source-release.ts'

export const commandProtocol = 1
export function supportsCommand(handler: unknown) {
  return typeof handler === 'function' && 'protocol' in handler && handler.protocol === commandProtocol
}

export async function withReleaseEvidence<T>(evidence: string, run: () => Promise<T>) {
  const previous = process.env.CF_RELEASE_EVIDENCE
  try {
    process.env.CF_RELEASE_EVIDENCE = evidence
    return await run()
  } finally {
    if (previous === undefined) delete process.env.CF_RELEASE_EVIDENCE
    else process.env.CF_RELEASE_EVIDENCE = previous
  }
}

const common = {
  home: z.string().min(1),
  source: z.string().min(1),
  offline: z.literal(true).optional(),
}
const apply = {
  ...common,
  action: z.literal('apply-channel'),
  archive: z.string().min(1),
  key: z.string().min(1).optional(),
}
const Channel = z.union([
  z.strictObject({ ...common, action: z.literal('check-channel'), notify: z.literal(true).optional() }),
  z.strictObject({
    ...common,
    action: z.literal('check-channel'),
    confirm: z.literal(true),
    'trust-key': z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({ ...apply, automatic: z.literal(true) }),
  z.strictObject({
    ...apply,
    confirm: z.literal(true),
    sequence: z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.int().positive()),
  }),
])

export function maintenanceWindow(value: string | undefined, minutes: number, now: Date) {
  if (!value || !/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(value)) return false
  const minute = (offset: number) =>
    Number(value.slice(offset, offset + 2)) * 60 + Number(value.slice(offset + 3, offset + 5))
  const start = minute(0)
  const span = (minute(6) - start + 1440) % 1440
  const elapsed =
    (now.getUTCHours() * 60 + now.getUTCMinutes() + now.getUTCSeconds() / 60 - start + 1440) % 1440
  return span > elapsed && minutes <= span - elapsed
}

function archivePath(home: string, value: string) {
  const file = resolve(value)
  const parent = realpathSync(dirname(file))
  const rel = relative(realpathSync(home), parent)
  if (
    (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) ||
    existsSync(file) ||
    (process.platform !== 'win32' && (lstatSync(parent).mode & 0o077) !== 0)
  )
    throw new Error('Use a new archive in a private directory outside the installation')
  return file
}

// Only verified release fields cross into the operator view. No paths, error
// text, local policy or backup snapshots are part of this projection.
function notice(
  current: string,
  offer?: { sequence: number; expiresAt: number },
  report?: ReturnType<typeof checkUpdate>,
): UpdateNotice {
  const checkedAt = Date.now()
  const failed: UpdateNotice = { current, checkedAt, status: 'unknown', reason: 'unverified' }
  if (!offer) return failed
  const signed = { current, checkedAt, ...offer }
  const value = UpdateNotice.safeParse(
    !report
      ? { ...signed, status: 'current' }
      : {
          ...signed,
          target: report.target,
          targetSchema: report.targetSchema,
          notes: report.notes,
          ...(report.schema !== undefined && { schema: report.schema }),
          ...(report.requiredVersion && { requiredVersion: report.requiredVersion }),
          status: report.compatibility === 'compatible' ? 'available' : report.compatibility,
          ...(report.compatibility === 'unknown'
            ? { reason: 'inspection' }
            : report.reason && { reason: report.reason }),
        },
  )
  return value.success ? value.data : failed
}

// Keep the installed controller's lock across verification, admission and the signed update.
export async function updateChannel(
  i: Installation,
  input: unknown,
  defaultKey: string,
  readStatus: () => Record<string, unknown>,
  ready: () => boolean,
  probe?: SourceProbe,
  publish?: (notice: UpdateNotice) => void,
) {
  const options = Channel.parse(input)
  const notify = 'notify' in options && options.notify ? publish : undefined
  let publicKey: string
  let source: Awaited<ReturnType<typeof readUpdateSource>>
  try {
    publicKey = resolve(z.string().min(1).parse(process.env.CF_RELEASE_PUBLIC_KEY))
    source = await readUpdateSource({
      home: i.home,
      source: options.source,
      current: i.version,
      offline: !!options.offline,
      publicKey,
      ...('trust-key' in options && { trustKey: options['trust-key'] }),
      ...('sequence' in options && { confirmedSequence: options.sequence }),
    })
  } catch (error) {
    notify?.(notice(i.version))
    throw error
  }
  const { index, bundle, evidence } = source
  const offer = { sequence: index.sequence, expiresAt: index.expiresAt }
  if (index.version === i.version) {
    notify?.(notice(i.version, offer))
    return { ...offer, status: 'current', current: i.version }
  }

  const previous = join(i.home, 'updates', i.version)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(i.images.CF_APP_IMAGE.includes('@') &&
      existsSync(previous) && {
        CF_PREDECESSOR_DIST: join(previous, 'dist'),
        CF_PREDECESSOR_EVIDENCE: join(previous, 'evidence'),
      }),
  }
  const report = checkUpdate(i, bundle, evidence, publicKey, readStatus, env, probe)
  notify?.(notice(i.version, offer, report))
  const preview = { ...offer, ...report }
  if (report.compatibility !== 'compatible') return { ...preview, status: 'unavailable' }
  if (options.action === 'check-channel') {
    if ('notify' in options && options.notify) {
      const file = join(i.home, 'last-update-notice.json')
      const notice = JSON.stringify({ ...offer, target: report.target, notes: report.notes }, null, 2)
      if (existsSync(file) && readFileSync(file, 'utf8') === notice) return { status: 'announced' }
      atomicFile(file, notice)
    }
    return { ...preview, status: 'available' }
  }
  if (
    'automatic' in options &&
    (!report.matchesPolicy ||
      report.automation !== index.automation ||
      report.notes?.downtimeMinutes === undefined ||
      !maintenanceWindow(env.CF_UPDATE_WINDOW_UTC, report.notes.downtimeMinutes, new Date()))
  )
    return {
      ...preview,
      status: 'deferred',
      next: 'Review the automatic policy and UTC maintenance window.',
    }

  if ('automatic' in options && !ready())
    return {
      ...preview,
      status: 'deferred',
      next: 'Review the running images, optional services and agent before automatic installation.',
    }
  const archive = archivePath(i.home, options.archive)
  const key = options.key ? resolve(options.key) : defaultKey
  if (index.expiresAt <= Date.now()) throw new Error('Check the expired update offer again')
  const controller = join(bundle, 'cf.mjs')
  const target = (await import(pathToFileURL(controller).href)) as {
    update: typeof update
    lockedChannel?: unknown
    lockedBackup?: unknown
  }
  if (typeof target.update !== 'function') throw new Error('Unsupported signed controller')
  const automatic = 'automatic' in options
  if (automatic && target.update.guardedAdmission !== true)
    return { ...preview, status: 'deferred', next: 'Use a controller with guarded automatic admission.' }
  if (automatic && !supportsCommand(target.lockedChannel))
    return { ...preview, status: 'deferred', next: 'Use a compatible channel protocol.' }
  if (automatic && !supportsCommand(target.lockedBackup))
    return { ...preview, status: 'deferred', next: 'Use a compatible backup protocol.' }
  const admit = () => {
    if (!ready()) return false
    const now = Date.now()
    return (
      index.expiresAt > now &&
      report.notes?.downtimeMinutes !== undefined &&
      maintenanceWindow(env.CF_UPDATE_WINDOW_UTC, report.notes.downtimeMinutes, new Date(now))
    )
  }
  const result = await withReleaseEvidence(evidence, () =>
    target.update(i, archive, key, !!options.offline, automatic ? admit : undefined),
  )
  if (!result)
    return {
      ...preview,
      status: 'deferred',
      next: 'Recheck the signed offer, remaining UTC window and running services after image downloads.',
    }
  return { ...offer, status: 'installed', controller, evidence, archive, ...result }
}
