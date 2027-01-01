// node apps/external-agent/computer/build.mjs
// Bundles our own code and collects the Docker context in computer/dist.
import { build } from 'esbuild'
import { copyFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

const here = import.meta.dirname
const root = resolve(here, '../../..')
const output = resolve(here, 'dist')
const { node } = JSON.parse(await readFile(join(root, 'deploy/templates/images.json'), 'utf8'))
const result = await build({
  absWorkingDir: root,
  entryPoints: [resolve(here, '../src/computer/main.ts')],
  outdir: output,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  bundle: true,
  write: false,
  metafile: true,
  legalComments: 'eof',
})
// Nothing but our own source and zod may end up next to a provider sign-in.
const allowed = [resolve(here, '../src/computer'), await realpath(join(root, 'node_modules/zod'))]
if (
  Object.keys(result.metafile.inputs).some(
    (path) => !allowed.some((dir) => resolve(root, path).startsWith(dir + sep)),
  ) ||
  Object.values(result.metafile.outputs).some((file) =>
    file.imports.some((entry) => !entry.path.startsWith('node:')),
  )
)
  throw new Error('The computer package has an unexpected dependency')
await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
await writeFile(join(output, 'computer.mjs'), result.outputFiles[0].contents)
for (const name of [
  'catalog.json',
  'claude-managed-settings.json',
  'codex-requirements.toml',
  'gemini-settings.json',
  'compose.yaml',
])
  await copyFile(join(here, name), join(output, name))
await copyFile(join(root, 'LICENSE'), join(output, 'LICENSE'))
const dockerfile = await readFile(join(here, 'Dockerfile'), 'utf8')
await writeFile(
  join(output, 'Dockerfile'),
  dockerfile.replace('__NODE_IMAGE__', node.image + '@' + node.manifest),
)
