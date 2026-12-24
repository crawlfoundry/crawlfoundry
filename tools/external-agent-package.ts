import { buildSync } from 'esbuild'
import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { atomicFile } from '../deploy/files.ts'
import { Upstream } from '../deploy/manifest.ts'

const root = resolve(import.meta.dirname, '..')
let client: string | undefined

// The sources do not change while one program runs, so one build serves every check.
function agentClient() {
  if (client !== undefined) return client
  const result = buildSync({
    absWorkingDir: root,
    entryPoints: [join(root, 'apps/external-agent/src/main.ts')],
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
  client = result.outputFiles[0]!.text
  return client
}

function agentFiles() {
  const read = (file: string) => readFileSync(join(root, file), 'utf8')
  const { node } = Upstream.parse(JSON.parse(read('deploy/templates/images.json')))
  const dockerfile = read('apps/external-agent/Dockerfile')
  if (!node || !dockerfile.startsWith('FROM __NODE_IMAGE__\n'))
    throw new Error('Missing external agent base image')
  return new Map([
    ['main.mjs', agentClient()],
    ['LICENSE', read('LICENSE') + '\nZod\n' + read('node_modules/zod/LICENSE')],
    ['Dockerfile', dockerfile.replace('__NODE_IMAGE__', node.image + '@' + node.manifest)],
  ])
}

export function externalAgentPackage(directory: string, mode: 'write' | 'verify') {
  if (mode === 'write') mkdirSync(directory, { recursive: true })
  if (!lstatSync(directory).isDirectory()) throw new Error('Expected external agent directory')
  const files = agentFiles()
  const names = readdirSync(directory)
  for (const name of names) {
    const stat = lstatSync(join(directory, name))
    if (!files.has(name) || !stat.isFile() || stat.nlink !== 1)
      throw new Error('Unexpected external agent entry')
  }
  if (mode === 'verify' && files.size !== names.length)
    throw new Error('Incomplete external agent package')
  for (const [name, content] of files) {
    const file = join(directory, name)
    if (mode === 'write') atomicFile(file, content)
    else if (!readFileSync(file).equals(Buffer.from(content)))
      throw new Error('Unexpected external agent content')
  }
}
