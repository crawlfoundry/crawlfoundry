// Builds and pushes the public images from a finished package (corepack pnpm package).
//   node tools/release-images.mjs --registry ghcr.io/OWNER --tag 0.0.2 [--attest] [--builder NAME]
// The installer image contains the digests of all other images. Verifying its
// signature therefore covers the complete installation.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { sourceDigest } from '../deploy/hash.ts'
import { installerManifest } from '../deploy/manifest.ts'
import { checkPostgresIndex } from './release-package.ts'

process.chdir(resolve(import.meta.dirname, '..'))
const { values: v } = parseArgs({
  options: {
    registry: { type: 'string' },
    tag: { type: 'string' },
    builder: { type: 'string' },
    platforms: { type: 'string', default: 'linux/amd64,linux/arm64' },
    attest: { type: 'boolean' },
    'check-postgres': { type: 'boolean' },
  },
})
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const release = json('dist/images/release.json')
const pins = json('dist/templates/images.json')
const platforms = v.platforms.split(',')
if (!/^[a-z0-9][a-z0-9._-]*(:\d{1,5})?(\/[a-z0-9][a-z0-9._-]*)*$/.test(v.registry ?? ''))
  throw new Error('Choose --registry HOST/OWNER')
if (v.tag !== release.version)
  throw new Error('The tag must match the packaged version ' + release.version)
if (
  v.registry === 'ghcr.io/crawlfoundry' &&
  (!release.predecessors.length || release.predecessors.some((p) => p.fixture || !p.publication))
)
  throw new Error('Build with verified published predecessors first')
if (platforms.some((name) => !['linux/amd64', 'linux/arm64'].includes(name)))
  throw new Error('Unsupported platform')

const computerDir = join('dist/images', 'computer')
const computerSource = sourceDigest(computerDir)
if (readFileSync(computerDir + '.sha256', 'utf8').trim() !== computerSource)
  throw new Error('Unexpected packaged computer')

const rendererDir = join('dist/images', 'renderer')
const rendererSource = platforms.includes('linux/amd64') ? sourceDigest(rendererDir) : undefined
if (rendererSource && readFileSync(rendererDir + '.sha256', 'utf8').trim() !== rendererSource)
  throw new Error('Unexpected packaged renderer')

const labDir = join('dist/images', 'lab')
const labSource = platforms.includes('linux/amd64') ? sourceDigest(labDir) : undefined
if (labSource && readFileSync(labDir + '.sha256', 'utf8').trim() !== labSource)
  throw new Error('Unexpected packaged lab')

const stage = resolve('.agent-work/staging')
mkdirSync(stage, { recursive: true })
const work = mkdtempSync(join(stage, 'publish-'))
const builder = v.builder ? ['--builder', v.builder] : []
const buildx = (...args) =>
  execFileSync('docker', ['buildx', ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
const result = (file) => {
  const digest = json(file)['containerimage.digest'] ?? json(file)['containerimage.descriptor']?.digest
  if (!/^sha256:[0-9a-f]{64}$/.test(digest ?? '')) throw new Error('No image digest')
  return digest
}

// Copy the pinned platform manifests of an upstream image under one index.
// Upstream tags move and disappear, the copy does not.
function mirror(name, preview = false) {
  const pin = pins[name]
  const target = v.registry + '/' + name
  const sources = platforms.map((platform) => {
    const digest = platform === 'linux/amd64' ? pin.manifest : pin.arm64
    if (!digest) throw new Error('No pinned ' + platform + ' image for ' + name)
    return pin.image.replace(/:[^:/]+$/, '') + '@' + digest
  })
  const file = join(work, name + '.json')
  const output = buildx(
    'imagetools',
    'create',
    ...builder,
    ...(preview ? ['--dry-run'] : ['--metadata-file', file]),
    '-t',
    target + ':' + v.tag,
    ...sources,
  )
  if (!preview) return target + '@' + result(file)
  // Buildx prints the index bytes followed by a line break.
  const index = output.toString('utf8').replace(/\r?\n$/, '')
  return target + '@sha256:' + createHash('sha256').update(index).digest('hex')
}

function build(name, dir, args, targets = platforms, source = release.images[name]) {
  const target = v.registry + '/' + name
  const file = join(work, name + '.json')
  buildx(
    'build',
    ...builder,
    '--platform',
    targets.join(','),
    ...(v.attest ? ['--provenance=mode=max', '--sbom=true'] : ['--provenance=false']),
    '--metadata-file',
    file,
    ...args.flatMap((value) => ['--build-arg', value]),
    '--label',
    'org.opencontainers.image.source=https://github.com/crawlfoundry/crawlfoundry',
    '--label',
    'org.opencontainers.image.version=' + v.tag,
    '--label',
    'org.crawlfoundry.source=' + (source ?? 'installer'),
    '-t',
    target + ':' + v.tag,
    '--push',
    dir,
  )
  return target + '@' + result(file)
}

try {
  if (v['check-postgres']) checkPostgresIndex(release.predecessors, mirror('postgres', true))
  else publish()
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 })
}

// Compose needs an OCI package, separate from the image used by its three services.
function publishComputer(base) {
  const image = build('computer', computerDir, ['BASE=' + base], platforms, computerSource)
  const name = v.registry + '/computer-package'
  const tag = name + ':' + v.tag
  const path = join(work, 'compose.yaml')
  const template = readFileSync(join(computerDir, 'compose.yaml'), 'utf8')
  const marker = '${CF_COMPUTER_IMAGE:?}'
  if (template.split(marker).length !== 2) throw new Error('Unexpected computer image reference')
  writeFileSync(path, template.replace(marker, image))
  const compose = (file) => ['compose', '-f', file, '--profile', 'setup']
  const model = (file) =>
    JSON.parse(
      execFileSync('docker', [...compose(file), 'config', '--format', 'json'], { encoding: 'utf8' }),
    )
  const expected = model(path)
  const { services } = expected
  if (
    Object.keys(services).length !== 3 ||
    ['agent', 'bridge', 'start'].some((key) => services[key]?.image !== image)
  )
    throw new Error('Unexpected computer services')
  execFileSync('docker', [...compose(path), 'publish', '--yes', tag], { stdio: 'inherit' })
  const raw = buildx('imagetools', 'inspect', ...builder, '--raw', tag)
  const ref = name + '@sha256:' + createHash('sha256').update(raw).digest('hex')
  if (!isDeepStrictEqual(model('oci://' + ref), expected))
    throw new Error('Unexpected published computer package')
  return { image, package: ref, source: computerSource }
}

function publish() {
  const base = mirror('node')
  const cli = mirror('cli')
  const images = { postgres: mirror('postgres') }
  checkPostgresIndex(release.predecessors, images.postgres)
  for (const name of ['valkey', 'caddy']) images[name] = mirror(name)
  for (const name of Object.keys(release.images))
    images[name] = build(name, join('dist/images', name), [
      'BASE=' + base,
      ...(name === 'app' ? ['PG=' + images.postgres] : []),
    ])
  const computer = publishComputer(base)
  const renderer = rendererSource
    ? build('renderer', rendererDir, [], ['linux/amd64'], rendererSource)
    : undefined
  const lab = labSource ? build('lab', labDir, [], ['linux/amd64'], labSource) : undefined
  const context = join(work, 'installer')
  mkdirSync(join(context, 'images', 'app'), { recursive: true })
  for (const name of ['cf.mjs', 'templates', 'images/release.json', 'images/app/web'])
    cpSync(join('dist', name), join(context, name), { recursive: true })
  for (const name of ['Dockerfile', 'main.mjs'])
    cpSync(join('deploy/installer', name), join(context, name))
  cpSync('LICENSE', join(context, 'LICENSE'))
  for (const platform of platforms) {
    const manifest = installerManifest(platform, {
      platforms,
      images,
      computer,
      renderer,
      rendererSource,
      lab,
      labSource,
    })
    writeFileSync(
      join(context, 'published-' + platform.slice('linux/'.length) + '.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    )
  }
  const installer = build('crawlfoundry', context, ['BASE=' + base, 'CLI=' + cli])
  // One line per image for the signing step.
  writeFileSync(
    'dist/published-images.txt',
    [
      installer,
      base,
      cli,
      ...Object.values(images),
      computer.image,
      computer.package,
      ...(renderer ? [renderer] : []),
      ...(lab ? [lab] : []),
    ].join('\n') + '\n',
  )
  console.log(installer)
}
