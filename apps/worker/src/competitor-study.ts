import { StudyJob } from '@crawlfoundry/contracts/competitor-study'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { studyQueue, type Database } from '@crawlfoundry/database'
import { processStudy } from '@crawlfoundry/core/competitor-study'
import { workJobs } from './job.ts'
export { maintainStudies } from '@crawlfoundry/core/competitor-study'

export function startStudies(db: Database, fetch: FetchPage, shutdown: AbortSignal) {
  return workJobs<StudyJob>(
    db,
    studyQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, localConcurrency: 2 },
    async (job) => {
      const data = StudyJob.parse(job.data)
      if (job.id !== data.generation) throw new Error('Inconsistent job identity')
      await processStudy(db, data, fetch, AbortSignal.any([shutdown, job.signal]))
    },
  )
}
