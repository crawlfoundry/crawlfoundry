import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

for (const proxy of ['caddy', 'nginx']) {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, 'installation.ts')], {
    env: { ...process.env, CF_TEST_PROXY: proxy, CF_TEST_TABS: 'yes' },
    stdio: 'inherit',
  })
  if (run.status !== 0) throw new Error('Failed to validate the update via ' + proxy)
}
