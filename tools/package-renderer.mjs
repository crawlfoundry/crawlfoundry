import { build } from 'esbuild'
import { copyFile, cp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const app = resolve('apps/renderer')
const output = join(app, 'dist')
const require = createRequire(join(app, 'package.json'))
const pkg = require('./package.json')
const { node } = JSON.parse(await readFile('deploy/templates/images.json', 'utf8'))
const playwright = await realpath(require.resolve('playwright-core/package.json'))
if (require(playwright).version !== pkg.dependencies['playwright-core'])
  throw new Error('Install the locked renderer dependencies')
await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
await build({
  entryPoints: [join(app, 'src/main.ts')],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: join(output, 'main.mjs'),
  external: ['playwright-core'],
})
await cp(dirname(playwright), join(output, 'node_modules/playwright-core'), { recursive: true })
await copyFile('LICENSE', join(output, 'LICENSE'))
const dockerfile = await readFile(join(app, 'Dockerfile'), 'utf8')
await writeFile(
  join(output, 'Dockerfile'),
  dockerfile.replace('__NODE_IMAGE__', node.image + '@' + node.manifest),
)
console.log('Renderer context ready in apps/renderer/dist')
