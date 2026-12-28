import { visibilityApp, visibilityRuns, type Database } from '@crawlfoundry/database'
import { logError } from './log.ts'
import type { createVisibilityRegistry } from './providers/visibility.ts'
import { answerCharge } from './providers/visibility.ts'
import type { PurchaseChannel } from './wallet-purchase.ts'
import { purchasing } from './purchase-stop.ts'
import { answerPrice, salesChannel, supplierOf } from './visibility-terms.ts'

type ProviderOutcome = Awaited<ReturnType<Registry['ask']>>
type Registry = ReturnType<typeof createVisibilityRegistry>
type Measure = (ticket: visibilityRuns.Ticket, signal: AbortSignal) => Promise<void>

// Runs that had nothing to send right now, before the account rests until the next tick.
const chooseAgain = 25

// A receipt that decides the answer. Null while it is still open.
export function receiptResolution(
  channel: PurchaseChannel,
  outcome: ProviderOutcome | 'pending' | null,
  row: Pick<visibilityRuns.RunReceipt, 'eurPerUsd' | 'maximumCents'>,
): visibilityRuns.Resolution | null {
  if (!outcome || outcome === 'pending') return null
  if (outcome.kind === 'failed')
    return outcome.confirmedUnbilled
      ? { status: 'failed', ...(outcome.receipt && { receipt: outcome.receipt }) }
      : null
  const { response, citations, sources, followUps, actualUsd, receipt } = outcome
  const chargedCents = answerCharge(channel, actualUsd, row.eurPerUsd, row.maximumCents)
  return {
    status: 'completed',
    response,
    citations,
    sources,
    followUps,
    chargedCents,
    actualUsd,
    receipt,
  }
}

// Sends the questions of all open runs. Each supplier account has its own lane, so a slow or failed
// account never holds up another one. The database counts the requests at the same time and pauses
// an account after an outage, for all servers together.
export function visibilityBatches(db: Database, registry: Registry, measure: Measure) {
  const channel = salesChannel(db.serviceMode)
  const lanes = new Map<string, Promise<void>>()

  async function nextTicket(supplier: string) {
    const providers = registry
      .offersForScope()
      .filter((o) => supplierOf(o) === supplier)
      .map((o) => o.provider)
    // Google answers can come from the account of one website, which only its scope reveals.
    const candidates =
      supplier === 'dataforseo' && !registry.googleLinked()
        ? (['google_ai_overview', 'google_ai_mode'] as const)
        : providers
    if (!candidates.length) return null
    const run = await db.entry((tx) => visibilityRuns.nextBatch(tx, supplier, candidates))
    if (!run) return null
    const scope = { site: run.workspaceId, org: run.organizationId, customer: run.customerId }
    const account = supplier === 'dataforseo' ? registry.googleAccount(scope)?.hash : undefined
    const offers = registry
      .offersForScope(scope, run.priceVersion)
      .filter((o) => supplierOf(o) === supplier)
      .map((o) => ({
        provider: o.provider,
        model: o.model,
        profile: o.profile,
        scheduleProfile: registry.scheduleProfile(o),
        tariffAt: registry.tariffAt(o),
        priceVersion: o.priceVersion,
        eurPerUsd: o.eurPerUsd,
        maximumUsd: o.maximumUsd,
        payer: o.payer ?? ('wallet' as const),
        maximumMicros: answerPrice(o, channel).maximumMicros,
        // Stored with the answer. Programs read it only under the agreement of this account.
        ...(account && { account }),
      }))
    return db.entry((tx) => visibilityRuns.takeAsk(tx, supplier, run.id, offers))
  }

  async function send(supplier: string, signal: AbortSignal, stop: AbortSignal) {
    const open = new Set<Promise<void>>()
    let empty = 0
    try {
      while (!signal.aborted && !stop.aborted) {
        const ticket = empty < chooseAgain ? await nextTicket(supplier) : null
        if (ticket === 'next') {
          empty++
          continue
        }
        if (ticket) {
          empty = 0
          const job: Promise<void> = measure(ticket, signal)
            .catch((error: unknown) => logError('visibility.answer_failed', error))
            .finally(() => open.delete(job))
          open.add(job)
          continue
        }
        if (!open.size) return
        // The account is full. Every finished answer makes room for the next question.
        await Promise.race(open)
        empty = 0
      }
    } finally {
      // Failing to claim the next ticket does not stop the answers already on their way.
      await Promise.all(open)
    }
  }

  function start(signal: AbortSignal) {
    const suppliers = new Set<string>(registry.offersForScope().map(supplierOf))
    suppliers.add('dataforseo')
    for (const supplier of suppliers) {
      if (lanes.has(supplier)) continue
      const lane = purchasing(db, ({ stop }) => send(supplier, signal, stop))
        .catch((error: unknown) => logError('visibility.lane_failed', error))
        .finally(() => lanes.delete(supplier))
      lanes.set(supplier, lane)
    }
  }

  // An answer whose receipt was missing. Only Google and Crawl Foundry can name it again, others expire.
  async function receipt(signal: AbortSignal) {
    const row = await db.entry(visibilityRuns.nextReceipt)
    if (!row?.input || !row.sentAt || signal.aborted) return
    const outcome = await registry.reconcile(
      row.provider,
      row.input,
      row.id,
      row.sentAt,
      () => Promise.resolve(!signal.aborted),
      { site: row.workspaceId, org: row.organizationId, customer: row.customerId },
      row.profile,
      row.receipt,
    )
    const found = receiptResolution(channel, outcome, row)
    if (found)
      await db.entry((tx) => visibilityRuns.reconcile(tx, { site: row.workspaceId }, row.id, found))
  }

  // One tick: keep the lanes busy, close finished runs, look for one missing receipt.
  async function tick(signal: AbortSignal) {
    if (signal.aborted) return
    start(signal)
    // The deadlines of ordered answers do not depend on the worker that fetches them.
    for (let n = 0; n < 200 && !signal.aborted; n++) if (!(await db.entry(visibilityApp.expire))) break
    for (let n = 0; n < 200 && !signal.aborted; n++)
      if (!(await db.entry(visibilityRuns.settleBatch))) break
    await receipt(signal)
  }

  // Answers on their way when the server stops. Their results still belong to the run.
  const idle = () => Promise.all(lanes.values())
  return { tick, idle }
}
