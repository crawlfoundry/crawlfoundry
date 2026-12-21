import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

// Checks the projects of tsconfig.json one after another, each in its own
// process. A single `tsc -b` keeps every program of the build in one heap, which
// approaches the default limit of 4 GB with all projects. One project at a time
// stays far below it, because later projects read the declarations of earlier
// ones. The reference order of tsconfig.json is the build order.
export function projects(cwd) {
  return JSON.parse(readFileSync(join(cwd, 'tsconfig.json'), 'utf8')).references.map((ref) => ref.path)
}

export function typeCheck(
  cwd,
  args = [],
  tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc'),
) {
  let status = 0
  for (const project of projects(cwd)) {
    const run = spawnSync(process.execPath, [tsc, '-b', project, ...args], {
      cwd,
      stdio: 'inherit',
    })
    if (run.error) throw run.error
    if (run.status !== 0) status = run.status ?? 1
  }
  return status
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  process.exitCode = typeCheck(resolve(import.meta.dirname, '..'), process.argv.slice(2))
}
