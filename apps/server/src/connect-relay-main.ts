import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { policy } from '@crawlfoundry/core/policy'
import { finishPurchases, untilStop, waitForCleanup } from '@crawlfoundry/core/purchase-stop'
import { connectLinks, openDatabase, setDatabaseLog, type Database } from '@crawlfoundry/database'
import { configuration } from '@crawlfoundry/database/runtime'
import { logError, logEvent } from '@crawlfoundry/core/log'
import { exportKey, identity, mountedConfig, RelaySettingsError } from '@crawlfoundry/core/connect-relay'
import { createRelay } from './connect-relay.ts'

async function start() {
  setDatabaseLog((event, error) => logError(event, error))
  const config = await mountedConfig()
  const credentials = await configuration('app')
  // The relay spends the balance of the Cloud. It has no place anywhere else.
  if (credentials.serviceMode !== 'cloud') throw new Error('The relay belongs to a Cloud installation')
  const shutdown = new AbortController()
  const { signal } = shutdown
  const ended = once(signal, 'abort')
  process.once('SIGINT', () => shutdown.abort())
  process.once('SIGTERM', () => shutdown.abort())
  const pause = (ms: number) => delay(ms, undefined, { signal }).catch(() => undefined)

  // After a restart of the server the database may need longer than we do.
  let db: Database | undefined
  for (let wait = 1000; !db; wait = Math.min(wait * 2, 30_000)) {
    if (signal.aborted) return
    try {
      const opening = openDatabase({ ...credentials, role: 'app', policy, size: 12 })
      db = await untilStop(opening, signal, undefined)
    } catch (error) {
      logError('connect.database_waiting', error)
      await pause(wait)
    }
  }
  if (signal.aborted) {
    await waitForCleanup(db.close())
    return
  }
  const relay = createRelay({
    config,
    db,
    store: connectLinks.relayStore(db),
  })
  const server = serve({ fetch: relay.app.fetch, port: 8360, hostname: '0.0.0.0' })
  await once(server, 'listening')
  logEvent('info', 'connect.relay_ready')

  // The first round picks up what the last process left behind.
  const rounds = (async () => {
    while (!signal.aborted) {
      await relay.sweep().catch((error: unknown) => logError('connect.sweep_failed', error))
      await pause(60_000)
    }
  })()
  await ended
  const closed = once(server, 'close')
  server.close()
  if ('closeIdleConnections' in server) server.closeIdleConnections()
  // Only dispatched requests and settlements need the full time to finish.
  await finishPurchases(db)
  if ('closeAllConnections' in server) server.closeAllConnections()
  await waitForCleanup(Promise.all([closed, rounds, db.close()]))
}

// `keys` prints a new pair for the settings file and the product.
if (process.argv[2] === 'keys') {
  const pair = identity()
  process.stdout.write(
    JSON.stringify({ key: exportKey(pair.privateKey), publicKey: pair.publicKey }) + '\n',
  )
} else if (process.argv[2] === 'check') {
  await mountedConfig().then(
    (config) =>
      process.stdout.write(
        JSON.stringify({
          publicKey: config.identity.publicKey,
          ...('mode' in config ? { mode: config.mode } : { accounts: config.accounts }),
        }) + '\n',
      ),
    (error: unknown) => {
      process.stderr.write(
        'Invalid relay settings' +
          (error instanceof RelaySettingsError ? ': ' + error.fields.join(', ') : '') +
          '\n',
      )
      process.exitCode = 1
    },
  )
} else
  start().then(
    () => process.exit(0),
    (error: unknown) => {
      logError('connect.start_failed', error)
      process.exit(1)
    },
  )
