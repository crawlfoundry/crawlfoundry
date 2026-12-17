import { keywordWorker } from './keyword-orders.ts'
import { automationWorker } from './automation.ts'
import { marketWorker } from './market.ts'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { simulatedMarket, type MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { providerHub, type ProviderHub } from '@crawlfoundry/core/provider-settings'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { JobMessage } from '@crawlfoundry/contracts/audit'
import {
  verificationPath,
  type PublicHttpsProfile,
  type BrowserStatus,
} from '@crawlfoundry/contracts/fetch'
import { localFetch } from './fetch-client.ts'
import { labsIdle, storePerformance } from './lab-metrics.ts'
import {
  processKeywordOrder,
  reconcileKeywordReceipt,
  resumeAccountOrders,
  fillLinkMetrics,
  processAudit,
  type AuditSource,
  type KeywordSource,
} from '@crawlfoundry/core/worker'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { sharedReports } from '@crawlfoundry/core'
import {
  auditPerformance,
  keywordQueue,
  queueName,
  type Database,
  installation,
  work,
  suggestions,
  daily,
} from '@crawlfoundry/database'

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

// Serves the DataForSEO account from the installation settings. Each order
// runs with the profile derived for its own workspace. A changed profile
// applies at the next order without restarting this worker.
export async function runInstallationSupplier(db: Database, hub: ProviderHub) {
  const shutdown = new AbortController()
  const onError = () => console.error('Supplier reconciliation failed. Retrying.')
  const sources = new WeakMap<MarketSupplier, KeywordSource | null>()
  const sourceOf = (config: MarketSupplier | undefined) => {
    if (!config) return undefined
    let found = sources.get(config)
    if (found === undefined) {
      found = keywordSource(config) ?? null
      sources.set(config, found)
    }
    return found ?? undefined
  }
  const resolve = async (job: Pick<KeywordDelivery, 'workspaceId' | 'organizationId'>) => {
    const scope = await hub.scopeOf(job.workspaceId)
    return scope?.org === job.organizationId ? sourceOf(hub.supplier(scope)) : undefined
  }
  try {
    const market = await marketWorker(
      db,
      shutdown.signal,
      { scope: () => hub.marketScope(), resolve: (grant) => hub.supplierByGrant(grant) },
      'defer',
    )
    await db.queue.work(
      keywordQueue,
      { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
      async (jobs) => {
        for (const entry of jobs) {
          const job = KeywordDelivery.parse(entry.data)
          if (entry.id !== job.id) throw new Error('Unexpected keyword delivery identity')
          if (!shutdown.signal.aborted)
            await processKeywordOrder(db, job, await resolve(job), shutdown.signal)
        }
      },
    )
    const keywords = async () => {
      await hub.refresh()
      const all = (await hub.scopes()).flatMap((scope) => sourceOf(hub.supplier(scope)) ?? [])
      await resumeAccountOrders(db, all, resolve, shutdown.signal)
      const first = all[0]
      if (first) await reconcileKeywordReceipt(db, first, shutdown.signal)
    }
    const stopMarket = poll(market, 3000, onError, 'now')
    const stopKeywords = poll(keywords, 10000, onError, 'now')
    return async () => {
      shutdown.abort()
      await Promise.all([stopMarket(), stopKeywords()])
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
// Audit jobs one worker processes at the same time, 1 to 8 with CF_AUDIT_JOBS.
// A long run no longer delays a short one or an owner check window. The database
// admits one public run per origin, and the gateway keeps its per-host pool, so
// site crawls of different websites run in parallel.
export const auditJobLimit = 8
export function auditJobs(value?: string) {
  const chosen = Number(value)
  return Number.isInteger(chosen) && chosen >= 1 && chosen <= auditJobLimit ? chosen : 2
}
// A counting gate shared by queue deliveries and recovered jobs. Each operation
// runs at most once per worker. A recovered job starts only into a free slot.
export function auditSlots(capacity: number) {
  const running = new Map<OperationId, Promise<void>>()
  const waiting: (() => void)[] = []
  let used = 0
  // A finished job hands its slot to the next waiting delivery.
  const release = () => {
    const next = waiting.shift()
    if (next) next()
    else used--
  }
  async function run(id: OperationId, task: () => Promise<void>, wait: boolean) {
    const current = running.get(id)
    if (current) return wait ? current : undefined
    if (used < capacity) used++
    else if (!wait) return undefined
    else {
      await new Promise<void>((resolve) => waiting.push(resolve))
      // Another delivery may have started it meanwhile. Pass the slot on.
      const started = running.get(id)
      if (started) {
        release()
        return started
      }
    }
    const pending = task().finally(() => {
      running.delete(id)
      release()
    })
    running.set(id, pending)
    return pending
  }
  return {
    run,
    get busy() {
      return used
    },
    ids: () => [...running.keys()],
    idle: () => Promise.allSettled([...running.values()]),
  }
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
    // Site crawls start only while the fetch service takes origins per job.
    await work.markSiteCrawl(db, status === 'public')
    if (typeof status === 'object' && 'kind' in status) publicProfile = status
  }
  const shutdown = new AbortController()
  let pending: Promise<void> | undefined
  const slots = auditSlots(auditJobs(process.env.CF_AUDIT_JOBS))
  // Performance counts follow publication. The lab sample runs in the background.
  const audit = (id: OperationId) => async () => {
    await processAudit(db, source, id, Date.now, shutdown.signal)
    await storePerformance(db, id, shutdown.signal, onError).catch(onError)
  }
  // Due, expired or lost runs start beside queue deliveries, each into a free slot.
  // A run with a journal continues where its lost process stopped.
  async function reconcile() {
    for (const id of await work.due(db, Date.now(), slots.ids())) {
      if (shutdown.signal.aborted) return
      void slots.run(id, audit(id), false)?.catch(onError)
    }
  }
  await reconcile()
  await daily.consume(db, shutdown.signal)
  await sharedReports.consumeEditions(db, shutdown.signal)
  // Only a worker with its own source may claim or reconcile keyword purchases.
  const reconcileOrders = orders && (await keywordWorker(db, shutdown.signal, orders))
  // Scheduled ranking checks are priced with the installation account from the
  // provider settings. This process holds no key and opens no secret. The
  // supplier worker sends the orders.
  const prices = orders ? undefined : providerHub(db, undefined)
  await prices
    ?.refresh()
    .then(() => (prices.installation() ? prices.loadSites() : undefined))
    .catch(onError)
  const tickAutomation = await automationWorker(
    db,
    shutdown.signal,
    orders ? () => orders.rates : (s) => prices?.lookupRates(s),
    onError,
  )
  let sitesAt = 0
  async function automationTick() {
    if (prices) {
      await prices.refresh()
      // The schedule names only the workspace. Keep its customer known.
      if (prices.installation() && Date.now() - sitesAt > 15000) {
        await prices.loadSites()
        sitesAt = Date.now()
      }
    }
    await tickAutomation()
  }
  async function cleanup() {
    await work.cleanup(db)
    // Stores the link metrics of a few older runs per minute.
    await fillLinkMetrics(db)
    // Lab runs of a lost worker process end as interrupted (crawl_leniency.sql).
    await auditPerformance.expireLabs(db)
    await suggestions.expire(db)
    await daily.dispatch(db)
    await sharedReports.issueEditions(db)
  }
  await cleanup()
  // One delivery per slot. Only wait between polls once the backlog is empty.
  await db.queue.work(
    queueName,
    {
      batchSize: 1,
      pollingIntervalSeconds: 0.5,
      burstWhenBatchFull: true,
      localConcurrency: auditJobs(process.env.CF_AUDIT_JOBS),
    },
    async (jobs) => {
      for (const job of jobs) {
        const message = JobMessage.parse(job.data)
        if (job.id !== message.operationId) throw new Error('Inconsistent job identity')
        await slots.run(message.operationId, audit(message.operationId), true)
      }
    },
  )
  await pulse()
  const stopHeartbeat = poll(pulse, 10000, onError)
  const stopKeywords = reconcileOrders && poll(reconcileOrders, 10000, onError)
  const stopAutomation = poll(automationTick, 5000, onError)
  const stopCleanup = poll(cleanup, 60000, onError)
  let verifying: Promise<void> | undefined
  const timer = setInterval(() => {
    if (publicProfile)
      verifying ??= checkOwnershipFile(db, publicProfile, shutdown.signal)
        .catch(onError)
        .finally(() => {
          verifying = undefined
        })
    pending ??= reconcile()
      .catch(onError)
      .finally(() => {
        pending = undefined
      })
  }, 2000)
  return async () => {
    shutdown.abort()
    clearInterval(timer)
    await Promise.all([
      stopKeywords?.(),
      stopAutomation(),
      stopHeartbeat(),
      stopCleanup(),
      pending,
      verifying,
    ])
    await slots.idle()
    await labsIdle()
    await db.close()
  }
}
