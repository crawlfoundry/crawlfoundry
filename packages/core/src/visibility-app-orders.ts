import { visibilityApp, type Database } from '@crawlfoundry/database'
import type { AppProvider } from '@crawlfoundry/contracts/visibility'
import { logError, logEvent } from './log.ts'
import { appOffer, appSupplier, type AppAccount } from './providers/visibility-app.ts'
import type { Transport } from './providers/provider-http.ts'
import { purchasing } from './purchase-stop.ts'
import { salesChannel } from './visibility-terms.ts'

// The accounts of this process (appAccounts of the provider hub). fresh: read the settings again first.
export type AppAccounts = (
  fresh: boolean,
) => Promise<{ current?: AppAccount | undefined; known: readonly AppAccount[] }>

// The database lends a call for two minutes. Fetching stops earlier, the rest follows with the next look.
const fetchMs = 90_000

// Orders waiting questions to the apps and fetches finished answers, once through all runs. Every order
// is stored before it leaves and leaves exactly once. Requests never run inside a database transaction.
export async function processVisibilityApps(
  db: Database,
  accounts: AppAccounts,
  signal: AbortSignal,
  send?: Transport,
): Promise<void> {
  const { current, known } = await accounts(false)
  if (!known.length || signal.aborted) return
  const hashes = known.map((account) => account.hash)
  const active = () => Promise.resolve(!signal.aborted)
  // One free look at price and balance per app is enough for one pass.
  const prices = new Map<string, Promise<boolean>>()
  const sells = (account: AppAccount, provider: AppProvider, queue: visibilityApp.AppQueue) => {
    const key = provider + ':' + queue
    const asked =
      prices.get(key) ??
      appSupplier(account, send)
        .covers(provider, queue, active)
        .then((refusal) => {
          // The questions wait for the account, at most six hours (jobs.visibility_batch_stop).
          if (refusal) logEvent('warn', 'visibility.app_not_sold', { kind: provider, code: refusal })
          return !refusal
        })
    prices.set(key, asked)
    return asked
  }

  for (const target of await visibilityApp.due(db, [current?.hash ?? null, ...hashes])) {
    if (signal.aborted) return
    try {
      if (target.dispatch) await collect(target.dispatch)
      else if (!current) continue
      else if (await sells(current, target.provider, target.queue)) await order(target, current)
      else await visibilityApp.rest(db, target)
    } catch (error) {
      // A failed call never holds up another run. Its deadline runs on in the database.
      logError('visibility.app_failed', error)
    }
  }

  function order(target: visibilityApp.AppDue, account: AppAccount) {
    return purchasing(db, async ({ leave }) => {
      if (signal.aborted || !leave()) return
      const { provider, queue } = target
      const offer = appOffer(account, provider, queue, {
        channel: salesChannel(db.serviceMode),
        priceVersion: account.priceVersion,
      })
      const intent = (sure: boolean) =>
        visibilityApp.order(
          db,
          target,
          {
            queue,
            profile: offer.profile,
            model: offer.model,
            maximumUsd: offer.maximumUsd!,
            eurPerUsd: account.eurPerUsd,
            binding: account.binding,
          },
          account.hash,
          sure,
        )
      let call = await intent(false)
      if (call === 'account') {
        // Only settings read right now may decide that the account changed. A new one orders next time.
        const next = await accounts(true)
        if (next.current?.hash !== account.hash) return
        call = await intent(true)
      }
      if (!call || call === 'account') return
      const result = await appSupplier(account, send, call.relay).submit(
        provider,
        queue,
        call.tasks,
        async () => !signal.aborted && call.step('authorize'),
      )
      try {
        if (result.state === 'receipt') await call.step('receipt', { tasks: result.tasks })
        else if (result.state === 'refused')
          await call.step('refused', { http: result.http, code: result.code })
        else await call.step('unclear')
      } catch (error) {
        logError('visibility.app_receipt_failed', error)
        // The receipt is lost, so the answers are searched for by their tag. Never send again.
        await call.step('unclear')
      }
    })
  }

  async function collect(id: string) {
    const until = Date.now() + fetchMs
    const call = await visibilityApp.claim(db, id, hashes)
    const account = known.find((row) => row.hash === call?.account)
    if (!call || !account) return
    const { provider, queue, tasks, lost } = call
    const supplier = appSupplier(account, send, call.relay)
    if (lost.length && call.relay && call.original) {
      const result = await supplier.collect(provider, queue, call.original)
      if (result.state === 'receipt') await call.step('receipt', { tasks: result.tasks })
      else if (result.state === 'refused')
        await call.step('refused', { http: result.http, code: result.code })
      else await call.step('wait')
      return
    }
    if (lost.length) {
      const found = await supplier.find(provider, lost, active)
      // Their answers are fetched right away with the next pass.
      if (found.length) {
        await call.step('found', { tasks: found })
        return
      }
    }
    for (const question of tasks) {
      if (signal.aborted || Date.now() > until) break
      const reading = await supplier.read(provider, queue, question, active)
      if (reading.state === 'complete')
        await call
          .finish(question.answer, reading.answer, reading.issue)
          .catch((error: unknown) => logError('visibility.app_answer_failed', error))
    }
    await call.step('wait')
  }
}
