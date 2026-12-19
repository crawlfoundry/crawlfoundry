import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { z } from 'zod'
import { openDatabase } from '@crawlfoundry/database'
import { configuration, secretFile } from '@crawlfoundry/database/runtime'
import { policy, connectionKey } from '@crawlfoundry/core'
import { sessions } from './auth.ts'
import { createApp } from './app.ts'
import { productionProviders } from './production-providers.ts'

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
  const providers = await productionProviders(origin, credentials.epoch)
  const db = await openDatabase({ ...credentials, role: 'app', policy })
  const signing = await secretFile('signing')
  const auth = await sessions((await configuration('auth')).url, origin, signing, credentials.epoch)
  const service = await createApp({
    origin,
    db,
    auth,
    providers,
    connectionKey: connectionKey(signing, credentials.epoch),
    ...(process.env.CF_SUPPORT_ADDRESS ? { supportAddress: process.env.CF_SUPPORT_ADDRESS } : {}),
    webRoot: resolve('web'),
    assetRoot: resolve('published'),
  })
  const server = serve({ fetch: service.app.fetch, port: 3000, hostname: '0.0.0.0' })
  await once(server, 'listening')
  async function stop() {
    const closing = once(server, 'close')
    server.close()
    if ('closeAllConnections' in server) server.closeAllConnections()
    await closing
    await service.close()
    await Promise.all([db.close(), auth.close()])
  }
  let closing = false
  const handle = () => {
    if (closing) return
    closing = true
    stop().catch(() => {
      console.error('Application shutdown failed')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', handle)
  process.once('SIGTERM', handle)
}
start().catch(() => {
  console.error(
    'Application startup failed. Check the origin, role, epoch, schema and provider configuration.',
  )
  process.exit(1)
})
