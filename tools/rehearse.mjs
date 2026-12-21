import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'

const [suite = 'restore', ...flags] = process.argv.slice(2)
const groups = {
  db: ['db', 'release'],
  browser: ['browser'],
  restore: ['db', 'contracts', 'browser'],
}
// CI can split the slow restore pass without changing the local full run.
const group = suite === 'restore' && groups.restore.includes(flags[0]) ? flags.shift() : undefined
if (!Object.hasOwn(groups, suite) || flags.length > 1 || flags.some((flag) => flag !== '--parallel'))
  throw new Error(
    'Usage: node tools/rehearse.mjs (db|browser|restore [db|contracts|browser]) [--parallel]',
  )
// Each file owns its own database and HTTP ports. Keep the low-memory path
// by default and cap parallel runs to avoid launching too many browsers.
const concurrency = flags.includes('--parallel') || process.env.CF_TEST_PARALLEL === '1' ? 2 : 1
const restore = suite === 'restore'
const files = (kind) => {
  const tests = globSync(`tests/${kind}/*.test.ts`)
  if (!tests.length) throw new Error(`No ${kind} integration tests found`)
  return tests
}
const tests = group ? files(group) : groups[suite].flatMap(files)
const result = spawnSync(
  process.execPath,
  ['--test', `--test-concurrency=${concurrency}`, ...tests.sort()],
  {
    env: restore ? { ...process.env, CF_TEST_UPGRADE: '1' } : process.env,
    stdio: 'inherit',
  },
)
if (result.error) throw result.error
process.exitCode = result.status ?? 1
