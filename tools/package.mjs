import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { files, queueSchema } from '../packages/database/src/history.ts'
import { databasePackage } from './package-database.ts'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import {
  appendFile,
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
import { SourceBuild } from '../deploy/source-build.ts'
import { checkout, replacement } from '../deploy/source-state.ts'
import { externalAgentPackage } from './external-agent-package.ts'
import { lean } from './lean-build.mjs'
import { compatibleWeb, packagePredecessors } from './release-package.ts'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const { values: options } = parseArgs({
  options: {
    'test-predecessor': { type: 'boolean' },
    // A package for this computer records its commit. A release has its signed record instead.
    // deploy/start.mjs moves it to its place among the packages of this checkout.
    source: { type: 'boolean' },
    // The same, valid for the update of this installation only.
    update: { type: 'string' },
  },
})
const previous = options['test-predecessor']
const source =
  options.source || options.update
    ? SourceBuild.parse({
        build: randomUUID(),
        ...checkout(root),
        ...(options.update && { replaces: replacement(root, resolve(options.update)) }),
      })
    : undefined
const dist = previous
  ? join(root, '.agent-work', 'staging', 'test-predecessor')
  : source
    ? join(root, '.build', 'package')
    : join(root, 'dist')
await mkdir(dist, { recursive: true })
await rm(join(dist, 'source.json'), { force: true })
const current = JSON.parse(await readFile('package.json', 'utf8')).version
const version = previous ? '0.0.0' : current
const schema = previous ? files.slice(0, -1) : files
const database = await databasePackage(schema)
const { migrations } = database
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
// The font reader of the invoices loads its table from a file beside its code. The variant for
// browsers carries the same table inside, so the bundle needs no further file.
const inlineTable = {
  name: 'inline-table',
  setup(ctx) {
    ctx.onResolve({ filter: /^#binary-trie$/ }, ({ resolveDir }) => ({
      path: join(resolveDir, 'binaryTrie.browser.js'),
    }))
  },
}
const components = {
  app: {
    main: 'apps/server/src/main.ts',
    github: 'apps/server/src/github-broker-main.ts',
    'connect-relay': 'apps/server/src/connect-relay-main.ts',
    'analyze-export': 'packages/core/src/analyze-export.ts',
    'read-document': 'packages/core/src/read-document.ts',
    operator: 'apps/server/src/operator.ts',
    backup: 'deploy/backup-main.ts',
  },
  worker: {
    main: 'apps/worker/src/start.ts',
    'read-document': 'packages/core/src/read-document.ts',
    'report-page': 'packages/core/src/report-page.ts',
  },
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
  predecessors: previous ? [] : packagePredecessors(version, migrations, dist, process.env),
  web: '',
  images: {},
}
const scratch = join(root, '.agent-work', 'staging')
await mkdir(scratch, { recursive: true })
const staging = await mkdtemp(join(scratch, 'images-'))
try {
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
        ...database.define,
        CF_COMPATIBLE_WEB: JSON.stringify(compatibleWeb(release.predecessors)),
      },
      plugins: previous ? [fixture, lean, inlineTable] : [lean, inlineTable],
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
    if (
      name === 'app' ||
      Object.values(result.metafile.outputs).some(({ inputs }) =>
        Object.entries(inputs).some(
          ([path, entry]) => path.endsWith('/document-reader.ts') && entry.bytesInOutput > 0,
        ),
      )
    ) {
      const file = join(dir, 'src/read-document.mjs')
      const output = execFileSync(process.execPath, ['--max-old-space-size=96', file, 'plain'], {
        env: {},
        input: 'A short document.',
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: 4096,
        windowsHide: true,
      })
      const read = JSON.parse(output.toString('utf8'))
      if (read.ok !== true || read.text !== 'A short document.')
        throw new Error('Packaged document reader failed')
    }
    await copyFile('LICENSE', join(dir, 'LICENSE'))
    if (name === 'app' || name === 'worker') {
      for (const file of ['NOTICE', 'LICENSE-CONTENT'])
        await copyFile(join('packages/knowledge', file), join(dir, file))
    }
    if (name === 'worker') {
      await cp('apps/web/dist/report', join(dir, 'web/report'), { recursive: true })
      // Exercise the packaged entry point without the checkout or a web directory override.
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `import { reportPage } from './src/report-page.mjs'
           for (const [language, heading] of [['de', 'SEO-Entwicklung'], ['en', 'SEO progress']]) {
             const html = await reportPage({
               language, title: 'Probe', domain: 'example.org', intro: '', sections: [],
               period: { from: '2026-01-01', to: '2026-01-31' }, theme: 'seo', depth: 'full',
             })
             if (!html.includes(heading) || !html.includes('<title>Probe</title>') ||
                 (html.match(/data:[^,]+;base64,d09GM/g) ?? []).length < 3)
               throw new Error('Incomplete worker report page')
           }`,
        ],
        { cwd: dir, env: { NODE_ENV: 'production' } },
      )
      // Invoices are written with these files (apps/worker/src/customer-invoices.ts). pdfkit
      // reads its color profile beside its own code.
      const packages = 'apps/worker/node_modules'
      await mkdir(join(dir, 'src/data'))
      await mkdir(join(dir, 'src/invoice'))
      await copyFile(
        join(packages, 'pdfkit/js/data/sRGB_IEC61966_2_1.icc'),
        join(dir, 'src/data/sRGB_IEC61966_2_1.icc'),
      )
      for (const weight of [400, 600]) {
        const font = `geist-sans-latin-${weight}-normal.woff2`
        await copyFile(
          join(packages, '@fontsource/geist-sans/files', font),
          join(dir, 'src/invoice', font),
        )
      }
      await copyFile('packages/ui/src/brand.png', join(dir, 'src/invoice/brand.png'))
      await copyFile(
        join(packages, '@fontsource/geist-sans/LICENSE'),
        join(dir, 'LICENSE-FONT-geist-sans'),
      )
    }
    const recipe = await readFile('deploy/Dockerfile', 'utf8')
    await writeFile(
      join(dir, 'Dockerfile'),
      name === 'app' ? recipe : recipe.replace(/ARG PG[\s\S]*?# End backup tools/, 'FROM ${BASE}'),
    )
    if (name === 'app') {
      await copyFile('packages/core/src/places.br', join(dir, 'src/places.br'))
      await appendFile(
        join(dir, 'NOTICE'),
        '\n' + (await readFile('docs/licenses/geonames.txt', 'utf8')),
      )
    }
    if (name === 'app' || name === 'worker') {
      // The report page embeds the same fonts in both images.
      const { dependencies } = JSON.parse(await readFile('packages/ui/package.json', 'utf8'))
      for (const font of Object.keys(dependencies).filter((id) => id.startsWith('@fontsource')))
        await copyFile(
          join('packages/ui/node_modules', font, 'LICENSE'),
          join(dir, 'LICENSE-FONT-' + font.split('/')[1]),
        )
    }
    if (name === 'app') {
      if (!previous) await cp('apps/web/dist', join(dir, 'web'), { recursive: true })
      if (previous) {
        const { buildPredecessor } = await import('../apps/web/vite.config.mjs')
        await buildPredecessor(join(dir, 'web'))
        const path = join(dir, 'web/index.html')
        await writeFile(
          path,
          (await readFile(path, 'utf8')).replace(
            'content="' + current + '"',
            'content="' + version + '"',
          ),
        )
      }
      const { buildStarter } = await import('../apps/external-agent/src/starter/build.mjs')
      const { fileName, source } = await buildStarter()
      if (!(await readFile(join(dir, 'web', fileName))).equals(source))
        throw new Error('Rebuild the web app with the current starter')
      release.web = sourceDigest(join(dir, 'web'))
      await copyFile('deploy/probe.mjs', join(dir, 'src/probe.mjs'))
      await database.copy(dir)
    }
    if (name === 'browser') {
      await mkdir(join(dir, 'bridge'))
      await writeFile(join(dir, 'bridge/.keep'), '')
    }
    release.images[name] = sourceDigest(dir)
  }
  // Optional services and the separate computer package are not source installation images.
  if (!previous) {
    await import('../apps/external-agent/computer/build.mjs')
    const computer = join(staging, 'computer')
    await cp('apps/external-agent/computer/dist', computer, { recursive: true })
    await writeFile(join(staging, 'computer.sha256'), sourceDigest(computer) + '\n')
    await import('./package-renderer.mjs')
    const renderer = join(staging, 'renderer')
    await cp('apps/renderer/dist', renderer, { recursive: true })
    await writeFile(join(staging, 'renderer.sha256'), sourceDigest(renderer) + '\n')
    await import('../apps/lab/build.mjs')
    const lab = join(staging, 'lab')
    await cp('apps/lab/dist', lab, { recursive: true })
    await writeFile(join(staging, 'lab.sha256'), sourceDigest(lab) + '\n')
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
} finally {
  await rm(staging, { recursive: true, force: true, maxRetries: 3 })
}
// A removed template must not stay behind from an earlier build.
await rm(join(dist, 'templates'), { recursive: true, force: true, maxRetries: 3 })
await cp('deploy/templates', join(dist, 'templates'), { recursive: true })
await copyFile('deploy/agent-role.sql', join(dist, 'templates/agent-role.sql'))
// The guides for setup, recovery and errors have to be readable without internet.
await rm(join(dist, 'docs'), { recursive: true, force: true, maxRetries: 3 })
if (!previous) await cp('docs/public', join(dist, 'docs'), { recursive: true })
if (!previous) externalAgentPackage(join(dist, 'external-agent'), 'write')
const { repositoryCheckDefine } = await import('../deploy/sandbox/check-inputs.ts')
await build({
  entryPoints: ['deploy/cf.ts'],
  define: repositoryCheckDefine(dist),
  platform: 'node',
  bundle: true,
  target: 'node24',
  format: 'esm',
  outfile: join(dist, 'cf.mjs'),
  legalComments: 'eof',
  plugins: [lean],
})
// Check the actual standalone installer, including ESM initialization, without Docker.
execFileSync(process.execPath, [join(dist, 'cf.mjs'), '--help'], { stdio: 'pipe' })
// Written last, so it also marks a complete package.
if (source) await writeFile(join(dist, 'source.json'), JSON.stringify(source, null, 2) + '\n')
console.log('Packaged ' + Object.keys(components).join(', ') + ' for ' + version)
