import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Checks all projects of tsconfig.json in one run of the native compiler, which
// builds independent projects side by side. The number of checkers stays fixed,
// because it can change the order of types and so the result. Lint and the source
// inspections still use the `typescript` package, whose API the native one lacks.
const compiler = fileURLToPath(new URL('bin/tsc', import.meta.resolve('typescript-native/package.json')))

export function projects(cwd) {
  return JSON.parse(readFileSync(join(cwd, 'tsconfig.json'), 'utf8')).references.map((ref) => ref.path)
}

export function typeCheck(cwd, args = []) {
  const run = spawnSync(
    process.execPath,
    [compiler, '-b', '--checkers', '4', '--builders', '2', ...args],
    { cwd, stdio: 'inherit' },
  )
  if (run.error) throw run.error
  return run.status ?? 1
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  process.exitCode = typeCheck(resolve(import.meta.dirname, '..'), process.argv.slice(2))
}
