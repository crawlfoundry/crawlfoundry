import { PlaceJob, type PlaceFailure, type PlaceService } from '@crawlfoundry/contracts/market-places'
import { logError, logEvent } from '@crawlfoundry/core/log'
import { readPlaces, type PlaceAccount } from '@crawlfoundry/core/market-places'
import type { Transport } from '@crawlfoundry/core/providers'
import { noticeOperator } from '@crawlfoundry/core/worker'
import { marketPlaces, placeAttempts, placeQueue, type Database } from '@crawlfoundry/database'
import { RetryLater, workJobs } from './job.ts'

// Read before each load. An account saved a moment ago is not known here yet.
export type PlaceSource = () => PlaceAccount | undefined | Promise<PlaceAccount | undefined>
export const freshAccount =
  (hub: { refresh: () => Promise<unknown>; checkAccount: () => PlaceAccount | undefined }) =>
  async () => {
    await hub.refresh()
    return hub.checkAccount()
  }

// Loads the towns of one country, both services side by side. A repeated delivery
// skips what an earlier attempt already stored.
export async function loadPlaces(
  db: Database,
  source: PlaceSource,
  stop: AbortSignal,
  delivery: { id: string; attempt: number; data: unknown },
  send?: Transport,
) {
  const { market, services } = PlaceJob.parse(delivery.data)
  const last = delivery.attempt + 1 >= placeAttempts
  const open = (await db.process((tx) => marketPlaces.loads(tx, market))).filter(
    (load) => load.state === 'requested' && services.includes(load.service),
  )
  if (!open.length) return
  if (stop.aborted) throw new RetryLater()
  // Without an account the list only is unavailable. The operator hears of an account
  // that the supplier refused, never of one that is missing.
  let account: PlaceAccount | undefined
  try {
    account = await source()
  } catch (error) {
    logError('places.account_unread', error, { code: 'unavailable' })
  }
  const kindOf = (service: PlaceService) => market.toLowerCase() + '.' + service
  const load = async (service: PlaceService): Promise<PlaceFailure | null> => {
    const kind = kindOf(service)
    if (!account) return 'unavailable'
    const answer = await readPlaces(account, market, service, send)
    if ('reason' in answer) return answer.reason
    if (!(await marketPlaces.store(db, market, service, answer.rows))) return 'incomplete'
    logEvent('info', 'places.loaded', { kind, count: answer.rows.length })
    // Rankings keep at most 64 characters. Names are never shortened.
    if (answer.long) logEvent('warn', 'places.long_names', { kind, count: answer.long })
    return null
  }
  const results = await Promise.all(
    open.map(async ({ service }) => {
      try {
        return { service, reason: await load(service) }
      } catch (error) {
        // A defect is reported below, after the other list had its chance.
        return { service, reason: 'unavailable' as const, error }
      }
    }),
  )
  let again = false
  for (const { service, reason, ...rest } of results) {
    if (!reason) continue
    if ('error' in rest) logError('places.load_failed', rest.error, { kind: kindOf(service) })
    if (reason === 'unavailable' && !last) {
      again = true
      continue
    }
    if (!(await marketPlaces.fail(db, market, service, reason))) continue
    logEvent('warn', 'places.failed', { kind: kindOf(service), code: reason })
  }
  if (results.some(({ reason }) => reason === 'account'))
    await noticeOperator(db, delivery.id, 'account', (tx) =>
      marketPlaces.notice(tx, market, 'account'),
    ).catch((error: unknown) => logError('operator.notice_failed', error, { code: 'account' }))
  if (again) throw new RetryLater()
}

// Asks for each country that was loaded once. SQL decides which list is due: after 30
// days, or one day after a failure. A daily rhythm here would double that day.
export async function renewPlaces(db: Database, source: PlaceSource) {
  if (!(await source())) return
  for (const market of await marketPlaces.loadedCountries(db))
    await db.process((tx) => marketPlaces.request(tx, db.queue, market))
}

export async function placeWorker(db: Database, source: PlaceSource, stop: AbortSignal) {
  await workJobs(db, placeQueue, { batchSize: 1, pollingIntervalSeconds: 2 }, (job) =>
    loadPlaces(db, source, stop, { id: job.id, attempt: job.retryCount, data: job.data }),
  )
}
export const placeRenewalInterval = 6 * 3600000
