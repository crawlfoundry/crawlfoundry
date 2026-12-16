import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { sourceDigest } from '../deploy/hash.ts'
import { Release, Upstream } from '../deploy/manifest.ts'
import { signedRelease } from '../deploy/attestation.ts'
import { files } from '../packages/database/src/history.ts'

type Step = { name: string; digest: string }
export function verifyMigrations(
  operations: Step[],
  history: string[],
  checkout: string,
  embedded: string,
) {
  const hash = (folder: string, name: string) =>
    createHash('sha256')
      .update(readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n'))
      .digest('hex')
  if (
    operations.length !== history.length ||
    readdirSync(embedded).length !== history.length ||
    operations.some(
      ({ name, digest }, i) =>
        history[i] !== name || hash(checkout, name) !== digest || hash(embedded, name) !== digest,
    )
  )
    throw new Error('Unexpected packaged migration')
}

export function verifyPackage(
  directory: string,
  publicKey: string,
  inspect: (ref: string, field: string) => string | undefined,
) {
  const bundle = 'dist'
  const images = join(bundle, 'images')
  const manifest = Release.parse(JSON.parse(readFileSync(join(images, 'release.json'), 'utf8')))
  const record = signedRelease(directory, publicKey, bundle, manifest)
  if (
    manifest.migrations.length !== record.schema ||
    manifest.web !== sourceDigest('apps/web/dist') ||
    manifest.web !== sourceDigest(join(images, 'app', 'web'))
  )
    throw new Error('Package identity mismatch')
  verifyMigrations(
    manifest.migrations,
    files,
    'packages/database/migrations',
    join(images, 'app', 'migrations'),
  )
  for (const service of ['app', 'worker', 'browser'] as const) {
    if (
      inspect(record.images[service], '{{index .Config.Labels "org.crawlfoundry.source"}}') !==
      manifest.images[service]
    )
      throw new Error('Unexpected service image')
  }
  if (sourceDigest('deploy/templates') !== sourceDigest(join(bundle, 'templates')))
    throw new Error('Unexpected packaged templates')
  const bases = Upstream.parse(JSON.parse(readFileSync('deploy/templates/images.json', 'utf8')))
  for (const name of ['postgres', 'valkey', 'proxy'] as const) {
    const expected = bases[name === 'proxy' ? 'caddy' : name]
    const ref = record.images[name]
    if (!expected || !ref.endsWith('@' + expected.manifest) || inspect(ref, '{{.Id}}') !== expected.id)
      throw new Error('Base image mismatch')
  }
  return record
}
