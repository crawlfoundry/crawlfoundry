import { createClient } from '@redis/client'
import { logEvent } from '@crawlfoundry/core/log'
import { secretFile } from '@crawlfoundry/database/runtime'
import { z } from 'zod'
import type { Cache } from './sample.ts'

export async function connectCache(): Promise<Cache & { close: () => void }> {
  const host = z
    .string()
    .regex(/^[a-z0-9.-]{1,253}$/)
    .parse(process.env.CF_CACHE_HOST)
  const client = createClient({
    socket: {
      host,
      port: 6379,
      connectTimeout: 1000,
      reconnectStrategy: (n) => Math.min(30000, 1000 * (n + 1)),
    },
    password: await secretFile('valkey'),
    disableOfflineQueue: true,
    commandsQueueMaxLength: 50,
    commandOptions: { timeout: 200, rejectInFlight: true },
  })
  let warned = false
  const report = () => {
    // Without the cache each sample is computed locally.
    if (!warned) logEvent('warn', 'cache.unavailable')
    warned = true
  }
  client.on('error', report)
  client.on('ready', () => {
    warned = false
  })
  client.connect().catch(report)
  return {
    get: (key) => (client.isReady ? client.get(key) : Promise.resolve(null)),
    put: async (key, value) => {
      if (client.isReady) await client.set(key, value, { expiration: { type: 'EX', value: 60 } })
    },
    close: () => {
      if (client.isOpen) client.destroy()
    },
  }
}
