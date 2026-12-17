import { build } from 'esbuild'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const app = resolve(import.meta.dirname)
const root = resolve(app, '../..')
const output = join(app, 'dist')
const { node } = JSON.parse(await readFile(join(root, 'deploy/templates/images.json'), 'utf8'))

await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
await build({
  entryPoints: [join(app, 'src/main.ts')],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: join(output, 'main.mjs'),
  legalComments: 'eof',
})
await copyFile(join(root, 'LICENSE'), join(output, 'LICENSE'))
const dockerfile = await readFile(join(app, 'Dockerfile'), 'utf8')
const pinned = `${node.image}@${node.manifest}`
await writeFile(join(output, 'Dockerfile'), dockerfile.replace(/^FROM .*$/m, `FROM ${pinned}`))
if (dirname(output) !== app) throw new Error('Unexpected build directory')
console.log('Lab context ready in apps/lab/dist')
