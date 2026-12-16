import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { files, queueSchema } from '../packages/database/src/history.ts'
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  writeFile,
  mkdtemp,
  rename,
  realpath,
  rm,
} from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { sourceDigest } from '../deploy/hash.ts'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const previous = process.argv.includes('--test-predecessor')
const dist = previous ? join(root, '.agent-work', 'staging', 'test-predecessor') : join(root, 'dist')
await mkdir(dist, { recursive: true })
const staging = await mkdtemp(join(dist, 'images-'))
const current = JSON.parse(await readFile('package.json', 'utf8')).version
const version = previous ? '0.0.0' : current
const schema = previous ? files.slice(0, -1) : files
const migrations = await Promise.all(
  schema.map(async (name) => ({
    name,
    digest: createHash('sha256')
      .update(
        (await readFile(join('packages/database/migrations', name), 'utf8')).replaceAll('\\r\\n', '\\n'),
      )
      .digest('hex'),
  })),
)
if (
  !(await readFile('apps/server/src/app.ts', 'utf8')).includes(
    "export const release = '" + current + "'",
  ) ||
  !(await readFile('apps/web/dist/index.html', 'utf8')).includes(
    'name="cf-release" content="' + current + '"',
  )
)
  throw new Error('Build the selected web and server version before packaging')
const fixture = {
  name: 'test-predecessor',
  setup(ctx) {
    ctx.onLoad({ filter: /[/\\\\]packages[/\\\\]database[/\\\\]src[/\\\\]history\.ts$/ }, () => ({
      contents:
        'export const files=' +
        JSON.stringify(schema) +
        ';export const schemaLevel=files.length;export const queueSchema=' +
        queueSchema,
      loader: 'ts',
    }))
    ctx.onLoad({ filter: /[/\\\\]apps[/\\\\]server[/\\\\]src[/\\\\]app\.ts$/ }, async ({ path }) => ({
      contents: (await readFile(path, 'utf8')).replace(
        "export const release = '" + current + "'",
        "export const release = '" + version + "'",
      ),
      loader: 'ts',
    }))
  },
}
const components = {
  app: {
    main: 'apps/server/src/main.ts',
    'analyze-export': 'packages/core/src/analyze-export.ts',
    operator: 'apps/server/src/operator.ts',
  },
  worker: { main: 'apps/worker/src/main.ts' },
  browser: { main: 'apps/worker/src/browser.ts', preview: 'apps/worker/src/preview.ts' },
}
const release = {
  version,
  platform: 'linux/amd64',
  postgres: 18,
  queueSchema,
  schema: schema.length,
  migrations,
  keyVersion: 1,
  minimumFreeMiB: 2048,
  predecessors: previous
    ? []
    : [{ version: '0.0.0', schema: schema.length - 1, fixture: true, webCompatible: true }],
  web: '',
  images: {},
}
for (const [name, entryPoints] of Object.entries(components)) {
  const dir = join(staging, name)
  await mkdir(join(dir, 'src'), { recursive: true })
  const result = await build({
    entryPoints,
    outdir: join(dir, 'src'),
    outExtension: { '.js': '.mjs' },
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    splitting: true,
    define: {
      CF_COMPATIBLE_WEB: JSON.stringify(
        release.predecessors
          .filter((p) => p.webCompatible)
          .map((p) => p.version)
          .join(','),
      ),
    },
    plugins: previous ? [fixture] : [],
    metafile: true,
    minifyWhitespace: true,
    legalComments: 'eof',
    banner: {
      js: "import {createRequire as _cfRequire} from 'node:module'; const require=_cfRequire(import.meta.url);",
    },
  })
  if (
    name === 'browser' &&
    Object.keys(result.metafile.inputs).some((path) =>
      /packages\/(database|core)|node_modules\/(pg|better-auth)/.test(path),
    )
  )
    throw new Error('Fetch service has an unexpected dependency')
  await copyFile('LICENSE', join(dir, 'LICENSE'))
  await copyFile('deploy/Dockerfile', join(dir, 'Dockerfile'))
  if (name === 'app') {
    if (!previous) await cp('apps/web/dist', join(dir, 'web'), { recursive: true })
    if (previous) {
      const { buildPredecessor } = await import('../apps/web/vite.config.mjs')
      await buildPredecessor(join(dir, 'web'))
      const path = join(dir, 'web/index.html')
      await writeFile(
        path,
        (await readFile(path, 'utf8')).replace('content="' + current + '"', 'content="' + version + '"'),
      )
    }
    release.web = sourceDigest(join(dir, 'web'))
    await copyFile('deploy/probe.mjs', join(dir, 'src/probe.mjs'))
    await mkdir(join(dir, 'migrations'))
    for (const file of schema) {
      await copyFile(join('packages/database/migrations', file), join(dir, 'migrations', file))
    }
  }
  if (name === 'browser') {
    await mkdir(join(dir, 'bridge'))
    await writeFile(join(dir, 'bridge/.keep'), '')
  }
  release.images[name] = sourceDigest(dir)
}
await writeFile(join(staging, 'release.json'), JSON.stringify(release, null, 2) + '\n')
const target = join(dist, 'images')
try {
  const path = await realpath(target)
  if (path !== target || dirname(path) !== dist) throw new Error('Unexpected image output directory')
  await rm(path, { recursive: true, maxRetries: 3 })
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
await rename(staging, target)
await cp('deploy/templates', join(dist, 'templates'), { recursive: true })
await build({
  entryPoints: ['deploy/cf.ts'],
  platform: 'node',
  bundle: true,
  target: 'node24',
  format: 'esm',
  outfile: join(dist, 'cf.mjs'),
  legalComments: 'eof',
})
// Check the actual standalone installer, including ESM initialization, without Docker.
execFileSync(process.execPath, [join(dist, 'cf.mjs'), '--help'], { stdio: 'pipe' })
console.log('Packaged ' + Object.keys(components).join(', ') + ' for ' + version)
