import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { signedRelease } from './attestation.ts'
import { Release } from './manifest.ts'

export function signedPredecessor(
  bundle: string,
  directory: string,
  key: string,
  version: string,
  migrations: { name: string; digest: string }[],
) {
  const manifest = Release.parse(
    JSON.parse(readFileSync(join(bundle, 'images', 'release.json'), 'utf8')),
  )
  const evidence = signedRelease(directory, key, bundle, manifest)
  if (
    manifest.version === '0.0.0' ||
    version.localeCompare(manifest.version, 'en', { numeric: true }) <= 0 ||
    manifest.schema !== manifest.migrations.length ||
    !isDeepStrictEqual(manifest.migrations, migrations.slice(0, manifest.schema))
  )
    throw new Error('Require an older signed release with an unchanged migration history')
  return evidence
}
