import { externalAgentPackage } from './external-agent-package.ts'
import { signedPredecessor } from '../deploy/release-predecessor.ts'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { isAbsolute, join, relative, sep } from 'node:path'
import { sourceDigest } from '../deploy/hash.ts'
import { repositoryTemplates } from '../deploy/sandbox/check-inputs.ts'
import { pinnedReference, Release, Upstream } from '../deploy/manifest.ts'
import { verifiedPublication } from './release-notes.ts'
import type { z } from 'zod'
import type { build } from './release-load.ts'
import { files } from '../packages/database/src/history.ts'
import { compactFile, compactLevel, verifiedCompact } from '../packages/database/src/compact.ts'

type Step = { name: string; digest: string }

export function outsideDistribution(bundle: string, ...paths: string[]) {
  const distribution = realpathSync(bundle)
  for (const file of paths) {
    const path = relative(distribution, realpathSync(file))
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
      throw new Error('Keep release inputs and output outside the distribution')
  }
}

// This selects the version to test. Only the new release's signed upgrade evidence confirms it.
export function packagePredecessors(
  version: string,
  migrations: Step[],
  output: string,
  env: NodeJS.ProcessEnv,
) {
  const bundle = env.CF_PREDECESSOR_DIST
  const directory = env.CF_PREDECESSOR_EVIDENCE
  const key = env.CF_RELEASE_PUBLIC_KEY
  if (bundle === undefined && directory === undefined)
    return [{ version: '0.0.0', schema: migrations.length - 1, fixture: true, webCompatible: true }]
  if (!bundle || !directory || !key)
    throw new Error('Provide the predecessor package, its evidence and an independent public key')
  outsideDistribution(output, bundle, directory, key)
  const manifest = signedPredecessor(bundle, directory, key, version, migrations)
  return [{ version: manifest.version, schema: manifest.schema, fixture: false, webCompatible: true }]
}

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
  const compact = history.length >= compactLevel
  if (
    operations.length !== history.length ||
    readdirSync(embedded).length !== history.length + Number(compact) ||
    (compact &&
      (readdirSync(join(embedded, 'compact')).length !== 1 ||
        ![checkout, embedded].every((folder) =>
          verifiedCompact(
            readFileSync(join(folder, compactFile), 'utf8').replaceAll('\r\n', '\n'),
            operations,
          ),
        ))) ||
    operations.some(
      ({ name, digest }, i) =>
        history[i] !== name || hash(checkout, name) !== digest || hash(embedded, name) !== digest,
    )
  )
    throw new Error('Unexpected packaged migration')
}

export function verifyDistribution(bundle: string) {
  const entries = readdirSync(bundle, { withFileTypes: true })
  if (
    !isDeepStrictEqual(entries.map((entry) => entry.name).sort(), [
      'cf.mjs',
      'docs',
      'external-agent',
      'images',
      'templates',
    ]) ||
    entries.some((entry) => (entry.name === 'cf.mjs' ? !entry.isFile() : !entry.isDirectory())) ||
    lstatSync(join(bundle, 'cf.mjs')).nlink !== 1
  )
    throw new Error('Unexpected release entry')
  externalAgentPackage(join(bundle, 'external-agent'), 'verify')
  const app = join(bundle, 'images/app')
  const source = (name: string) => readFileSync(join(import.meta.dirname, '..', name))
  if (
    !readFileSync(join(app, 'src/places.br')).equals(source('packages/core/src/places.br')) ||
    !readFileSync(join(app, 'NOTICE')).includes(source('docs/licenses/geonames.txt'))
  )
    throw new Error('Unexpected packaged places')
  if (sourceDigest(join(import.meta.dirname, '../docs/public')) !== sourceDigest(join(bundle, 'docs')))
    throw new Error('Unexpected packaged guides')
}

export function verifyPackage(
  directory: string,
  publicKey: string,
  inspect: (ref: string, field: string) => string | undefined,
) {
  const bundle = 'dist'
  const images = join(bundle, 'images')
  const manifest = Release.parse(JSON.parse(readFileSync(join(images, 'release.json'), 'utf8')))
  const verified = verifiedPublication(directory, publicKey, bundle, manifest)
  verifyInputs(manifest, verified.record, inspect)
  return verified
}

export function verifyInputs(
  manifest: z.infer<typeof Release>,
  record: z.infer<typeof build>,
  inspect: (ref: string, field: string) => string | undefined,
) {
  const bundle = 'dist'
  const images = join(bundle, 'images')
  verifyDistribution(bundle)
  const predecessors = packagePredecessors(manifest.version, manifest.migrations, bundle, process.env)
  if (
    !isDeepStrictEqual(manifest.predecessors, predecessors) ||
    manifest.version !== record.version ||
    manifest.schema !== record.schema ||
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
      sourceDigest(join(images, service)) !== manifest.images[service] ||
      inspect(record.images[service], '{{index .Config.Labels "org.crawlfoundry.source"}}') !==
        manifest.images[service]
    )
      throw new Error('Unexpected service image')
  }
  if (
    sourceDigest('deploy/templates', [...repositoryTemplates(), 'deploy/agent-role.sql']) !==
    sourceDigest(join(bundle, 'templates'))
  )
    throw new Error('Unexpected packaged templates')
  const bases = Upstream.parse(JSON.parse(readFileSync('deploy/templates/images.json', 'utf8')))
  for (const name of ['postgres', 'valkey', 'proxy'] as const) {
    const expected = bases[name === 'proxy' ? 'caddy' : name]
    const ref = record.images[name]
    if (!pinnedReference(expected, ref, inspect(ref, '{{.Id}}'))) throw new Error('Base image mismatch')
  }
  for (const ref of Object.values(record.images)) {
    if (inspect(ref, '{{.Os}}/{{.Architecture}}') !== 'linux/amd64')
      throw new Error('Missing local amd64 image')
  }
}
