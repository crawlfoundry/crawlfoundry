import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Installation } from './config.ts'
import { atomicFile } from './files.ts'
import { serviceDigest } from './hash.ts'
import type { Release } from './manifest.ts'
import type { SourceProbe } from './source-release.ts'

const prefix = 'crawlfoundry.local/'
const tag = z.string().regex(/^crawlfoundry\.local\/[a-z]+:[0-9a-f]{20}$/)
const commit = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
const Source = z.strictObject({ build: z.uuid(), commit: commit.optional(), changed: z.boolean() })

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
    })
    .optional(),
})
export type SourceBuild = z.infer<typeof SourceBuild>

// Kept in the installation: the build it runs and the service files that build delivered.
const Installed = Source.extend({ services: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)) })
const name = 'source.json'

export function readSourceBuild(bundle: string) {
  const file = join(bundle, name)
  return existsSync(file) ? SourceBuild.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined
}

export function installedSource(home: string) {
  const file = join(home, name)
  return existsSync(file) ? Installed.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined
}

export function recordSource(home: string, build: SourceBuild, templates: string) {
  const services = Object.fromEntries(
    readdirSync(templates, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name, serviceDigest(readFileSync(join(templates, entry.name), 'utf8'))]),
  )
  const { replaces, ...source } = build
  void replaces
  atomicFile(join(home, name), JSON.stringify(Installed.parse({ ...source, services })))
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
  const newer = known ? target.commit === known : same || order > 0 || rows.length < release.schema
  // An interrupted update has already passed this check and may have migrated the database.
  if (!resuming && (order < 0 || !newer))
    throw new Error(
      'Cannot confirm that this source is newer than the installed build. Update from a Git checkout with newer commits.',
    )
  return { version: i.version, schema: rows.length }
}
