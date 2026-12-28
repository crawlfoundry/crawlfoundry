import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Installation } from './config.ts'
import { atomicFile } from './files.ts'
import { serviceDigests } from './hash.ts'
import type { Release } from './manifest.ts'
import type { SourceProbe } from './source-release.ts'
import { sameBuild } from './source-state.ts'

const prefix = 'crawlfoundry.local/'
const tag = z.string().regex(/^crawlfoundry\.local\/[a-z]+:[0-9a-f]{20}$/)
const commit = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
export const Source = z.strictObject({
  build: z.uuid(),
  commit: commit.optional(),
  changed: z.boolean(),
})
const Services = z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/))

// Lies beside cf.mjs in a package somebody built for their own computer. A release refuses this
// entry (verifyDistribution in tools/release-package.ts), so it is never signed or published.
export const SourceBuild = Source.extend({
  // Only this installation in exactly this state may switch to the package.
  replaces: z
    .strictObject({
      installation: z.string().regex(/^cf[a-f0-9]{16}$/),
      images: z.strictObject({ app: tag, worker: tag, browser: tag }),
      // The installed commit. The packager found it in the history of the new source.
      commit: commit.optional(),
      // The original files of an installation from before its own record of them.
      services: Services.optional(),
    })
    .optional(),
})
export type SourceBuild = z.infer<typeof SourceBuild>

// Kept in the installation: the build it runs and the service files that build delivered.
const Installed = Source.extend({ services: Services })
const name = 'source.json'

export function readSourceBuild(bundle: string) {
  const file = join(bundle, name)
  return existsSync(file) ? SourceBuild.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined
}

export const sourceOf = ({ build, commit, changed }: z.infer<typeof Source>) =>
  Source.parse({ build, commit, changed })

export function installedSource(home: string) {
  const file = join(home, name)
  return existsSync(file) ? Installed.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined
}

export function recordSource(home: string, build: SourceBuild, templates: string) {
  const services = serviceDigests(templates)
  atomicFile(join(home, name), JSON.stringify(Installed.parse({ ...sourceOf(build), services })))
}

// Two builds can carry the same version and still differ in service files and schema.
export function requireOwnBuild(
  { home, images }: Pick<Installation, 'home' | 'images'>,
  bundle: string,
) {
  const own = readSourceBuild(bundle)
  const signed = images.CF_APP_IMAGE.includes('@')
  if (own && signed) throw new Error('This installation uses a signed release. Use its signed package.')
  const runs = signed ? undefined : installedSource(home)
  if ((!own && !runs) || (own && runs && sameBuild(own, runs))) return
  throw new Error(
    'This installation runs another build' +
      (runs?.commit ? ' from commit ' + runs.commit.slice(0, 12) : '') +
      ', and its package is not in this folder. Run node deploy/start.mjs --home "' +
      home +
      '" in the source folder. It says how to get the package back.',
  )
}

type Local = Pick<Installation, 'id' | 'home' | 'version'> & { images: Partial<Installation['images']> }

// A release names its tested predecessor. A source build proves instead that it was made for this
// installation, that its migrations continue this database and that it is not older.
export function localPredecessor(
  i: Local,
  build: SourceBuild | undefined,
  release: z.infer<typeof Release>,
  probe: SourceProbe,
  resuming = false,
) {
  const target = build?.replaces
  if (!target) return
  let same = true
  if (target.installation !== i.id)
    throw new Error('This package was built for another installation. Run the update for this one.')
  for (const service of ['app', 'worker', 'browser'] as const) {
    const ref = i.images[('CF_' + service.toUpperCase() + '_IMAGE') as keyof Installation['images']]
    const digest = ref?.slice((prefix + service + ':').length)
    if (!ref || !digest || ref !== target.images[service] || !probe.source(ref).startsWith(digest))
      throw new Error('This package was built for another state of this installation. Build it again.')
    same &&= release.images[service].startsWith(digest)
  }
  const rows = probe.history().split('\n')
  if (
    rows.length > release.schema ||
    rows.some((row, index) => row !== index + 1 + '|' + release.migrations[index]?.digest)
  )
    throw new Error(
      'The migrations of this source do not continue the database of this installation. Nothing was changed.',
    )
  const order = release.version.localeCompare(i.version, 'en', { numeric: true })
  const known = installedSource(i.home)?.commit
  const newer = same || order > 0 || rows.length < release.schema
  // An interrupted update has already passed these checks and may have migrated the database.
  if (!resuming && order < 0)
    throw new Error('This source has a lower version than the installation. Nothing was changed.')
  if (!resuming && known && target.commit !== known)
    throw new Error(
      'This package does not continue the installed commit ' +
        known.slice(0, 12) +
        ', so it is not proven to be newer. Build it again from a checkout that contains this commit.',
    )
  if (!resuming && !known && !newer)
    throw new Error(
      'Nothing shows that this source is newer. The installation has no record of its commit, and the source brings ' +
        'neither new database steps nor a higher version. The installed version keeps running. ' +
        'Repeat the update once the source contains new database steps.',
    )
  return { version: i.version, schema: rows.length }
}
