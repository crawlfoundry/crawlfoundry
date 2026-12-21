import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { projects } from './types.mjs'

// Lints each project of tsconfig.json in its own process, then everything else.
// Typed linting keeps one full program per project in memory, with the sources
// of its references. All projects in one process need about 8 GB, the largest
// single project about 3 GB.
const root = resolve(import.meta.dirname, '..')
const eslint = join(
  dirname(createRequire(import.meta.url).resolve('eslint/package.json')),
  'bin/eslint.js',
)
const args = ['--max-warnings', '0', '--no-error-on-unmatched-pattern', ...process.argv.slice(2)]
const list = projects(root)
const runs = [
  ...list.map((project) => [project]),
  ['.', ...list.flatMap((project) => ['--ignore-pattern', project + '/**'])],
]
let failed = 0
for (const paths of runs) {
  const run = spawnSync(process.execPath, [eslint, ...paths, ...args], { cwd: root, stdio: 'inherit' })
  if (run.error) throw run.error
  if (run.status !== 0) failed = run.status ?? 1
}
process.exitCode = failed
