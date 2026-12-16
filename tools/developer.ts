import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { needsSetup } from '@crawlfoundry/core'
import { issueCode } from '@crawlfoundry/database/operator'
import { upgradeDeveloper } from './developer-update.ts'
import { developer } from './local.ts'

const base =
  process.platform === 'win32' && process.env.LOCALAPPDATA
    ? process.env.LOCALAPPDATA
    : join(homedir(), '.local', 'share')
const home = join(base, 'CrawlFoundry', 'developer')
const ticket = join(home, 'setup.txt')
const command = join(home, 'stop')

async function run() {
  if (process.argv[2] === '--stop') {
    await writeFile(command, 'stop', { mode: 0o600, flag: 'wx' })
    return
  }
  if (process.argv[2] === '--update') {
    const backup = await upgradeDeveloper(join(home, 'postgres'), (name) =>
      console.log('Private local database checkpoint ' + name),
    )
    console.log(backup ? 'Local schema updated.' : 'No migrations pending.')
    return
  }
  await access(new URL('../apps/web/dist/index.html', import.meta.url))
  await using app = await developer(join(home, 'postgres'), 3101)
  await rm(command, { force: true })
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => controller.abort())
  let renew = 0
  try {
    console.log('Crawl Foundry · ' + app.origin + ' · Ctrl+C to stop')
    while (!controller.signal.aborted) {
      if ((await readFile(command, 'utf8').catch(() => '')) === 'stop') break
      if (renew !== -1) {
        if (!(await needsSetup(app.db))) {
          await rm(ticket, { force: true })
          renew = -1
        } else if (Date.now() >= renew) {
          const code = await issueCode(app.urls.migrate, app.epoch)
          await rm(ticket, { force: true })
          await writeFile(ticket, code + '\n', { mode: 0o600, flag: 'wx' })
          renew = Date.now() + 900000
          console.log('Open the one-time setup code locally in ' + ticket)
        }
      }
      await delay(2000, undefined, { signal: controller.signal }).catch(() => undefined)
    }
  } finally {
    await rm(ticket, { force: true })
    await rm(command, { force: true })
  }
}
run().catch((error: unknown) => {
  console.error(
    'Local development stopped.',
    error instanceof Error ? error.name : 'Check the private data directory.',
  )
  process.exitCode = 1
})
