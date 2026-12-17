import { queueSchema } from './history.ts'
import { PgBoss, fromDrizzle } from 'pg-boss'
import { sql } from 'drizzle-orm'
import { JobMessage, type Accepted } from '@crawlfoundry/contracts/audit'
import type { Tx } from './connection.ts'

export const queueName = 'audit-v1'
export const suggestionsQueue = 'suggestions-v1'
export const keywordQueue = 'keyword-data-v1'
export const marketQueue = 'market-data-v1'
export const dailyQueue = 'daily-report-v1'
export const editionQueue = 'report-edition-v1'
export const mailQueue = 'mail-v1'
export const automationQueue = 'automation-v1'
// Wake-up of one keyword discovery task. The task row is the durable state.
export const discoveryQueue = 'keyword-discovery-v1'
const orderQueues = [keywordQueue, marketQueue, discoveryQueue]
export const deliveryQueues = [
  queueName,
  suggestionsQueue,
  ...orderQueues,
  dailyQueue,
  editionQueue,
  mailQueue,
  automationQueue,
]
export async function connectQueue(
  connectionString: string,
  role: 'app' | 'worker' | 'migrate',
  onError: (error: Error) => void,
) {
  const worker = role === 'worker'
  const migrate = role === 'migrate'
  const boss = new PgBoss({
    connectionString,
    max: worker ? 5 : 2,
    application_name: 'audit-' + role,
    migrate,
    createSchema: migrate,
    schedule: false,
    supervise: worker,
    monitorVacuum: false,
    superviseIntervalSeconds: 1,
    monitorIntervalSeconds: 1,
    reindex: false,
    persistQueueStats: false,
    persistWarnings: false,
    registerInstance: false,
  })
  boss.on('error', onError)
  try {
    await boss.start()
    if ((await boss.schemaVersion()) !== queueSchema) throw new Error('Unsupported delivery schema')
    if (migrate)
      await boss.createQueue(queueName, {
        retryLimit: 5,
        retryBackoff: true,
        retryDelay: 1,
        expireInSeconds: 10,
        deleteAfterSeconds: 3600,
        retentionSeconds: 86400,
      })
    if (migrate)
      await boss.createQueue(suggestionsQueue, {
        retryLimit: 0,
        expireInSeconds: 20,
        deleteAfterSeconds: 60,
        retentionSeconds: 120,
      })
    if (migrate)
      for (const name of orderQueues) {
        await boss.createQueue(name, {
          // A retry only resumes the durable state machine. It cannot POST again.
          retryLimit: 2,
          retryBackoff: true,
          retryDelay: 5,
          expireInSeconds: 120,
          deleteAfterSeconds: 3600,
          retentionSeconds: 86400,
        })
      }
    if (migrate)
      // A retry composes the same slot again. The delivery is the document identity.
      await boss.createQueue(editionQueue, {
        retryLimit: 3,
        retryBackoff: true,
        retryDelay: 10,
        expireInSeconds: 60,
        deleteAfterSeconds: 3600,
        retentionSeconds: 86400,
      })
    if (migrate)
      // A retry sees the existing (schedule_id, slot_at) claim row and becomes a no-op.
      await boss.createQueue(automationQueue, {
        retryLimit: 2,
        retryBackoff: true,
        retryDelay: 30,
        expireInSeconds: 600,
        deleteAfterSeconds: 604800,
        retentionSeconds: 604800,
      })
    if (migrate)
      // A retry claims the next attempt. The outbox row caps attempts and records the outcome.
      await boss.createQueue(mailQueue, {
        retryLimit: 4,
        retryBackoff: true,
        retryDelay: 30,
        expireInSeconds: 90,
        deleteAfterSeconds: 3600,
        retentionSeconds: 172800,
      })
    if (migrate)
      await boss.createQueue(dailyQueue, {
        retryLimit: 2,
        retryBackoff: true,
        retryDelay: 5,
        expireInSeconds: 30,
        deleteAfterSeconds: 300,
        retentionSeconds: 600,
      })
    for (const name of deliveryQueues) {
      const queue = await boss.getQueue(name)
      if (!queue || queue.partition) throw new Error('Unexpected delivery queue')
    }
    return boss
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => undefined)
    throw error
  }
}
export async function enqueue(tx: Tx, boss: PgBoss, operationId: Accepted['operationId'], http = false) {
  const message = JobMessage.parse({ v: 1, operationId })
  const delivery = await boss.send(queueName, message, {
    id: operationId,
    db: fromDrizzle(tx, sql),
    ...(http ? { expireInSeconds: 120 } : {}),
  })
  if (!delivery) throw new Error('Delivery was not recorded')
  return delivery
}
