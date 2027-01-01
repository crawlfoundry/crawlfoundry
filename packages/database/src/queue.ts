import { queueSchema } from './history.ts'
import { PgBoss, fromDrizzle } from 'pg-boss'
import { sql } from 'drizzle-orm'
import { JobMessage, type Accepted } from '@crawlfoundry/contracts/audit'
import type { Tx } from './connection.ts'
import { ComparisonJob } from '@crawlfoundry/contracts/content-comparison'
import { StudyJob } from '@crawlfoundry/contracts/competitor-study'
import { AgentRunMessage, type AgentRunId } from '@crawlfoundry/contracts/agents'

export const queueName = 'audit-v1'
export const suggestionsApplication = 'cf-suggestions'
export const freeResearchApplication = 'cf-free-research'
export const suggestionsQueue = 'suggestions-v1'
export const keywordQueue = 'keyword-data-v1'
export const marketQueue = 'market-data-v1'
export const dailyQueue = 'daily-report-v1'
export const editionQueue = 'report-edition-v1'
export const mailQueue = 'mail-v1'
// Prints one page as PDF. app.export_print is the durable state.
export const printQueue = 'export-print-v1'
export const automationQueue = 'automation-v1'
// Wake-up of one keyword discovery task. The task row is the durable state.
export const discoveryQueue = 'keyword-discovery-v1'
// Loads the list of towns of one country. data.market_place_load is the durable state.
export const placeQueue = 'market-places-v1'
// Search volume of one town. jobs.local_volume_order is the durable state.
export const localVolumeQueue = 'local-volume-v1'
// One admitted agent run. The run row and its generation are the durable state.
export const agentQueue = 'agent-v1'
export const answerLabQueue = 'answer-lab-v1'
export const chatQueue = 'chat-v1'
export const comparisonQueue = 'content-comparison'
export const studyQueue = 'competitor-study-v1'
// A retry only resumes the durable state machine. It cannot POST again.
const orderOptions = {
  retryLimit: 2,
  retryBackoff: true,
  retryDelay: 5,
  expireInSeconds: 120,
  deleteAfterSeconds: 3600,
  retentionSeconds: 86400,
}
export const placeAttempts = orderOptions.retryLimit + 1

export const deliveryOptions = {
  [comparisonQueue]: { ...orderOptions, expireInSeconds: 60 },
  [studyQueue]: { ...orderOptions, expireInSeconds: 240 },
  [queueName]: {
    retryLimit: 5,
    retryBackoff: true,
    retryDelay: 1,
    expireInSeconds: 10,
    deleteAfterSeconds: 3600,
    retentionSeconds: 86400,
  },
  [suggestionsQueue]: {
    retryLimit: 0,
    retryBackoff: false,
    retryDelay: 0,
    expireInSeconds: 20,
    deleteAfterSeconds: 60,
    retentionSeconds: 120,
  },
  [keywordQueue]: orderOptions,
  [marketQueue]: orderOptions,
  [discoveryQueue]: orderOptions,
  [answerLabQueue]: { ...orderOptions, expireInSeconds: 60 },
  [placeQueue]: orderOptions,
  [localVolumeQueue]: orderOptions,
  // A retry composes the same slot again. The delivery is the document identity.
  [editionQueue]: {
    retryLimit: 3,
    retryBackoff: true,
    retryDelay: 10,
    expireInSeconds: 60,
    deleteAfterSeconds: 3600,
    retentionSeconds: 86400,
  },
  // Somebody waits for the file, so a page that could not be printed is asked for again.
  [printQueue]: {
    retryLimit: 0,
    retryBackoff: false,
    retryDelay: 0,
    expireInSeconds: 60,
    deleteAfterSeconds: 60,
    retentionSeconds: 120,
  },
  // A retry sees the existing (schedule_id, slot_at) claim row and becomes a no-op.
  [automationQueue]: {
    retryLimit: 2,
    retryBackoff: true,
    retryDelay: 30,
    expireInSeconds: 600,
    deleteAfterSeconds: 604800,
    retentionSeconds: 604800,
  },
  // A retry claims the next attempt. The outbox row caps attempts and records the outcome.
  [mailQueue]: {
    retryLimit: 4,
    retryBackoff: true,
    retryDelay: 30,
    expireInSeconds: 90,
    deleteAfterSeconds: 3600,
    retentionSeconds: 172800,
  },
  // Retries can start a run only if the previous delivery never claimed it.
  [chatQueue]: {
    retryLimit: 0,
    retryBackoff: false,
    retryDelay: 0,
    expireInSeconds: 100,
    deleteAfterSeconds: 300,
    retentionSeconds: 600,
  },
  [agentQueue]: {
    retryLimit: 2,
    retryBackoff: true,
    retryDelay: 30,
    expireInSeconds: 900,
    deleteAfterSeconds: 86400,
    retentionSeconds: 604800,
  },
  [dailyQueue]: {
    retryLimit: 2,
    retryBackoff: true,
    retryDelay: 5,
    expireInSeconds: 30,
    deleteAfterSeconds: 300,
    retentionSeconds: 600,
  },
}
export const deliveryQueues = Object.keys(deliveryOptions)
export function enqueueComparison(tx: Tx, boss: PgBoss, job: ComparisonJob, wait = 0) {
  return enqueueGeneration(tx, boss, comparisonQueue, ComparisonJob.parse(job), wait)
}
export function enqueueStudy(tx: Tx, boss: PgBoss, job: StudyJob, wait = 0) {
  return enqueueGeneration(tx, boss, studyQueue, StudyJob.parse(job), wait)
}
async function enqueueGeneration(
  tx: Tx,
  boss: PgBoss,
  name: string,
  job: ComparisonJob | StudyJob,
  wait: number,
) {
  const delivery = await boss.send(name, job, {
    id: job.generation,
    ...(wait > 0 && { startAfter: wait }),
    db: fromDrizzle(tx, sql),
  })
  if (!delivery) throw new Error('Delivery was not recorded')
}
export async function connectQueue(
  connectionString: string,
  role: 'app' | 'agent' | 'worker' | 'migrate',
  onError: (error: Error) => void,
  task?: 'market' | 'suggestions',
) {
  const worker = role === 'worker'
  const migrate = role === 'migrate'
  const boss = new PgBoss({
    connectionString,
    max: worker ? 5 : 2,
    application_name: task === 'suggestions' ? suggestionsApplication : 'audit-' + role,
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
    if (migrate) {
      for (const [name, options] of Object.entries(deliveryOptions))
        await boss.createQueue(name, options)
    }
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
export async function enqueueAgentRun(tx: Tx, boss: PgBoss, runId: AgentRunId) {
  const message = AgentRunMessage.parse({ v: 1, runId })
  const delivery = await boss.send(agentQueue, message, { id: runId, db: fromDrizzle(tx, sql) })
  if (!delivery) throw new Error('Delivery was not recorded')
  return delivery
}

// pg-boss fetches by priority, not by ID. Only this transaction sees the
// temporary priority. A rollback undoes both the selection and the fetch.
export async function fetchAgentRun(tx: Tx, boss: PgBoss, slots: number) {
  const result = await tx.execute<{ id: string | null }>(
    sql`SELECT jobs.next_agent_job(${slots}::integer) AS id`,
  )
  const id = result.rows[0]?.id
  if (!id) return
  const marked = await tx.execute(sql`
    UPDATE pgboss.job_common SET priority=1
    WHERE name=${agentQueue} AND id=${id} AND state IN ('created','retry') AND priority=0`)
  if (!marked.rowCount) return
  const [job] = await boss.fetch(agentQueue, {
    db: fromDrizzle(tx, sql),
    minPriority: 1,
    maxPriority: 1,
    batchSize: 1,
  })
  if (job && job.id !== id) throw new Error('Unexpected agent queue selection')
  await tx.execute(sql`UPDATE pgboss.job_common SET priority=0 WHERE name=${agentQueue} AND id=${id}`)
  return job
}
