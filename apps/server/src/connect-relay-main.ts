import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { policy } from '@crawlfoundry/core/policy'
import { finishPurchases } from '@crawlfoundry/core/purchase-stop'
import { connectLinks, openDatabase, setDatabaseLog, type Database } from '@crawlfoundry/database'
import { configuration } from '@crawlfoundry/database/runtime'
import { logError, logEvent } from '@crawlfoundry/core/log'
import {
  exportKey,
  identity,
  mountedConfig,
  RelaySettingsError,
  supplierAccount,
} from '@crawlfoundry/core/connect-relay'
import { createRelay } from './connect-relay.ts'

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

async function start() {
  setDatabaseLog((event, error) => logError(event, error))
  const config = await mountedConfig()
  const credentials = await configuration('app')
  // The relay spends the balance of the Cloud. It has no place anywhere else.
  if (credentials.serviceMode !== 'cloud') throw new Error('The relay belongs to a Cloud installation')
  let stopping = false
  let stop = () => {
    stopping = true
  }
  process.once('SIGINT', () => stop())
  process.once('SIGTERM', () => stop())

  // After a restart of the server the database may need longer than we do.
  let db: Database | undefined
  for (let wait = 1000; !db; wait = Math.min(wait * 2, 30_000))
    try {
      db = await openDatabase({ ...credentials, role: 'app', policy, size: 12 })
    } catch (error) {
      logError('connect.database_waiting', error)
      if (stopping) return
      await pause(wait)
    }
  const relay = createRelay({
    config,
    db,
    store: connectLinks.relayStore(db),
    supplier: supplierAccount(config),
  })
  const server = serve({ fetch: relay.app.fetch, port: 8360, hostname: '0.0.0.0' })
  await once(server, 'listening')
  logEvent('info', 'connect.relay_ready')

  const ended = new Promise<void>((done) => {
    stop = () => {
      stopping = true
      done()
    }
  })
  // The first round picks up what the last process left behind.
  const rounds = (async () => {
    while (!stopping) {
      await relay.sweep().catch((error: unknown) => logError('connect.sweep_failed', error))
      await Promise.race([pause(60_000), ended])
    }
  })()
  await ended
  const closed = once(server, 'close')
  server.close()
  if ('closeIdleConnections' in server) server.closeIdleConnections()
  // Paid requests get their answer stored. The container grants 150 seconds.
  await Promise.race([Promise.all([finishPurchases(db), rounds]), pause(130_000)])
  if ('closeAllConnections' in server) server.closeAllConnections()
  await closed
  await db.close()
  process.exit(0)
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
        JSON.stringify({ publicKey: config.identity.publicKey, accounts: config.accounts }) + '\n',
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
  start().catch((error: unknown) => {
    logError('connect.start_failed', error)
    process.exit(1)
  })
