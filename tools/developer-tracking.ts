import { join } from 'node:path'
import { homedir } from 'node:os'
import { access, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { startTracking } from './monitoring.ts'
const base =
  process.platform === 'win32' && process.env.LOCALAPPDATA
    ? process.env.LOCALAPPDATA
    : join(homedir(), '.local', 'share')
const home = join(base, 'CrawlFoundry', 'developer', 'monitoring')
const stop = join(home, 'stop')
async function run() {
  const source = process.argv[2]
  if (!source) throw new Error('Supply the path to the standalone build')
  if (source === '--stop') {
    await writeFile(stop, 'stop', { flag: 'wx', mode: 0o600 })
    return
  }
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => controller.abort())
  await using service = await startTracking(source, home)
  console.log('Crawl Foundry · local Umami is ready. Start the website app separately.')
  while (!controller.signal.aborted && service.server.exitCode === null) {
    if (
      await access(stop)
        .then(() => true)
        .catch(() => false)
    ) {
      await unlink(stop)
      break
    }
    await delay(500)
  }
}
run().catch(() => {
  console.error(
    'Local monitoring stopped. Check the build, private data directory and running services.',
  )
  process.exitCode = 1
})
