import { cloudBinding } from '@crawlfoundry/core/cloud-metrics'
import { keywordWorker } from './keyword-orders.ts'
import { automationWorker } from './automation.ts'
import { marketProcessor, marketWorker, type MarketAccount } from './market.ts'
import { localVolumeWorker, type VolumeSource } from './local-volume.ts'
import {
  freshAccount,
  placeRenewalInterval,
  placeWorker,
  renewPlaces,
  type PlaceSource,
} from './places.ts'
import { collectSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import { simulatedMarket, type MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { checkAccount, type CheckAccount } from '@crawlfoundry/core/check-account'
import { checkRunner, maintainChecks } from '@crawlfoundry/core/domain-check-runner'
import { providerHub, type ProviderHub } from '@crawlfoundry/core/provider-settings'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { JobMessage } from '@crawlfoundry/contracts/audit'
import {
  verificationPath,
  type PublicHttpsProfile,
  type BrowserStatus,
} from '@crawlfoundry/contracts/fetch'
import { localRenderer } from './render-client.ts'
import { startStudies, maintainStudies } from './competitor-study.ts'
import { localFetch } from './fetch-client.ts'
import { comparisonWorker, maintainComparisons } from './content-comparison.ts'
import { comparisonOrders, type ComparisonOrders } from '@crawlfoundry/core/content-comparison'
import { readIndexList } from './index-lists.ts'
import { labsIdle, storePerformance } from './lab-metrics.ts'
import { readKnowledgePages } from '@crawlfoundry/core/website-knowledge'
import { readCompanyPage } from '@crawlfoundry/core/company-brief'
import { readLinkCheck } from '@crawlfoundry/core/link-checks'
import { readBenchmarkPage } from '@crawlfoundry/core/serp-benchmarks'
import { readComparedPage } from '@crawlfoundry/core/site-comparisons'
import {
  processAreaSchedule,
  processKeywordOrder,
  reconcileKeywordReceipt,
  redeliverBlockedOrder,
  resumeAccountOrders,
  processVisibilityApps,
  emptyTrash,
  expireExports,
  noticeOperator,
  noticeVisibility,
  noticeWebmasters,
  warnAgreements,
  sendOperatorReport,
  warnSupply,
  fillLinkMetrics,
  processAudit,
  type AuditSource,
  type KeywordSource,
} from '@crawlfoundry/core/worker'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { reportDelivery, sharedReports, type ConnectClient } from '@crawlfoundry/core'
import { researchWorker, type ResearchOptions } from './discovery.ts'
import { finishPurchases, waitForCleanup } from '@crawlfoundry/core/purchase-stop'
import { backgroundStarted, withLogContext } from '@crawlfoundry/core/log'
import {
  agents,
  auditPerformance,
  closures,
  company,
  keywordQueue,
  queueName,
  type Database,
  installation,
  providerSettings,
  work,
  suggestions,
  daily,
} from '@crawlfoundry/database'

import { logged, workJobs } from './job.ts'
import { printWorker } from './print.ts'

export { keywordWorker }
export { suggestionWorker } from './suggestions.ts'
export { printWorker } from './print.ts'

function poll(
  kind: string,
  reconcile: () => Promise<void>,
  interval: number,
  onError: (error: unknown) => void,
  start: 'now' | 'later' = 'later',
) {
  let pending: Promise<void> | undefined
  const tick = () => {
    if (pending) return
    backgroundStarted(kind)
    pending = reconcile()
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

// Poll independently so waiting for a SERP receipt never blocks other orders.
function pollAreas(reconcile: () => Promise<void>) {
  return poll('areas', reconcile, 15000, logged('area.reconcile_failed'), 'now')
}

// Questions to the apps of ChatGPT and Gemini. Their answers arrive minutes or hours later.
function pollApps(db: Database, hub: ProviderHub, stop: AbortSignal) {
  return poll(
    'visibility',
    () =>
      processVisibilityApps(
        db,
        async (fresh) => {
          if (fresh) await hub.refresh()
          return hub.appAccounts()
        },
        stop,
      ),
    15000,
    logged('visibility.app_failed'),
    'now',
  )
}

// Checks of any domain. Their order lies in the database, so this needs no queue.
function pollChecks(db: Database, source: () => CheckAccount | undefined, stop: AbortSignal) {
  return poll('checks', checkRunner(db, source, stop), 3000, logged('check.reconcile_failed'), 'now')
}

// The lists of towns belong to the installation, so any account it may use reads them.
async function pollPlaces(db: Database, source: PlaceSource, stop: AbortSignal) {
  await placeWorker(db, source, stop)
  return poll(
    'places',
    () => renewPlaces(db, source),
    placeRenewalInterval,
    logged('places.renew_failed'),
    'now',
  )
}

// Search volume of towns. It also runs without an account, so an order still ends.
async function pollVolume(
  db: Database,
  stop: AbortSignal,
  source: VolumeSource,
  former?: MarketAccount,
) {
  const tick = await localVolumeWorker(db, stop, source, former)
  return poll('local_volume', tick, 3000, logged('local_volume.reconcile_failed'), 'now')
}

// Without a mail service nobody could be warned, so its worker asks once an hour.
export function contractWarnings(db: Database) {
  return poll(
    'contracts',
    async () => {
      await warnAgreements(db)
      await noticeWebmasters(db)
      await noticeVisibility(db)
      if (db.serviceMode === 'cloud') await warnSupply(db)
    },
    3600000,
    logged('supplier.contract_check_failed'),
    'now',
  )
}

// The containers get 75 seconds to stop (deploy/templates). A purchase that left needs up
// to 40, an answer of an AI system up to 60. Both are stored first.
// Everything else keeps the 25 seconds it had before.
export async function closeWorker(db: Database, stopped: unknown[], patience = 25000) {
  await Promise.all([finishPurchases(db), waitForCleanup(Promise.all(stopped), patience)])
  await waitForCleanup(db.close())
}

export async function runConnectWorker(
  db: Database,
  connect: ConnectClient,
  research?: ResearchOptions,
) {
  if (db.serviceMode !== 'connect-local' || connect.simulated)
    throw new Error('Expected a local Connect installation')
  // Connect sells no research. The free suggestions need no account.
  const stopResearch = await researchWorker(db, providerHub(db, undefined), research)
  const shutdown = new AbortController()
  const stopVolume = await pollVolume(db, shutdown.signal, undefined)
  return runMetricsWorker(db, { rates: connect.rates, connect }, shutdown, () =>
    Promise.all([stopResearch(), stopVolume()]),
  )
}
// One hosted account sells keyword data and, with its market profile, domain
// and backlink data. SQL decides per product and customer what may be sent.
export async function runCloudWorker(
  db: Database,
  source: KeywordSource,
  hub?: ProviderHub,
  research?: ResearchOptions,
) {
  if (!cloudBinding(source.rates, db)) throw new Error('Expected a Cloud installation')
  const shutdown = new AbortController()
  const account = hub && {
    scope: () => hub.marketScope(),
    resolve: (grant: string) => hub.supplierByGrant(grant),
  }
  const market = account && (await marketWorker(db, shutdown.signal, account, 'defer'))
  const stopMarket = market && poll('market', market, 3000, logged('supplier.reconcile_failed'), 'now')
  const stopResearch = hub && (await researchWorker(db, hub, research))
  const stopAreas = pollAreas(() =>
    processAreaSchedule(db, () => Promise.resolve(source), shutdown.signal),
  )
  const stopChecks = hub && pollChecks(db, () => hub.checkAccount(), shutdown.signal)
  const stopPlaces = hub && (await pollPlaces(db, freshAccount(hub), shutdown.signal))
  const stopVolume = await pollVolume(db, shutdown.signal, account)
  const stopApps = hub && pollApps(db, hub, shutdown.signal)
  return runMetricsWorker(db, source, shutdown, () =>
    Promise.all([
      stopMarket?.(),
      stopResearch?.(),
      stopAreas(),
      stopChecks?.(),
      stopPlaces?.(),
      stopVolume(),
      stopApps?.(),
    ]),
  )
}
async function runMetricsWorker(
  db: Database,
  source: KeywordSource,
  shutdown = new AbortController(),
  stopOther?: () => Promise<unknown> | undefined,
) {
  const keywords = await keywordWorker(db, shutdown.signal, source, 'defer')
  const stop = poll('keywords', keywords, 10000, logged('supplier.reconcile_failed'), 'now')
  return async () => {
    shutdown.abort()
    await closeWorker(db, [stop(), stopOther?.()])
  }
}

// The file profile covers one workspace and has no key for provider settings.
export async function runSupplierWorker(
  db: Database,
  config: MarketSupplier,
  research?: ResearchOptions & { hub?: ProviderHub },
) {
  if ((db.serviceMode ?? 'selfhost') !== 'selfhost') throw new Error('Direct supplier unavailable')
  const shutdown = new AbortController()
  const onError = logged('supplier.reconcile_failed')
  try {
    const source = keywordSource(config)
    // Both queues must be ready even when the first receipt checks take minutes.
    const market = await marketWorker(
      db,
      shutdown.signal,
      { config, ...(config.simulated && { send: simulatedMarket(config) }) },
      'defer',
    )
    const keywords = await keywordWorker(db, shutdown.signal, source, 'defer')
    const stopResearch = await researchWorker(
      db,
      research?.hub ?? providerHub(db, undefined, { marketSupplier: config }),
      research,
    )
    const stopMarket = poll('market', market, 3000, onError, 'now')
    const stopKeywords = poll('keywords', keywords, 10000, onError, 'now')
    const stopRecovery = poll(
      'recovery',
      async () => {
        if (source?.rates.direct)
          await redeliverBlockedOrder(db, source, () => Promise.resolve(true), shutdown.signal)
      },
      60000,
      onError,
      'now',
    )
    const stopChecks = pollChecks(db, () => checkAccount(config, false), shutdown.signal)
    const stopPlaces = await pollPlaces(db, () => checkAccount(config, false), shutdown.signal)
    const stopVolume = await pollVolume(db, shutdown.signal, { config })
    const stopAreas =
      source?.rates.direct &&
      pollAreas(() =>
        processAreaSchedule(
          db,
          (job) =>
            Promise.resolve(
              job.organizationId === config.organizationId && job.workspaceId === config.workspaceId
                ? source
                : undefined,
            ),
          shutdown.signal,
          { organizationId: config.organizationId, workspaceId: config.workspaceId },
        ),
      )
    return async () => {
      shutdown.abort()
      await closeWorker(db, [
        stopMarket(),
        stopKeywords(),
        stopRecovery(),
        stopAreas?.(),
        stopResearch(),
        stopChecks(),
        stopPlaces(),
        stopVolume(),
      ])
    }
  } catch (error) {
    shutdown.abort()
    await db.close()
    throw error
  }
}

export function installationKeywordReview(db: Database, stop: AbortSignal) {
  // Receipt claims require the exact workspace grant. Rotate grants while keeping
  // the account's limit of one lookup per poll, including unsuccessful attempts.
  let next = 0
  return async (sources: readonly KeywordSource[]) => {
    if (next >= sources.length) next = 0
    const source = sources[next]
    if (!source) return false
    next++
    return reconcileKeywordReceipt(db, source, stop)
  }
}

// Serves the DataForSEO account from the installation settings. Each order
// runs with the profile derived for its own workspace. A changed profile
// applies at the next order without restarting this worker. Keyword research
// runs here too, except questions to AI models, whose keys stay elsewhere.
export async function runInstallationSupplier(
  db: Database,
  hub: ProviderHub,
  research?: ResearchOptions,
  // Keeps the link to Crawl Foundry alive and settles what was bought with it.
  link?: () => Promise<void>,
  notices?: () => Promise<void>,
) {
  if ((db.serviceMode ?? 'selfhost') !== 'selfhost') throw new Error('Direct supplier unavailable')
  const shutdown = new AbortController()
  const onError = logged('supplier.reconcile_failed')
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
  // An order ends with the account it was bought with, also after a change
  // between the own account and Crawl Foundry.
  const resolve = async (
    job: Pick<KeywordDelivery, 'workspaceId' | 'organizationId'> & { id: string },
  ) => {
    const scope = await hub.scopeOf(job.workspaceId)
    if (scope?.org !== job.organizationId) return undefined
    if (!hub.former() && !hub.linked()) return sourceOf(hub.supplier(scope))
    return sourceOf(hub.supplierOf(scope, await providerSettings.boughtThroughLink(db, job.id)))
  }
  // Map batches that are already on their way are collected with the account that bought
  // them, also after its price expired or its search data was switched off.
  const readers = new WeakMap<MarketSupplier, KeywordSource | null>()
  const collector = async (
    job: Pick<KeywordDelivery, 'workspaceId' | 'organizationId'> & { id: string },
  ) => {
    const scope = await hub.scopeOf(job.workspaceId)
    if (scope?.org !== job.organizationId) return undefined
    const config = hub.collector(
      scope,
      hub.former() || hub.linked() ? await providerSettings.boughtThroughLink(db, job.id) : false,
    )
    if (!config) return undefined
    let found = readers.get(config)
    if (found === undefined) {
      found = collectSource(config) ?? null
      readers.set(config, found)
    }
    return found ?? undefined
  }
  try {
    const resolveGrant = (grant: string) => hub.supplierByGrant(grant)
    const account = { scope: () => hub.marketScope(), resolve: resolveGrant }
    const formerAccount = { scope: () => hub.formerScope(), resolve: resolveGrant }
    const market = await marketWorker(db, shutdown.signal, account, 'defer')
    const former = marketProcessor(db, shutdown.signal, formerAccount)
    const markets = async () => {
      await market()
      if (hub.formerScope()) await former.tick()
    }
    await workJobs(
      db,
      keywordQueue,
      { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
      async (entry) => {
        const job = KeywordDelivery.parse(entry.data)
        if (entry.id !== job.id) throw new Error('Unexpected keyword delivery identity')
        if (!shutdown.signal.aborted)
          await processKeywordOrder(db, job, await resolve(job), shutdown.signal)
      },
    )
    const stopResearch = await researchWorker(db, hub, research)
    const review = installationKeywordReview(db, shutdown.signal)
    const keywords = async () => {
      await hub.refresh()
      const all = (await hub.scopes()).flatMap((scope) =>
        [hub.supplier(scope), hub.formerSupplier(scope)].flatMap((config) => sourceOf(config) ?? []),
      )
      await resumeAccountOrders(db, all, resolve, shutdown.signal)
      await review(all)
    }
    const stopMarket = poll('market', markets, 3000, onError, 'now')
    const stopKeywords = poll('keywords', keywords, 10000, onError, 'now')
    // A ticket batch can take minutes. Keep it off the normal dispatch loop.
    const recover = async () => {
      await hub.refresh()
      for (const scope of await hub.scopes()) {
        if (shutdown.signal.aborted) return
        const config = hub.supplier(scope)
        const source = sourceOf(config)
        if (!source) continue
        const current = async () => {
          await hub.refresh()
          return hub.supplier(scope) === config
        }
        await redeliverBlockedOrder(db, source, current, shutdown.signal)
      }
    }
    const stopRecovery = poll('recovery', recover, 60000, onError, 'now')
    const stopChecks = pollChecks(db, () => hub.checkAccount(), shutdown.signal)
    const stopPlaces = await pollPlaces(db, freshAccount(hub), shutdown.signal)
    const stopVolume = await pollVolume(db, shutdown.signal, account, formerAccount)
    const stopApps = pollApps(db, hub, shutdown.signal)
    const stopNotices = notices && poll('mail', notices, 2000, onError)
    const stopLink = link && poll('connect', link, 30_000, logged('connect.upkeep_failed'), 'now')
    const stopAreas = pollAreas(() => {
      let refreshed: Promise<boolean> | undefined
      return processAreaSchedule(
        db,
        async (job) => {
          refreshed ??= hub.refresh()
          await refreshed
          return (await resolve(job)) ?? collector(job)
        },
        shutdown.signal,
      )
    })
    return async () => {
      shutdown.abort()
      await closeWorker(db, [
        stopMarket(),
        stopKeywords(),
        stopRecovery(),
        stopAreas(),
        stopResearch(),
        stopChecks(),
        stopPlaces(),
        stopVolume(),
        stopApps(),
        stopLink?.(),
        stopNotices?.(),
      ])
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
export async function cleanupSteps(
  steps: (() => Promise<unknown>)[],
  onError: (error: unknown) => void,
) {
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      onError(error)
    }
  }
}

export async function runWorker(
  db: Database,
  source: AuditSource,
  onError: (error: unknown) => void,
  checkBrowser: () => Promise<BrowserStatus> = () => Promise.resolve('offline'),
  orders?: KeywordSource,
  comparisons: ComparisonOrders = comparisonOrders(db),
) {
  const startedAt = performance.now()
  let publicProfile: PublicHttpsProfile | undefined
  const renderer = process.env.CF_RENDER_ENABLED === '1' ? localRenderer() : undefined
  let nextProbe = 0
  const pulse = async () => {
    const status = await checkBrowser().catch(() => 'offline')
    publicProfile = undefined
    let ready: boolean | undefined
    if (renderer && performance.now() >= nextProbe) {
      nextProbe = performance.now() + 60_000
      ready = await renderer.ready(AbortSignal.timeout(1000)).catch(() => false)
    }
    await installation.heartbeat(
      db,
      status !== 'offline',
      typeof status === 'object' ? status : status === 'http',
      ready,
    )
    // Site crawls start only while the fetch service takes origins per job.
    await work.markSiteCrawl(db, status === 'public')
    if (typeof status === 'object' && 'kind' in status) publicProfile = status
  }
  const shutdown = new AbortController()
  let pending: Promise<void> | undefined
  const slots = auditSlots(auditJobs(process.env.CF_AUDIT_JOBS))
  // Performance counts follow publication. The lab sample runs in the background.
  const audit = (id: OperationId) => () =>
    withLogContext({ operationId: id }, async () => {
      backgroundStarted('audit')
      await processAudit(db, source, id, Date.now, shutdown.signal)
      backgroundStarted('performance')
      await storePerformance(db, id, shutdown.signal, onError).catch(onError)
    })
  // Due, expired or lost runs start beside queue deliveries, each into a free slot.
  // A run with a journal continues where its lost process stopped.
  async function reconcile() {
    backgroundStarted('audit.reconcile')
    for (const id of await work.due(db, Date.now(), slots.ids())) {
      if (shutdown.signal.aborted) return
      slots.run(id, audit(id), false)?.catch(onError)
    }
  }
  // Report the fetch service first. Lost crawls continue only while it is known.
  backgroundStarted('heartbeat')
  await pulse()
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
    (s) => prices?.lookupMarket(s),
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
    await cleanupSteps(
      [
        () => work.cleanup(db),
        () => db.process(agents.expireStarts),
        () => db.process(agents.reviewActions),
        () => sendOperatorReport(db),
        () => noticeOperator(db, 'agents'),
        () => noticeOperator(db, { kind: 'backup', uptimeMs: performance.now() - startedAt }),
        // Stores the link metrics of a few older runs per minute.
        () => fillLinkMetrics(db),
        // Lab runs of a lost worker process end as interrupted (crawl_leniency.sql).
        () => auditPerformance.expireLabs(db),
        () => suggestions.expire(db),
        () => daily.dispatch(db),
        () => sharedReports.issueEditions(db),
        () => maintainStudies(db),
        () => maintainComparisons(db, comparisons),
        () => company.closeBriefs(db),
        () => maintainChecks(db),
        () => emptyTrash(db),
        () => expireExports(db),
        () => reportDelivery.sendDue(db, shutdown.signal),
      ],
      onError,
    )
  }
  backgroundStarted('cleanup')
  await cleanup()
  await printWorker(db, shutdown.signal)
  // One delivery per slot. Only wait between polls once the backlog is empty.
  await workJobs(
    db,
    queueName,
    {
      batchSize: 1,
      pollingIntervalSeconds: 0.5,
      burstWhenBatchFull: true,
      localConcurrency: auditJobs(process.env.CF_AUDIT_JOBS),
    },
    async (job) => {
      const message = JobMessage.parse(job.data)
      if (job.id !== message.operationId) throw new Error('Inconsistent job identity')
      await slots.run(message.operationId, audit(message.operationId), true)
    },
  )
  const stopHeartbeat = poll('heartbeat', pulse, 10000, onError)
  const stopKeywords = reconcileOrders && poll('orders', reconcileOrders, 10000, onError)
  const stopAutomation = poll('automation', automationTick, 5000, onError)
  const stopCleanup = poll('cleanup', cleanup, 60000, onError)
  // Websites, customers, organizations and accounts after their period in the trash.
  const stopErasure = poll(
    'erasure',
    () => closures.eraseDue(db, { signal: shutdown.signal }),
    60000,
    logged('closure.erase_failed'),
    'now',
  )
  // Pages people named for the text about their company. A slow one holds up no other.
  const fetchPage = localFetch()
  await comparisonWorker(db, fetchPage, shutdown.signal, comparisons)
  await startStudies(db, fetchPage, shutdown.signal)
  const readPages = async () => {
    while (await readCompanyPage(db, fetchPage, shutdown.signal));
  }
  const stopPages = Array.from({ length: 4 }, () => poll('company', readPages, 2000, onError))
  // Ten pages at a time for the statements about a company. That takes up to three minutes.
  const readStatements = async () => {
    while (await readKnowledgePages(db, fetchPage, shutdown.signal));
  }
  const stopStatements = Array.from({ length: 4 }, () =>
    poll('knowledge', readStatements, 2000, onError),
  )
  // Sitemaps of websites with a watched Google index, each once a day.
  const readLists = async () => {
    while (await readIndexList(db, fetchPage, shutdown.signal));
  }
  const stopLists = Array.from({ length: 2 }, () => poll('index', readLists, 15000, onError))
  // Pages with a link to a website, for the free check whether it still stands.
  const readLinks = async () => {
    while (await readLinkCheck(db, fetchPage, shutdown.signal));
  }
  // Pages of a result page somebody compares the own page with.
  const readBenchmarks = async () => {
    while (await readBenchmarkPage(db, fetchPage, shutdown.signal));
  }
  const stopBenchmarks = Array.from({ length: 3 }, () =>
    poll('benchmarks', readBenchmarks, 2000, onError),
  )
  // Pages of a website beside pages of its competitors.
  const readCompared = async () => {
    while (await readComparedPage(db, fetchPage, shutdown.signal));
  }
  const stopCompared = Array.from({ length: 3 }, () => poll('comparison', readCompared, 2000, onError))
  const stopLinks = Array.from({ length: 3 }, () => poll('links', readLinks, 5000, onError))
  let verifying: Promise<void> | undefined
  const timer = setInterval(() => {
    if (publicProfile && !verifying) backgroundStarted('ownership')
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
      finishPurchases(db),
      stopKeywords?.(),
      stopAutomation(),
      stopHeartbeat(),
      stopCleanup(),
      stopErasure(),
      ...[
        ...stopPages,
        ...stopStatements,
        ...stopLists,
        ...stopLinks,
        ...stopBenchmarks,
        ...stopCompared,
      ].map((stop) => stop()),
      pending,
      verifying,
    ])
    await slots.idle()
    await labsIdle()
    await waitForCleanup(db.close())
  }
}
