import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { releaseChannel } from '../../tools/release-update.ts'

const args = process.argv.slice(2)
const lab = releaseChannel(args)

// Rollback consumes its source. Use another clean pair for each successful
// upgrade, including the two browser contexts and their original service.
for (const test of ['rollback', 'caddy', 'nginx']) {
  const rollback = test === 'rollback'
  const argv = [
    join(import.meta.dirname, 'installation.ts'),
    ...(rollback ? ['--rollback'] : []),
    ...args,
  ]
  const run = spawnSync(process.execPath, argv, {
    env: {
      ...process.env,
      CF_TEST_PROXY: rollback ? 'caddy' : test,
      CF_TEST_TABS: rollback ? 'no' : 'yes',
    },
    stdio: 'inherit',
  })
  if (run.status !== 0) throw new Error('Failed to validate the update case ' + test)
}
// Recheck signed bytes and expiry immediately before artifact collection.
if (lab) {
  const after = releaseChannel(args)
  if (!isDeepStrictEqual(after, lab)) throw new Error('Release channel changed during acceptance')
  console.log(
    'Rollback and both proxy upgrades passed for the signed channel',
    lab.previous,
    lab.index.version,
    lab.index.sequence,
    lab.index.automation,
    lab.index.archive.sha256,
  )
}
