import { existsSync, readFileSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { backupHealth } from '@crawlfoundry/contracts/session'
import { signedRelease } from './attestation.ts'
import type { Installation } from './config.ts'
import { Release } from './manifest.ts'

import { signedPredecessor } from './release-predecessor.ts'
import { optionalFiles, type OptionalServices } from './optional-services.ts'

const lines = z.array(z.string().trim().min(1).max(500)).max(50)
const notes = z.strictObject({
  features: lines,
  steps: lines,
  fixes: lines.optional(),
  security: lines.optional(),
  breaking: lines.optional(),
})
export const Notes = z.strictObject({
  version: Release.shape.version,
  automation: z.enum(['manual', 'patch', 'feature']).optional(),
  downtimeMinutes: z.int().nonnegative().optional(),
  published: z.iso.date(),
  de: notes,
  en: notes,
})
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

export function updateBlocker(status: Record<string, unknown>, schema: number) {
  if (!status.installed || status.paused) return 'Complete setup or recovery before updating.'
  if (status.schema !== schema) return 'Check the installed schema against the required predecessor.'
  if (status.pending !== 0 || status.reserved !== '0')
    return 'Finish outstanding work and reconcile reservations before updating.'
  return null
}

type Services = OptionalServices & Pick<Installation, 'home' | 'mode' | 'siteCrawl'>
export function sameServices(i: Services, templates: string) {
  return [
    'compose.yaml',
    'preview.yaml',
    i.mode + '.yaml',
    ...(i.siteCrawl ? ['site-crawl.yaml'] : []),
    ...optionalFiles(i),
  ].every((name) => readFileSync(join(templates, name)).equals(readFileSync(join(i.home, name))))
}

type Local = Services & {
  version: string
  images: Partial<Installation['images']> & { CF_POSTGRES_IMAGE: string }
}

export function releaseAutomation(previousVersion: string, info: z.infer<typeof Notes>, now: number) {
  if (
    !info.automation ||
    info.automation === 'manual' ||
    info.downtimeMinutes === undefined ||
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
      n.breaking?.length !== 0 ||
      !n.fixes ||
      !n.security ||
      (patch ? n.features.length || !(n.fixes.length || n.security.length) : !n.features.length)
    )
      return 'manual'
  }
  return info.automation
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
    const images = i.images
    return (
      old.version === i.version &&
      old.schema === release.schema &&
      old.images.app === images.CF_APP_IMAGE &&
      old.images.worker === images.CF_WORKER_IMAGE &&
      old.images.browser === images.CF_BROWSER_IMAGE &&
      old.images.postgres === images.CF_POSTGRES_IMAGE &&
      old.images.valkey === images.CF_VALKEY_IMAGE &&
      (i.mode !== 'caddy' || old.images.proxy === images.CF_CADDY_IMAGE)
    )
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
  next: string
  target?: string
  targetSchema?: number
  notes?: z.infer<typeof Notes> | null
  schema?: number
  backup?: ReturnType<typeof backupHealth>['status']
  backupAt?: number | null
  verifiedAt?: number | null
}

// Only the installed controller may run. Treat the candidate as data, including its notes.
export function checkUpdate(
  i: Local,
  bundle: string,
  proof: string | undefined,
  key: string | undefined,
  readStatus: () => Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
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
  const target = { current, target: release.version, targetSchema: release.schema, notes: info }
  const source = release.predecessors.find((p) => p.version === current)
  if (
    evidence.previousVersion !== current ||
    !source?.webCompatible ||
    source.fixture ||
    source.schema > release.schema ||
    release.version.localeCompare(current, 'en', { numeric: true }) <= 0
  )
    return {
      ...target,
      compatibility: 'blocked',
      next: 'Choose a newer release that supports this installation.',
    }
  if (i.images.CF_POSTGRES_IMAGE !== evidence.images.postgres)
    return {
      ...target,
      compatibility: 'blocked',
      next: 'Review the PostgreSQL image transition separately.',
    }
  try {
    if (!sameServices(i, templates))
      return { ...target, compatibility: 'blocked', next: 'Review changed service definitions.' }
    const space = statfsSync(i.home)
    if (space.bavail * space.bsize < release.minimumFreeMiB * 1048576)
      return { ...target, compatibility: 'blocked', next: 'Free space in the installation directory.' }
    const db = Status.parse(readStatus())
    const state = {
      ...target,
      schema: db.schema,
      backup: backupHealth(db, Date.now()).status,
      backupAt: db.backupAt,
      verifiedAt: db.verifiedAt,
    }
    const next = updateBlocker(db, source.schema)
    if (next) return { ...state, compatibility: 'blocked', next }
    const choice = env.CF_UPDATE_POLICY
    const policy = choice === 'patch' || choice === 'feature' ? choice : 'manual'
    const automation =
      state.backup === 'verified' &&
      db.verifiedAt !== null &&
      db.verifiedAt <= Date.now() &&
      db.schema === release.schema &&
      eligible(i, info, release, key, env)
        ? (info?.automation ?? 'manual')
        : 'manual'
    return {
      ...state,
      policy,
      automation,
      matchesPolicy: automation !== 'manual' && policy === automation,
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
