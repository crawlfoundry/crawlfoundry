import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Checks all projects of tsconfig.json in one run. `tsc-rs --fast` is a young
// port of the native compiler and can be wrong in rare cases. CI therefore
// repeats the check with the original (`--reference`). That run always starts
// afresh, because both write the same output. Lint and the source inspections
// use the `typescript` package, whose API the native compilers lack.
const compiler = (path) => fileURLToPath(import.meta.resolve(path))
const fast = () => [join(compiler('tsc-rs/package.json'), '../bin/tsc-rs.js'), '-b', '--fast']
const reference = () => [join(compiler('typescript-native/package.json'), '../bin/tsc'), '-b', '--force']

export function projects(cwd) {
  return JSON.parse(readFileSync(join(cwd, 'tsconfig.json'), 'utf8')).references.map((ref) => ref.path)
}

export function typeCheck(cwd, args = [], command = fast()) {
  const run = spawnSync(process.execPath, [...command, ...args], { cwd, stdio: 'inherit' })
  if (run.error) throw run.error
  return run.status ?? 1
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const args = process.argv.slice(2)
  const original = args.includes('--reference')
  process.exitCode = typeCheck(
    resolve(import.meta.dirname, '..'),
    args.filter((arg) => arg !== '--reference'),
    original ? reference() : fast(),
  )
}
