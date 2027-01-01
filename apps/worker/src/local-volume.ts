import { familyOf } from '@crawlfoundry/contracts/reasons'
import type { LocalVolumeFailure } from '@crawlfoundry/contracts/local-volume'
import {
  collectLocalVolume,
  findLocalVolume,
  playedAccount,
  readLocalVolume,
  sameLocalVolumePlan,
  sendLocalVolume,
  simulateLocalVolume,
  volumeRate,
  type LocalVolumeResult,
} from '@crawlfoundry/core/local-volume'
import { logError, logEvent, withLogContext } from '@crawlfoundry/core/log'
import { MarketSupplier, supplierScope } from '@crawlfoundry/core/market-supplier'
import type { Transport } from '@crawlfoundry/core/providers'
import { purchasing, type Purchase } from '@crawlfoundry/core/purchase-stop'
import { noticeLostVolume, noticeOperator, reportOutage } from '@crawlfoundry/core/worker'
import { localVolume, localVolumeQueue, marketOrders, type Database } from '@crawlfoundry/database'
import { workJobs } from './job.ts'
import type { MarketAccount } from './market.ts'

// A fixed profile serves one website. Without any account nothing is sent and no receipt
// is looked for, but an order whose time is up still ends.
export type VolumeSource = { config: MarketSupplier; send?: Transport } | MarketAccount | undefined
const rereadsPerMinute = 4
// More than the supplier ever answers for 1000 keywords (local_volume_orders.sql).
const answerBytes = 8 * 1024 * 1024

export function localVolumeProcessor(db: Database, stop: AbortSignal, source: VolumeSource) {
  const fixed = source && 'config' in source ? MarketSupplier.parse(source.config) : undefined
  const account = source && 'scope' in source ? source : undefined
  const override = source && 'config' in source ? source.send : undefined
  const send = override ?? (fixed?.simulated ? simulateLocalVolume() : undefined)
  const scopeOf = () => (fixed ? supplierScope(fixed) : account?.scope())

  async function failed(id: string, reason: LocalVolumeFailure) {
    const family = familyOf('localVolume', reason)
    logEvent('warn', 'local_volume.failed', { code: reason, family })
    if (family === 'operator')
      await noticeOperator(db, id, reason, localVolume.notice).catch((error: unknown) =>
        logError('operator.notice_failed', error, { code: reason }),
      )
  }
  // Billed above the confirmed maximum, or billed while the balance paid nothing.
  async function billed({ id, plan }: localVolume.Claim, usd: string, lost: boolean) {
    try {
      if (Number(usd) > Number(plan.pricing.externalUsd))
        await noticeOperator(db, id, 'rates', localVolume.notice)
      if (lost && Number(usd) > 0) await noticeLostVolume(db, id)
    } catch (error) {
      logError('operator.notice_failed', error, { code: 'receipt' })
    }
  }

  async function store(claim: localVolume.Claim, result: LocalVolumeResult) {
    const { id } = claim
    // PostgreSQL stores no zero character. Escaped, the answer reads the same.
    const raw = 'raw' in result && result.raw?.replaceAll('\0', '\\u0000')
    const answer = raw && Buffer.byteLength(raw) <= answerBytes ? { answer: raw } : {}
    if (result.state === 'answered') {
      if (await localVolume.save(db, claim, result.receipt, result.rows))
        await billed(claim, result.receipt.externalUsd, false)
    } else if (result.state === 'unreadable') {
      logEvent('error', 'local_volume.unreadable')
      if (await localVolume.settle(db, claim, { outcome: 'lost', receipt: result.receipt, ...answer }))
        await billed(claim, result.receipt.externalUsd, true)
    } else if (result.state === 'refused') {
      const { reason } = result
      if (await localVolume.settle(db, claim, { outcome: 'refused', reason })) await failed(id, reason)
    } else {
      if (result.state === 'unsent' && result.outage) await reportOutage(db, id)
      await localVolume.settle(db, claim, { outcome: 'waiting', ...answer })
    }
  }

  async function handle(id: string, purchase: Purchase, expected?: localVolume.Identity) {
    const scope = scopeOf()
    const claim = await localVolume.claim(db, id, scope)
    if (!claim) return
    const { plan, sentAt, market, language, place, ordered, phrases } = claim
    const config = fixed ?? (await account?.resolve(plan.grantId))
    const wait = () => localVolume.settle(db, claim, { outcome: 'waiting' })
    if (!config) {
      // Its grant is gone, so nothing pays for it any more. A receipt may still come.
      if (sentAt) await wait()
      else await store(claim, { state: 'refused', reason: 'tariff' })
      return
    }
    const { organizationId, workspaceId } = config
    if (
      claim.id !== id ||
      plan.scope !== scope ||
      plan.grantId !== config.grantId ||
      claim.workspaceId !== workspaceId ||
      claim.organizationId !== organizationId ||
      (expected && (expected.workspaceId !== workspaceId || expected.organizationId !== organizationId))
    )
      throw new Error('Unexpected local volume order')
    const payer = config.simulated ? playedAccount(config, volumeRate(config)) : config
    const order = { id, locationCode: place, language }
    if (sentAt) {
      const recovered = await collectLocalVolume(payer, { ...order, phrases, sentAt })
      if (recovered) return store(claim, recovered)
      const receipt = await findLocalVolume(payer, { ...order, ordered, sentAt }, stop, send)
      if (!receipt) await wait()
      else if (await localVolume.settle(db, claim, { outcome: 'lost', receipt })) {
        logEvent('warn', 'local_volume.lost', { kind: market })
        await billed(claim, receipt.externalUsd, true)
      }
      return
    }
    if (!sameLocalVolumePlan(plan, config)) {
      await store(claim, { state: 'refused', reason: 'tariff' })
      return
    }
    const result = await sendLocalVolume(
      payer,
      { ...order, phrases },
      plan.pricing.externalUsd,
      purchase,
      {
        dispatch: () => localVolume.dispatch(db, claim),
        reached: () => marketOrders.supplierUp(db),
      },
      send,
    )
    await store(claim, result)
  }
  const processOrder = (id: string, expected?: localVolume.Identity) =>
    withLogContext({ operationId: id }, () =>
      purchasing(db, (purchase) => (stop.aborted ? Promise.resolve() : handle(id, purchase, expected))),
    )

  // Only an update changes how we read, so every kept answer gets one try per start.
  const started = Date.now()
  let nextRead = 0
  async function reread() {
    if (Date.now() < nextRead) return
    nextRead = Date.now() + 60000
    for (let i = 0; i < rereadsPerMinute && !stop.aborted; i++) {
      const kept = await localVolume.keptAnswer(db, started)
      if (!kept) return
      const { id, place, language, phrases, answer, sentAt } = kept
      const read = readLocalVolume(answer, { id, locationCode: place, language, phrases, sentAt })
      if (
        read.state === 'answered' &&
        (await localVolume.deliverAnswer(db, id, read.receipt, read.rows))
      )
        logEvent('info', 'local_volume.reread', { operationId: id })
    }
  }
  async function tick() {
    for (const id of await localVolume.due(db, scopeOf())) {
      if (stop.aborted) return
      await processOrder(id)
    }
  }
  return { tick, processOrder, reread }
}

// Serves the queue and returns what has to run regularly. former: the account before a
// change to Crawl Foundry, which ends its own orders.
export async function localVolumeWorker(
  db: Database,
  stop: AbortSignal,
  source: VolumeSource,
  former?: MarketAccount,
) {
  const current = localVolumeProcessor(db, stop, source)
  const earlier = former && localVolumeProcessor(db, stop, former)
  await workJobs(
    db,
    localVolumeQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (entry) => {
      const job = localVolume.Message.parse(entry.data)
      if (entry.id !== job.id) throw new Error('Unexpected local volume delivery identity')
      await current.processOrder(job.id, job)
    },
  )
  return async () => {
    await current.tick()
    if (former?.scope()) await earlier?.tick()
    await current.reread()
  }
}
