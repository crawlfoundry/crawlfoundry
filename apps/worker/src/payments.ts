import { paymentProviders, runPayments, type PaymentProviders } from '@crawlfoundry/core/payments'
import { payments, welcome, type Database } from '@crawlfoundry/database'
import { logged } from './job.ts'

// Looks for due payments. Without an account it only asks twice a minute, so an
// installation that sells nothing does not notice it.
export function paymentWorker(
  db: Database,
  key: Buffer,
  {
    providers = paymentProviders(),
    interval = 2000,
  }: { providers?: PaymentProviders; interval?: number } = {},
) {
  if (key.length !== 32) throw new Error('Invalid payment key')
  const halt = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let checkedAt = 0
  let giftsAt = 0
  let active: Promise<void> = Promise.resolve()
  async function step() {
    let busy = false
    try {
      busy = await runPayments(db, key, providers, halt.signal)
      // Every purchase that can still change is read again once a day.
      if (busy && Date.now() - checkedAt > 3_600_000) {
        await payments.scheduleChecks(db)
        await payments.sweep(db)
        checkedAt = Date.now()
      }
      // Also without an account, because the operator enters bank transfers.
      if (Date.now() - giftsAt > 3_600_000) {
        await welcome.catchUp(db)
        giftsAt = Date.now()
      }
    } catch (error) {
      logged('payments.pass_failed')(error)
    }
    if (!halt.signal.aborted) timer = setTimeout(run, busy ? interval : interval * 15)
  }
  const run = () => {
    active = step()
  }
  run()
  return async () => {
    halt.abort()
    clearTimeout(timer)
    await active
    clearTimeout(timer)
  }
}
