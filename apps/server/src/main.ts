import { mountedCard } from '@crawlfoundry/core/cloud-metrics'
import { serve } from '@hono/node-server'
import { hkdfSync } from 'node:crypto'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { z } from 'zod'
import { mail, openDatabase, setDatabaseLog } from '@crawlfoundry/database'
import { assertMarketMode, configuration, secretFile } from '@crawlfoundry/database/runtime'
import { policy, connectionKey, finishPurchases, mountedConnect } from '@crawlfoundry/core'
import { waitForCleanup } from '@crawlfoundry/core/purchase-stop'
import { logError } from '@crawlfoundry/core/log'
import { providerHttp } from '@crawlfoundry/core/providers'
import { serveCatalog } from './agent-catalog.ts'
import { sessions } from './auth.ts'
import { createApp } from './app.ts'
import { githubRuntime } from './github-runtime.ts'
import { readRepositoryFiles } from '@crawlfoundry/core/repository-read'
import { listenRepository, repositoryEndpoint } from '@crawlfoundry/core/repository-socket'
import { productionProviders } from './production-providers.ts'
import { MapProfile } from '@crawlfoundry/contracts/documents'
// Pool and queue failures of the database package reach the same log.
setDatabaseLog((event, error) => logError(event, error))

async function start() {
  const origin = z.url().parse(process.env.CF_ORIGIN)
  const publicUrl = new URL(origin)
  if (
    publicUrl.origin !== origin ||
    (publicUrl.protocol !== 'https:' &&
      !['http://127.0.0.1', 'http://localhost'].includes(publicUrl.protocol + '//' + publicUrl.hostname))
  )
    throw new Error('Unsupported address')
  const credentials = await configuration('app')
  assertMarketMode(credentials.serviceMode, process.env, 'app')
  // Purchases of this installation run in the market container. The relay side has none.
  const { CF_PROVIDER_SET, CF_CONNECT_PROFILE, CF_MARKET_MODE } = process.env
  const configured = CF_PROVIDER_SET ?? CF_CONNECT_PROFILE ?? CF_MARKET_MODE
  const db = await openDatabase({
    ...credentials,
    role: 'app',
    policy,
    ...(credentials.serviceMode !== 'connect-cloud' && {
      marketService: configured === undefined ? 'missing' : 'configured',
    }),
  })
  await mail.setOrigin(db, origin)
  const provider = process.env.CF_MAP_PROVIDER || 'openfreemap'
  const profile = MapProfile.safeParse(
    provider === 'google'
      ? {
          provider,
          browserKey: process.env.CF_MAP_BROWSER_KEY,
          maximumUsd: process.env.CF_MAP_MAX_USD,
        }
      : { provider },
  )
  if (!profile.success) throw new Error('Invalid map configuration')
  const cloudCard =
    process.env.CF_MARKET_MODE === 'cloud' ? await mountedCard(origin, credentials.epoch) : undefined
  const providers = await productionProviders(origin, credentials.epoch)
  const connect = await mountedConnect(process.env, origin, credentials.epoch)
  const signing = await secretFile('signing')
  const auth = await sessions((await configuration('auth')).url, origin, signing, credentials.epoch)
  const rootKey = connectionKey(signing, credentials.epoch)
  const github = await githubRuntime({ origin, epoch: credentials.epoch, connectionKey: rootKey })
  const mount = z.enum(['1']).optional().parse(process.env.CF_REPOSITORY_SOCKET)
  if (mount && !github) throw new Error('Missing repository configuration')
  const service = await createApp({
    origin,
    mapProfile: profile.data,
    db,
    auth,
    providers,
    ...(connect && { connect }),
    ...(cloudCard && { cloudCard }),
    ...(process.env.CF_CONNECT_DISABLED === '1' && { connectDisabled: true }),
    ...(process.env.CF_CONNECT_TICKET && { connectLink: { ticket: process.env.CF_CONNECT_TICKET } }),
    connectionKey: rootKey,
    models: { send: providerHttp(undefined, 30_000) },
    // Without the epoch, so a restore keeps recognizing an address that had its gift.
    welcomeKey: Buffer.from(hkdfSync('sha256', signing, '', 'crawl-foundry/welcome-address/v1', 32)),
    // Our own proxy sets the header itself. Behind any other proxy it stays unset.
    proxyAddress: process.env.CF_PROXY_ADDRESS === '1',
    ...(github && {
      github: { ...github, checks: !!mount, drive: true },
    }),
    ...(process.env.CF_SUPPORT_ADDRESS ? { supportAddress: process.env.CF_SUPPORT_ADDRESS } : {}),
    webRoot: resolve('web'),
    assetRoot: resolve('published'),
  })
  const stopCatalog =
    process.env.CF_AGENT_KEY_MODE === 'isolated' ? await serveCatalog(db, origin) : undefined
  const stopProxy =
    mount && github
      ? await listenRepository(await repositoryEndpoint(false), (permit, signal) =>
          readRepositoryFiles(db, github.reader, permit, signal),
        )
      : undefined
  const server = serve({ fetch: service.app.fetch, port: 3000, hostname: '0.0.0.0' })
  await once(server, 'listening')
  async function stop() {
    const closing = once(server, 'close')
    server.close()
    if ('closeAllConnections' in server) server.closeAllConnections()
    // A Connect hub sells from here. Its customers read the stored answer later.
    await Promise.all([closing, stopCatalog?.(), stopProxy?.(), finishPurchases(db)])
    await service.close()
    await waitForCleanup(Promise.all([db.close(), auth.close()]))
  }
  let closing = false
  const handle = () => {
    if (closing) return
    closing = true
    // An abandoned account check may still hold a timer.
    stop().then(
      () => process.exit(),
      (error: unknown) => {
        logError('server.shutdown_failed', error)
        process.exitCode = 1
      },
    )
  }
  process.once('SIGINT', handle)
  process.once('SIGTERM', handle)
}
// Check the origin, role, epoch, schema and provider configuration.
start().catch((error: unknown) => {
  logError('server.start_failed', error)
  process.exit(1)
})
