import { SuggestionJob } from '@crawlfoundry/contracts/keywords'
import { autocomplete, providerHttp, AutocompleteConfig } from '@crawlfoundry/core/providers'
import { suggestions, suggestionsQueue, type Database } from '@crawlfoundry/database'

export async function suggestionWorker(
  db: Database,
  options: AutocompleteConfig,
  set: string,
  local = false,
) {
  const config = AutocompleteConfig.parse(options)
  const gateway = 'address' in config ? new URL(config.address) : undefined
  if (gateway && !local && gateway.protocol !== 'https:') throw new Error('Public gateway required')
  const internal = gateway?.protocol === 'http:' ? gateway.origin : undefined
  await db.queue.work(
    suggestionsQueue,
    { localConcurrency: 4, batchSize: 1, pollingIntervalSeconds: 0.5, burstWhenBatchFull: true },
    async (jobs) => {
      for (const entry of jobs) {
        const job = SuggestionJob.parse(entry.data)
        if (job.id !== entry.id) throw new Error('Unexpected suggestion identity')
        if (job.set !== set) continue
        const query = await suggestions.claim(db, job)
        if (!query) continue
        const response = await autocomplete(
          config,
          providerHttp(internal, 8000, true, () => suggestions.authorize(db, job)),
        )
          .suggest(query)
          .catch(() => null)
        await suggestions.publish(db, job, response)
      }
    },
  )
}
