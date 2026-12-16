import { keywordWorker } from './keyword-orders.ts'
import { marketWorker } from './market.ts'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { simulatedMarket, type MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { JobMessage } from '@crawlfoundry/contracts/audit'
import {
  verificationPath,
  type PublicHttpsProfile,
  type BrowserStatus,
} from '@crawlfoundry/contracts/fetch'
import { localFetch } from './fetch-client.ts'
import { processAudit, reconcile, type AuditSource, type KeywordSource } from '@crawlfoundry/core/worker'
import { sharedReports } from '@crawlfoundry/core'
import { queueName, type Database, installation, work, suggestions, daily } from '@crawlfoundry/database'

export { keywordWorker }
export { suggestionWorker } from './suggestions.ts'

function poll(
  reconcile: () => Promise<void>,
  interval: number,
  onError: (error: unknown) => void,
  start: 'now' | 'later' = 'later',
) {
  let pending: Promise<void> | undefined
  const tick = () => {
    pending ??= reconcile()
      .catch(onError)
      .finally(() => {
        pending = undefined
      })
  }
  const timer = setInterval(tick, interval)
  if (start === 'now') tick()
  return () => {
    clearInterval(timer)
    return pending
  }
}

export async function runSupplierWorker(db: Database, config: MarketSupplier) {
  const shutdown = new AbortController()
  const onError = () => console.error('Supplier reconciliation failed. Retrying.')
  try {
    const source = keywordSource(config)
    // Both queues must be ready even when the first receipt checks take minutes.
    const market = await marketWorker(
      db,
      shutdown.signal,
      { config, ...(config.simulated && { send: simulatedMarket(config) }) },
      'defer',
    )
    const keywords = source && (await keywordWorker(db, shutdown.signal, source, 'defer'))
    const stopMarket = poll(market, 3000, onError, 'now')
    const stopKeywords = keywords && poll(keywords, 10000, onError, 'now')
    return async () => {
      shutdown.abort()
      await Promise.all([stopMarket(), stopKeywords?.()])
      await db.close()
    }
  } catch (error) {
    shutdown.abort()
    await db.close()
    throw error
  }
}

// This job has no user-selected path and cannot read any HTML. A matching
// response permits the initiating session or due slot to admit one audit.
export async function checkOwnershipFile(
  db: Database,
  profile: PublicHttpsProfile,
  signal: AbortSignal,
  fetchPage = localFetch(),
) {
  const request = await installation.claimFile(db, profile)
  if (!request) return
  const { kind, organizationId, workspaceId, approvalId, origin } = profile
  const result = await fetchPage(
    {
      run: request.lease,
      origin,
      path: verificationPath,
      verification: request.digest,
      binding: { kind, organizationId, workspaceId, approvalId },
    },
    signal,
    () => installation.permitsFile(db, profile, request.lease),
  )
  const outcome =
    result.ok && result.path === verificationPath && result.html === '' && result.redirects === 0
      ? result.status === 200
        ? 'verified'
        : result.status === 404
          ? 'denied'
          : 'unavailable'
      : 'unavailable'
  await installation.finishFile(db, profile, request.lease, outcome)
}
export async function runWorker(
  db: Database,
  source: AuditSource,
  onError: (error: unknown) => void,
  checkBrowser: () => Promise<BrowserStatus> = () => Promise.resolve('offline'),
  orders?: KeywordSource,
) {
  let publicProfile: PublicHttpsProfile | undefined
  const pulse = async () => {
    const status = await checkBrowser().catch(() => 'offline')
    publicProfile = undefined
    await installation.heartbeat(
      db,
      status !== 'offline',
      typeof status === 'object' ? status : status === 'http',
    )
    if (typeof status === 'object' && 'kind' in status) publicProfile = status
  }
  const shutdown = new AbortController()
  let pending: Promise<void> | undefined
  await reconcile(db, source)
  await daily.consume(db, shutdown.signal)
  await sharedReports.consumeEditions(db, shutdown.signal)
  // Only a worker with its own source may claim or reconcile keyword purchases.
  const reconcileOrders = orders && (await keywordWorker(db, shutdown.signal, orders))
  async function cleanup() {
    await work.cleanup(db)
    await suggestions.expire(db)
    await daily.dispatch(db)
    await sharedReports.issueEditions(db)
  }
  await cleanup()
  // Keep one active job. Only wait between polls once the backlog is empty.
  await db.queue.work(
    queueName,
    { batchSize: 1, pollingIntervalSeconds: 0.5, burstWhenBatchFull: true },
    async (jobs) => {
      for (const job of jobs) {
        const message = JobMessage.parse(job.data)
        if (job.id !== message.operationId) throw new Error('Inconsistent job identity')
        await processAudit(db, source, message.operationId, Date.now, shutdown.signal)
      }
    },
  )
  await pulse()
  const stopHeartbeat = poll(pulse, 10000, onError)
  const stopKeywords = reconcileOrders && poll(reconcileOrders, 10000, onError)
  const stopCleanup = poll(cleanup, 60000, onError)
  let verifying: Promise<void> | undefined
  const timer = setInterval(() => {
    if (publicProfile)
      verifying ??= checkOwnershipFile(db, publicProfile, shutdown.signal)
        .catch(onError)
        .finally(() => {
          verifying = undefined
        })
    pending ??= reconcile(db, source)
      .catch(onError)
      .finally(() => {
        pending = undefined
      })
  }, 2000)
  return async () => {
    shutdown.abort()
    clearInterval(timer)
    await Promise.all([stopKeywords?.(), stopHeartbeat(), stopCleanup(), pending, verifying])
    await db.close()
  }
}
