import { mkdir, mkdtemp, cp, readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const root = resolve(import.meta.dirname, '..')
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
const staging = join(root, '.agent-work', 'staging')
await mkdir(staging, { recursive: true })
const parent = await realpath(staging)
const home = await mkdtemp(join(parent, 'types-'))
const load = async (path) => JSON.parse(await readFile(join(root, path), 'utf8'))
function measure(change) {
  const started = performance.now()
  const run = spawnSync(process.execPath, [tsc, '-b', '--pretty', 'false'], {
    cwd: home,
    stdio: 'inherit',
  })
  if (run.error) throw run.error
  if (run.status !== 0) throw new Error(change + ' type check failed')
  console.log(
    JSON.stringify({
      change,
      ms: Math.round(performance.now() - started),
      node: process.version,
      platform: process.platform,
    }),
  )
}
try {
  const { references } = await load('tsconfig.json')
  const config = await load('tsconfig.base.json')
  const paths = {}
  for (const path of [
    'package.json',
    'tsconfig.json',
    'tools',
    'deploy',
    ...references.map((ref) => ref.path),
  ]) {
    if (path.includes('..') || relative(root, resolve(root, path)).startsWith('..'))
      throw new Error('Invalid project path')
    await cp(join(root, path), join(home, path), {
      recursive: true,
      filter: (file) => !['node_modules', '.build', 'dist'].includes(basename(file)),
    })
    if (!path.includes('/')) continue
    const info = await load(path + '/package.json')
    for (const [suffix, source] of Object.entries(info.exports)) {
      paths[info.name + (suffix === '.' ? '' : suffix.substring(1))] = [
        './' + path + '/' + source.substring(2),
      ]
    }
    await symlink(join(root, path, 'node_modules'), join(home, path, 'node_modules'), 'junction')
  }
  config.compilerOptions.paths = paths
  await writeFile(join(home, 'tsconfig.base.json'), JSON.stringify(config))
  measure('cold')
  const catalog = join(home, 'apps/web/src/messages.ts')
  const original = await readFile(catalog, 'utf8')
  const changed = original.replace("'Dashboard'", "'Overview'")
  if (changed === original) throw new Error('Missing UI label')
  await writeFile(catalog, changed)
  measure('label')
  const contract = join(home, 'packages/contracts/src/session.ts')
  const before = await readFile(contract, 'utf8')
  const after = before.replace(
    'authenticated: z.boolean()',
    'authenticated: z.boolean(), lastSeen: z.number().optional()',
  )
  if (before === after) throw new Error('Missing contract')
  await writeFile(contract, after)
  measure('contract')
} finally {
  if (dirname(home) !== parent || (await realpath(home)) !== home)
    throw new Error('Unexpected temporary directory')
  await rm(home, { recursive: true, maxRetries: 5 })
}
