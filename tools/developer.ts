import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { needsSetup } from '@crawlfoundry/core'
import { issueCode } from '@crawlfoundry/database/operator'
import { labBrowser } from '../apps/lab/src/measure.ts'
import { upgradeDeveloper } from './developer-update.ts'
import { developer } from './local.ts'
import { freePort } from './postgres.ts'

function probeLab(port: number) {
  return new Promise<boolean>((resolve) => {
    const req = request(
      { hostname: '127.0.0.1', port, path: '/health', method: 'GET', signal: AbortSignal.timeout(1000) },
      (res) => {
        res.resume()
        resolve(res.statusCode === 204)
      },
    )
    req.once('error', () => resolve(false))
    req.end()
  })
}

async function startLocalLab(): Promise<() => Promise<void>> {
  if (process.env.CF_LAB_URLS || !process.env.CF_LAB_BROWSER || process.env.CF_LAB_BROWSER === '0')
    return () => Promise.resolve()
  const executable = labBrowser(process.env.CF_LAB_BROWSER)
  if (!executable) {
    console.warn('CF_LAB_BROWSER is set, but no Chromium executable was found; lab stays disabled.')
    return () => Promise.resolve()
  }
  const port = await freePort()
  const secret = randomBytes(32).toString('base64url')
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../apps/lab/src/main.ts', import.meta.url))],
    {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: {
        ...process.env,
        CF_LAB_HOST: '127.0.0.1',
        CF_LAB_PORT: String(port),
        CF_LAB_SECRET: secret,
        CF_LAB_BROWSER: executable,
      },
      windowsHide: true,
    },
  )
  const exited = once(child, 'exit').catch(() => undefined)
  // Closing the IPC channel lets the lab close Chromium and remove its profile.
  // kill() remains the fallback, on Windows it ends only the Node process.
  const stop = async () => {
    if (child.exitCode !== null) return
    if (child.connected) child.disconnect()
    if (await Promise.race([exited.then(() => true), delay(8000).then(() => false)])) return
    child.kill()
    await Promise.race([exited, delay(5000)])
  }
  let earlyExit = false
  child.once('exit', () => {
    earlyExit = true
  })
  const deadline = Date.now() + 30_000
  try {
    while (Date.now() < deadline) {
      if (earlyExit) throw new Error('Local lab service exited before becoming ready')
      if (await probeLab(port)) {
        process.env.CF_LAB_URLS = 'http://127.0.0.1:' + port
        process.env.CF_LAB_SECRET = secret
        return stop
      }
      await delay(100)
    }
    throw new Error('Local lab service timed out')
  } catch (error) {
    await stop()
    throw error
  }
}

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
  const stopLab = await startLocalLab()
  try {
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
  } finally {
    await stopLab()
  }
}
run().catch((error: unknown) => {
  console.error(
    'Local development stopped.',
    error instanceof Error ? error.name : 'Check the private data directory.',
  )
  process.exitCode = 1
})
