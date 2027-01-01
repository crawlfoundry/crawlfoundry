import { externalAgentPackage } from './external-agent-package.ts'
import { signedPredecessor } from '../deploy/release-predecessor.ts'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { isAbsolute, join, relative, sep } from 'node:path'
import { serviceDigest, sourceDigest } from '../deploy/hash.ts'
import { repositoryTemplates } from '../deploy/sandbox/check-inputs.ts'
import { ImageRef, pinnedReference, Published, Release, Upstream } from '../deploy/manifest.ts'
import { verifiedPublication } from './release-notes.ts'
import type { z } from 'zod'
import type { build } from './release-load.ts'
import { files } from '../packages/database/src/history.ts'
import { compactFile, compactLevel, verifiedCompact } from '../packages/database/src/compact.ts'

type Step = { name: string; digest: string }
type Predecessors = z.infer<typeof Release>['predecessors']

export function compatibleWeb(predecessors: Predecessors) {
  return predecessors
    .filter((p) => p.webCompatible && !p.publication)
    .map((p) => p.version)
    .join(',')
}

export function checkPostgresIndex(predecessors: Predecessors, ref: string) {
  for (const previous of predecessors) {
    if (previous.publication && previous.publication.images.postgres !== ref)
      throw new Error('PostgreSQL index differs from signed installer ' + previous.version)
  }
}

const registry = 'ghcr.io/crawlfoundry/'
const repository = 'crawlfoundry/crawlfoundry'
const identity = 'https://github.com/' + repository + '/.github/workflows/images.yml@refs/heads/main'

function command(tool: string, args: string[]) {
  return execFileSync(tool, args, {
    encoding: 'utf8',
    timeout: 300000,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

// The registry supplies candidates only. Never inspect a moving tag or run the old installer.
export function imagePredecessors(version: string, migrations: Step[], listing: string, run = command) {
  const candidates = new Map<string, string>()
  for (const row of listing.trim().split(/\r?\n/)) {
    const [tag, digest, extra] = row.split('\t')
    if (
      !tag ||
      extra !== undefined ||
      candidates.has(tag) ||
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag) ||
      tag === '0.0.0' ||
      version.localeCompare(tag, 'en', { numeric: true }) <= 0
    )
      throw new Error('Invalid or newer installer version')
    candidates.set(tag, ImageRef.parse(registry + 'crawlfoundry@' + digest))
  }
  const older = [...candidates].sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true }))
  return older.map(([tag, installer]) => {
    run('cosign', [
      'verify',
      '--certificate-identity',
      identity,
      '--certificate-oidc-issuer',
      'https://token.actions.githubusercontent.com',
      '--certificate-github-workflow-repository',
      repository,
      installer,
    ])
    // Both platforms share the same service indexes. Only amd64 includes the optional browser images.
    const contents = (file: string) =>
      run('docker', [
        'run',
        '--rm',
        '--platform=linux/amd64',
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--entrypoint=cat',
        installer,
        '/srv/crawl/' + file,
      ])
    const read = (file: string): unknown => JSON.parse(contents('images/' + file))
    const previous = Release.parse(read('release.json'))
    const { images, renderer, lab, labSource, platforms } = Published.parse(read('published.json'))
    if (
      previous.version !== tag ||
      previous.schema !== previous.migrations.length ||
      !isDeepStrictEqual(previous.migrations, migrations.slice(0, previous.schema)) ||
      !platforms.includes('linux/amd64') ||
      !platforms.includes('linux/arm64') ||
      Object.entries(images).some(([name, ref]) => !ref.startsWith(registry + name + '@')) ||
      (renderer && !renderer.startsWith(registry + 'renderer@')) ||
      (lab && (!labSource || !lab.startsWith(registry + 'lab@')))
    )
      throw new Error('Unexpected published installer or migration history')
    const labFiles = lab
      ? Object.fromEntries(
          ['lab.yaml', 'lab-firewall.yaml', 'renderer.seccomp', 'renderer.LICENSE'].map((name) => [
            name,
            serviceDigest(contents('templates/' + name)),
          ]),
        )
      : undefined
    return {
      version: tag,
      schema: previous.schema,
      fixture: false,
      webCompatible: true,
      publication: { installer, images, ...(renderer && { renderer }), ...(lab && { lab, labFiles }) },
    }
  })
}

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
  const listing = env.CF_IMAGE_VERSIONS
  if (listing !== undefined) {
    if (
      bundle !== undefined ||
      directory !== undefined ||
      key !== undefined ||
      env.CF_RELEASE_EVIDENCE !== undefined ||
      env.CF_ISOLATED_INSTALL_TEST === 'yes'
    )
      throw new Error('Choose one release path')
    return imagePredecessors(version, migrations, readFileSync(listing, 'utf8'))
  }
  if (bundle === undefined && directory === undefined) {
    if (env.CF_ISOLATED_INSTALL_TEST === 'yes')
      return [{ version: '0.0.0', schema: migrations.length - 1, fixture: true, webCompatible: true }]
    return []
  }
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
    !lstatSync(join(images, 'app', 'web', `starter-${manifest.version}.tgz`)).isFile() ||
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
