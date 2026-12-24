// Loading about 1,400 modules in every test process takes longer than most tests.
// One build per run shares them between all test files. Assertions stay the same.
import { globSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build, stop } from 'esbuild'

// The bundler is short-lived. Cleaning up its memory less often saves a quarter of its time.
process.env.GOGC ??= '400'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// These find their own binaries or assets next to their source files.
const separate =
  /^(@embedded-postgres|playwright|playwright-core|vite|rolldown|esbuild|typescript|eslint|@?typescript-eslint|sharp|@img|lightningcss|@vitejs|prettier|lighthouse|chrome-launcher)(\/|$|-)/
// Tests and tools that start one of these programs start its built copy instead.
// Node would translate every module of the source again for each start.
const programs = [
  'apps/external-agent/src/main.ts',
  'apps/worker/src/browser.ts',
  'tools/github-service.ts',
  'tools/provider-import.ts',
  'tools/release-update.ts',
].map((file) => resolve(root, file))
// Tests that package the installer with their own Docker start from finished bundles.
const installer = [
  'deploy/cf.ts',
  'deploy/config.ts',
  'deploy/control.ts',
  'tests/fast/update-docker.ts',
].map((file) => resolve(root, file))
// Too large for a build of its own that pays off for a single start.
const large = resolve(root, 'apps/worker/src/main.ts')
const started =
  /fileURLToPath\(new URL\('([^']+\.ts)', import\.meta\.url\)\)|join\(import\.meta\.dirname, '([^']+\.ts)'\)|'((?:apps|deploy|tests|tools)\/[^']+\.ts)'/g
// A helper that starts itself again. It compares its own address with the started file.
const itself = /fork\(new URL\(import\.meta\.url\)/
const worker = /fork\(\s*new URL\('(\.\.?\/[^']+)\.ts', import\.meta\.url\)/g

// Test files share a process, so what a service remembers starts empty for each of them.
const forgets = (file, text) => {
  if (!/[\\/](core|database|server|worker)[\\/]src[\\/]/.test(file)) return ''
  const kept = [...text.matchAll(/^const (\w+) = new (?:Map|Set)<.*>\(\)$|^let (\w+) = 0$/gm)]
  const resets = kept.map(([, memory, count]) => (memory ? memory + '.clear()' : count + ' = 0'))
  return resets.length
    ? `\nglobalThis[Symbol.for('crawlfoundry.tests')]?.resets?.push(() => { ${resets.join('; ')} })\n`
    : ''
}

export async function bundleTests(files, outdir) {
  await rm(outdir, { recursive: true, force: true })
  const output = (file) => join(outdir, relative(root, file)).replace(/\.(ts|mjs)$/, '.js')
  const workers = new Set()
  for (const file of [...globSync(['tools/*.ts', 'tests/{,*/}!(*.test).ts'], { cwd: root }), ...files]) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const [, path] of text.matchAll(worker)) workers.add(resolve(root, dirname(file), path + '.ts'))
    if (itself.test(text)) workers.add(resolve(root, file))
    if (text.includes("'apps/worker/src/main.ts'")) workers.add(large)
  }
  const services = new Map()
  // Builds a program as soon as the first file that starts it is found.
  const startedBy = (file, text) =>
    !file.endsWith('.ts') || !text.includes('process.execPath')
      ? text
      : text.replace(started, (all, address, joined, path) => {
          const target = path ? resolve(root, path) : resolve(dirname(file), address ?? joined)
          if (![...programs, ...installer, large].includes(target)) return all
          const group = installer.includes(target) ? installer : [target]
          if (target !== large && !services.has(group[0])) services.set(group[0], service(group))
          return JSON.stringify(output(target))
        })
  const source = (transform) => ({
    name: 'source',
    setup(builder) {
      builder.onResolve({ filter: separate }, async (args) => {
        if (args.pluginData === 'inner') return undefined
        const found = await builder.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          pluginData: 'inner',
        })
        if (found.errors.length) return { path: args.path, external: true }
        return {
          path: args.kind === 'require-call' ? found.path : pathToFileURL(found.path).href,
          external: true,
        }
      })
      // Files keep their own address, so fixtures and services are found as before.
      // The build replaces import.meta.* with these names, but never inside a string.
      builder.onLoad({ filter: /\.(ts|tsx|mts|mjs|js)$/ }, (args) => {
        // For thousands of small files this takes a third of the time of asynchronous reads.
        const original = readFileSync(args.path, 'utf8')
        const text = transform?.(args.path, original) ?? original
        const source = startedBy(args.path, text) + forgets(args.path, text)
        if (source === original && !text.includes('import.meta.')) return undefined
        const address =
          `const __sourceUrl = ${JSON.stringify(pathToFileURL(itself.test(text) ? output(args.path) : args.path).href)}, ` +
          `__sourceDirectory = ${JSON.stringify(dirname(args.path))}, ` +
          `__sourceFile = ${JSON.stringify(args.path)}, ` +
          `__sourceMain = globalThis.process?.argv[1] === ${JSON.stringify(output(args.path))}; `
        const contents = source.replace(worker, (_, path) => {
          const target = resolve(dirname(args.path), path + '.ts')
          return `fork(new URL(${JSON.stringify(pathToFileURL(output(target)).href)})`
        })
        const loader = { '.ts': 'ts', '.mts': 'ts', '.tsx': 'tsx' }[extname(args.path)] ?? 'js'
        return { contents: address + contents, loader }
      })
    },
  })
  const common = {
    absWorkingDir: root,
    outbase: root,
    outdir,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'esnext',
    logLevel: 'error',
  }
  // No keepNames: its helper does not exist in the pages that receive functions of a test.
  const addressed = {
    ...common,
    define: {
      'import.meta.url': '__sourceUrl',
      'import.meta.dirname': '__sourceDirectory',
      'import.meta.filename': '__sourceFile',
      // An imported tool must not start its own command.
      'import.meta.main': '__sourceMain',
    },
    banner: {
      js: "import { createRequire as __cfRequire } from 'node:module'; const require = __cfRequire(import.meta.url);",
    },
  }
  // One small file for each program, because it is loaded again for every start.
  async function service(entryPoints) {
    const { lean, leanSource } = await import('./lean-build.mjs')
    await build(
      entryPoints === installer
        ? { ...common, entryPoints, splitting: true, plugins: [lean] }
        : { ...addressed, entryPoints, plugins: [source(leanSource)] },
    )
  }
  await build({
    ...addressed,
    entryPoints: [...files.map((file) => resolve(root, file)), ...workers],
    splitting: true,
    plugins: [source()],
  })
  await Promise.all(services.values())
  // The bundler would keep more than half a gigabyte until the run ends.
  await stop()
  return output
}
