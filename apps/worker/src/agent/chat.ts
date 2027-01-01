import { chatClient } from '@crawlfoundry/core/agent-catalog'
import { runChat, type ChatWorker } from '@crawlfoundry/core/chat-loop'
import { chat, chatQueue, type Database } from '@crawlfoundry/database'
import { logged, workJobs } from '../job.ts'

export async function chatWorker(
  db: Database,
  shutdown: AbortSignal,
  profile?: ChatWorker['profile'],
  key?: Buffer,
) {
  const watching = new Set<() => void>()
  const query = chatClient()
  const workers: string[] = []
  const watch = (verify: () => void) => {
    watching.add(verify)
    return () => watching.delete(verify)
  }
  if (profile) {
    for (let slot = 0; slot < 2; slot++) {
      const id = await workJobs(
        db,
        chatQueue,
        { batchSize: 1, pollingIntervalSeconds: 2 },
        async (entry) => {
          const job = chat.Job.parse(entry.data)
          if (job.turnId !== entry.id) throw new Error('Unexpected chat delivery identity')
          const signal = AbortSignal.any([shutdown, entry.signal])
          await runChat(db, job, {
            profile,
            query,
            watch,
            signal,
            ...(key && { plan: { key, http: {} } }),
          })
        },
      )
      workers.push(id)
    }
  }
  const close = await db
    .listen((payload) => {
      if (payload === 'wake') for (const id of workers) db.queue.notifyWorker(id)
      else for (const verify of watching) verify()
    }, 'cf_chat')
    .catch(logged('agents.pass_failed'))
  const stopRecovery = chatRecovery(db)
  return async () => {
    await close?.()
    if (workers.length) await db.queue.offWork(chatQueue)
    await stopRecovery()
  }
}

// The audit service can also expire a turn while all model workers are down.
export function chatRecovery(db: Database) {
  let recovery: Promise<unknown> | undefined
  function recover() {
    recovery ??= chat
      .purchase(() => db.process(chat.interruptExpired))
      .catch(logged('agents.pass_failed'))
      .finally(() => {
        recovery = undefined
      })
  }
  recover()
  const timer = setInterval(recover, 2000)
  return async () => {
    clearInterval(timer)
    await recovery
  }
}
