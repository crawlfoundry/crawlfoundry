import { build } from 'esbuild'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const app = resolve('apps/external-agent')
const output = join(app, 'dist')
const { node } = JSON.parse(await readFile('deploy/templates/images.json', 'utf8'))
const dockerfile = await readFile(join(app, 'Dockerfile'), 'utf8')
const result = await build({
  entryPoints: [join(app, 'src/main.ts')],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  bundle: true,
  write: false,
  metafile: true,
  legalComments: 'eof',
})
if (
  Object.keys(result.metafile.inputs).some(
    (path) =>
      !/^(apps\/external-agent\/src|packages\/contracts\/src|node_modules\/(.*\/)?zod)\//.test(path),
  ) ||
  Object.values(result.metafile.outputs).some((file) =>
    file.imports.some((entry) => !entry.path.startsWith('node:')),
  )
)
  throw new Error('External client has an unexpected dependency')
await mkdir(output, { recursive: true })
await writeFile(join(output, 'main.mjs'), result.outputFiles[0].contents)
await copyFile('LICENSE', join(output, 'LICENSE'))
await writeFile(
  join(output, 'Dockerfile'),
  dockerfile.replace('__NODE_IMAGE__', node.image + '@' + node.manifest),
)
