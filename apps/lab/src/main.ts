import type { Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { labPort, labSecretPattern } from '@crawlfoundry/contracts/lab'
import {
  cleanLabProfiles,
  hasUnsafeEnvironment,
  labBrowser,
  LabBrowserRunner,
  labTimeout,
  verifyLabBrowser,
} from './measure.ts'
import { LabPool, poolOptions } from './pool.ts'
import { serve } from './service.ts'
import { checkFirewall, firewallResolver, fixedResolver, parseOwnIps } from './targets.ts'

// Docker restarts containers without waiting for Compose health checks.
async function waitForFirewall() {
  for (let attempt = 0; ; attempt++) {
    try {
      return await checkFirewall()
    } catch (error) {
      if (attempt >= 9) throw error
      await delay(1000)
    }
  }
}

async function start() {
  if (process.env.CF_LAB_ISOLATED === '1' && hasUnsafeEnvironment())
    throw new Error('Unsafe proxy or Node instrumentation environment is set')
  const secret = z.string().regex(labSecretPattern).parse(process.env.CF_LAB_SECRET)
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.CF_LAB_PORT ?? labPort)
  const host = z
    .string()
    .min(1)
    .max(253)
    .parse(process.env.CF_LAB_HOST ?? '0.0.0.0')
  const executable = labBrowser(process.env.CF_LAB_BROWSER || '1')
  if (!executable) throw new Error('No Chromium executable available for the lab service')

  const guarded = process.env.CF_LAB_FIREWALL === '1'
  if (guarded) await waitForFirewall()
  await cleanLabProfiles()
  await verifyLabBrowser(executable)

  const options = poolOptions()
  const runner = new LabBrowserRunner({
    executable,
    resolve: guarded ? firewallResolver() : fixedResolver(process.env.CF_LAB_DNS || undefined),
    own: parseOwnIps(),
    defaultTimeoutMs: labTimeout(),
    recycleAfter: options.recycleAfter,
  })
  let stopping = false
  let server: Server | undefined = undefined
  const pool = new LabPool(runner, options, () => stop(1))

  function stop(status: number) {
    if (stopping) return
    stopping = true
    process.exitCode = status
    server?.close()
    server?.closeAllConnections()
    pool
      .close()
      .then(() => {
        if (guarded) process.exit(status)
      })
      .catch(() => undefined)
    setTimeout(() => process.exit(status), 5000).unref()
  }

  server = await serve({ host, port, secret, pool }).catch(async (error: unknown) => {
    await pool.close()
    throw error
  })
  if (guarded)
    setInterval(() => {
      void checkFirewall().catch(() => stop(1))
    }, 3000).unref()
  process.once('SIGINT', () => stop(0))
  process.once('SIGTERM', () => stop(0))
  // Started by tools/developer.ts with an IPC channel: its end (stop or a crashed
  // parent) closes the browser and its profile also on Windows, where kill() cannot.
  if (process.connected) process.once('disconnect', () => stop(0))
}

// The sandboxed service answers its operator in one fixed sentence without a cause.
function fail() {
  process.stderr.write('Cannot start the lab measurement service.\n')
  process.exit(1)
}

const startup = setTimeout(fail, 90_000)
start().then(() => clearTimeout(startup), fail)
