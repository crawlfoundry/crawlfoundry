import { spendLimits, type Database } from '@crawlfoundry/database'
import { logged } from './job.ts'

// Rolls monthly money limits into the new calendar month once a minute.
// Readers already see the new month at once. Admissions outside keyword
// discovery see it after this pass.
export function limitWorker(db: Database, every = 60000) {
  let pass: Promise<unknown> | undefined
  const tick = () => {
    pass ??= spendLimits
      .rollPeriods(db)
      .catch(logged('limits.roll_failed'))
      .finally(() => {
        pass = undefined
      })
  }
  const timer = setInterval(tick, every)
  tick()
  return async () => {
    clearInterval(timer)
    await pass
  }
}
