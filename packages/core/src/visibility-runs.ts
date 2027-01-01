import { hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  appProviders,
  appSpeaks,
  VisibilityAction,
  VisibilityState,
} from '@crawlfoundry/contracts/visibility'
import { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import {
  automation,
  spendLimits,
  visibilityApp,
  visibilityRuns,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { monthWindowMs } from './automation-schedule.ts'
import type { VisibilityLookup } from './automation-visibility.ts'
import { logEvent } from './log.ts'
import { receiptResolution, visibilityBatches } from './visibility-batches.ts'
import { explorerReply, visibilityExplorer } from './visibility-exploration.ts'
import { visibilityOffers } from './visibility-offers.ts'
import { checkMeasuredQuestions, draftsOf } from './visibility-questions.ts'
import { withinSchedules } from './question-watch.ts'
import { visibilityQuotes } from './visibility-quote.ts'
import { visibilityRunOrders } from './visibility-run-orders.ts'
import {
  answerPrice,
  needsOf,
  paidThrough,
  salesChannel,
  sellable,
  unitPrices,
  visibilityTerms,
} from './visibility-terms.ts'
import { purchasing, type Purchase } from './purchase-stop.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import type { SupplierSource } from './providers/market-supplier.ts'
import { answerCharge, createVisibilityRegistry, type VisibilityConfig } from './providers/visibility.ts'

export { deterministicUuid, displayedExploration } from './visibility-exploration.ts'

export function visibilityService(
  db: Database,
  config?: VisibilityConfig,
  initialSupplier?: SupplierSource,
  sourceKey: Buffer = randomBytes(32),
) {
  const channel = salesChannel(db.serviceMode)
  const registry = createVisibilityRegistry(config, initialSupplier, channel)
  const prices = visibilityQuotes(
    Buffer.from(hkdfSync('sha256', sourceKey, '', 'crawl-foundry/visibility-quote/v1', 32)),
    channel,
  )
  const sale = visibilityOffers(db, registry)
  const { buildOffers, buildRunOffers, senderOf, requireApps, requireSale } = sale
  const explorer = visibilityExplorer(db, channel, registry, prices, sale)
  const { runBatch, priceRun, startRun } = visibilityRunOrders(db, channel, registry, prices, sale)

  function attachSupplier(supplier?: SupplierSource) {
    if (supplier) registry.setSupplier(supplier)
  }

  // A stopping service waits until the answer of a sent question is stored.
  const measure = (
    ticket: visibilityRuns.Ticket,
    signal: AbortSignal,
    actor?: Principal,
    expiresAt?: number,
    dispatchProfile?: string,
  ) => purchasing(db, (purchase) => ask(ticket, signal, purchase, actor, expiresAt, dispatchProfile))
  async function ask(
    ticket: visibilityRuns.Ticket,
    signal: AbortSignal,
    purchase: Purchase,
    actor?: Principal,
    expiresAt = Infinity,
    dispatchProfile = ticket.profile,
  ) {
    if (!registry.hasAny()) throw new Fault('forbidden')
    const execute = <T>(run: (tx: Tx) => Promise<T>) =>
      actor ? moduleCommand('visibility', db, actor, ticket.workspaceId, run) : db.entry(run)
    const finish = (outcome: visibilityRuns.Outcome) => {
      const run = (tx: Tx) => visibilityRuns.finish(tx, ticket.id, ticket.profile, outcome)
      return actor ? purchaseCommand('visibility', db, actor, ticket.workspaceId, run) : db.entry(run)
    }
    const leaves = purchase.leave()
    const sent =
      leaves && (await execute((tx) => visibilityRuns.markSent(tx, ticket.id, ticket.profile)))
    if (!sent) {
      await finish({ issue: leaves ? 'revoked' : 'interrupted', confirmedUnbilled: true })
      return
    }
    const active = async () =>
      !signal.aborted &&
      (await execute((tx) => visibilityRuns.active(tx, ticket.id, ticket.profile))) &&
      Date.now() < expiresAt &&
      !signal.aborted

    let outcome: Awaited<ReturnType<typeof registry.ask>>
    try {
      outcome = await registry.ask(
        ticket.provider,
        ticket.input,
        ticket.id,
        active,
        {
          site: ticket.workspaceId,
          org: ticket.organizationId,
          customer: ticket.customerId,
        },
        dispatchProfile,
        expiresAt,
      )
    } catch {
      outcome = { kind: 'failed', issue: 'unavailable', confirmedUnbilled: false }
    }

    let payload: visibilityRuns.Outcome
    if (outcome.kind === 'completed') {
      const chargedCents = answerCharge(
        channel,
        outcome.actualUsd,
        ticket.eurPerUsd,
        ticket.maximumCents,
      )
      payload = {
        response: outcome.response,
        citations: outcome.citations,
        sources: outcome.sources,
        followUps: outcome.followUps,
        chargedCents,
        actualUsd: outcome.actualUsd,
        receipt: outcome.receipt,
      }
    } else {
      payload = {
        issue:
          signal.aborted && !outcome.billedNoAnswerUsd
            ? 'interrupted'
            : outcome.issue === 'access' && !outcome.receipt?.httpStatus
              ? 'unavailable'
              : outcome.issue,
        confirmedUnbilled: outcome.confirmedUnbilled,
        ...(outcome.receipt ? { receipt: outcome.receipt } : {}),
      }
    }

    const ok = await finish(payload)
    if (!ok && actor) throw new Fault('forbidden')
  }

  async function change(
    actor: Principal,
    site: WorkspaceId,
    raw: VisibilityAction,
    signal: AbortSignal,
    supplier?: SupplierSource,
  ) {
    if (!visibilityRuns.supported) throw new Fault('not_found')
    if (supplier) attachSupplier(supplier)
    const input = VisibilityAction.parse(raw)

    if (input.action === 'explorer-status') {
      return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
        const { offers } = await buildOffers(tx, s)
        const state = await visibilityRuns.explorerStatus(tx, s, input)
        if (!state) return undefined
        const reply = { ...state, offer: offers[0] ?? null, offers }
        if (!input.explorationId) return reply
        const exploration = await visibilityRuns.explorerItem(tx, s, input.explorationId)
        if (!exploration) throw new Fault('not_found')
        return { ...reply, exploration }
      })
    }

    if (input.action === 'run-batch') {
      const result = await runBatch(actor, site, input)
      if (result) return result
    }
    if (input.action === 'quote' || input.action === 'explorer-quote' || input.action === 'run-batch') {
      return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
        const order =
          input.action === 'quote'
            ? input.target
            : input.action === 'run-batch'
              ? { action: 'run-batch' as const, prompts: input.prompts, providers: input.providers }
              : input
        const many = order.action === 'run-batch'
        const run = many ? await buildRunOffers(tx, s, 'priority') : null
        const { wallet, all, offers } = run ?? (await buildOffers(tx, s))
        const first =
          order.action === 'run-batch'
            ? order.prompts.find((p) => 'version' in p)
            : 'prompt' in order
              ? order
              : undefined
        const state = first
          ? await visibilityRuns.status(tx, s, first.prompt, registry.planOffers(run?.live ?? all))
          : await visibilityRuns.explorerStatus(tx, s)
        if (!state || !wallet) return undefined
        if (order.action === 'schedule' ? !state.canManage : !state.canBuy) throw new Fault('forbidden')
        if (first && state.version !== first.version) throw new Fault('conflict')
        const providers = 'providers' in order ? order.providers : [order.provider]
        await requireSale(tx, s, all, providers, undefined, run?.account)
        if (order.action === 'run-batch') {
          const prompts = order.prompts.map((p) => p.prompt)
          const drafts = draftsOf(order.prompts)
          await checkMeasuredQuestions(tx, s, drafts)
          await requireApps(
            tx,
            s,
            providers,
            prompts,
            drafts.map(({ language }) => language),
          )
        }
        // requireSale refused what is closed. The other offers of the answer never contain the apps.
        const price = await prices.quote(s, order, run ? all : offers, wallet, (lines, quantity) =>
          registry.available(tx, lines, quantity),
        )
        const held = price.totalMaximumCents + price.approval.externalMaximumCents
        const { limit, blocked } = await spendLimits.purchase(tx, s, held, 'visibility')
        const limitRemainingCents = limit?.remainingCents ?? null
        const quote = {
          ...price,
          limit,
          limitRemainingCents,
          affordable: price.affordable && !blocked,
          blocked: blocked
            ? ('limit' as const)
            : price.availableCents < price.totalMaximumCents
              ? ('balance' as const)
              : null,
        }
        const base = {
          ...state,
          wallet: { ...state.wallet, limitRemainingCents },
          offer: offers[0] ?? null,
          offers,
        }
        if (order.action !== 'explorer-quote')
          return { ...base, quote, ...(input.action === 'run-batch' && { priceChanged: true as const }) }
        const { text, brand, market, language } = order
        return { ...base, explorationQuote: { ...quote, text, brand, market, language } }
      })
    }

    if (input.action === 'explorer-run') {
      return purchasing(db, (purchase) => explorer.runExploration(actor, site, input, signal, purchase))
    }

    if (input.action === 'explorer-save') {
      let issue: VisibilityState['issue']
      await moduleCommand('visibility', db, actor, site, async (tx, s) => {
        const { result: res } = await withinSchedules(db, tx, s, () =>
          visibilityRuns.saveExploration(
            tx,
            s,
            input.explorationId,
            DocumentId.parse(randomUUID()),
            input.title,
            input.tracked,
          ),
        )
        if (!res) throw new Fault('not_found')
        if (res.status === 'quota') issue = 'quota'
      })
      return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
        const { offers } = await buildOffers(tx, s)
        const state = await visibilityRuns.explorerStatus(tx, s)
        if (!state) return undefined
        return {
          ...state,
          offer: offers[0] ?? null,
          offers,
          exploration: await visibilityRuns.explorerItem(tx, s, input.explorationId),
          ...(issue && { issue }),
        }
      })
    }

    if (input.action === 'reconcile') {
      if (input.explorationId) await explorer.reconcileExplorer(actor, site, input.explorationId, signal)
      if (input.runId) {
        const row = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
          const receipt = await visibilityRuns.readReceipt(tx, s, input.runId!)
          if (
            !receipt ||
            !registry
              .offersForScope(s)
              .some((o) => o.profile === receipt.profile && o.provider === receipt.provider)
          )
            return null
          return receipt
        })
        if (row && row.failure === 'unresolved' && row.sentAt && row.input) {
          const outcome = await registry.reconcile(
            row.provider,
            row.input,
            row.id,
            row.sentAt,
            async () =>
              !signal.aborted &&
              (await moduleCommand('visibility', db, actor, site, async (tx, s) => {
                const current = await visibilityRuns.readReceipt(tx, s, row.id)
                return (
                  !signal.aborted &&
                  current?.failure === 'unresolved' &&
                  current.profile === row.profile &&
                  current.sentAt === row.sentAt
                )
              })),
            {
              site: row.workspaceId,
              org: row.organizationId,
              customer: row.customerId,
            },
            row.profile,
            row.receipt,
          )
          const found = receiptResolution(channel, outcome, row)
          if (found)
            await purchaseCommand('visibility', db, actor, site, (tx, s) =>
              visibilityRuns.reconcile(tx, s, row.id, found),
            )
        }
      }
      const promptId = input.prompt
      return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
        const { all, offers } = await buildOffers(tx, s)
        const state = promptId
          ? await visibilityRuns.status(tx, s, promptId, registry.planOffers(all))
          : await visibilityRuns.explorerStatus(tx, s)
        if (!state) return undefined
        const item =
          input.explorationId && (await visibilityRuns.explorerItem(tx, s, input.explorationId))
        return { ...state, offer: offers[0] ?? null, offers, ...(item && { exploration: item }) }
      })
    }

    let issue: VisibilityState['issue']
    if (input.action !== 'status') {
      const ticket = await purchaseCommand('visibility', db, actor, site, async (tx, s) => {
        const { all: offers } = await buildOffers(tx, s)
        if (input.action === 'pause') {
          const status = await visibilityRuns.status(tx, s, input.prompt, registry.planOffers(offers))
          const planMatch =
            input.provider ??
            status?.plans.find((p) => p.version === input.previous)?.provider ??
            offers[0]?.provider ??
            'local'
          const scheduledStatus = await visibilityRuns.schedule(tx, s, input, planMatch, null)
          if (scheduledStatus !== 'ok') throw new Fault('conflict')
          return null
        }

        await requireSale(tx, s, offers, [input.provider ?? 'local'], input.approval?.request)
        const [matchedOffer] = prices.confirm(s, input, offers)
        if (!matchedOffer) throw new Fault('conflict')
        if (input.action === 'run') {
          const manual = { scope: s, input, offer: matchedOffer }
          const claimed = await visibilityRuns.claim(tx, offers, manual, registry.googleAccount(s)?.hash)
          if (!claimed || claimed === 'conflict') throw new Fault('conflict')
          if (
            typeof claimed !== 'string' &&
            (claimed.workspaceId !== s.site || claimed.prompt !== input.prompt)
          )
            throw new Fault('forbidden')
          return claimed
        }

        if (!(await registry.available(tx, [matchedOffer], input.runs))) return 'limit' as const
        const schedResult = await visibilityRuns.schedule(
          tx,
          s,
          input,
          matchedOffer.provider,
          matchedOffer,
        )
        if (schedResult === 'quota') return 'quota' as const
        if (schedResult !== 'ok') throw new Fault('conflict')
        return null
      })

      if (ticket === 'busy' || ticket === 'quota' || ticket === 'balance' || ticket === 'limit') {
        issue = ticket
      } else if (ticket && ticket !== 'replay') {
        await measure(
          ticket,
          signal,
          actor,
          input.action === 'run' ? input.approval?.expiresAt : undefined,
        )
      }
    }

    return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
      const { all, offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.status(tx, s, input.prompt, registry.planOffers(all))
      if (!state) return undefined
      return { ...state, offer: offers[0] ?? null, offers, ...(issue && { issue }) }
    })
  }

  const runDue = (signal: AbortSignal) =>
    purchasing(db, ({ stop }) => claimDue(AbortSignal.any([signal, stop]), signal))
  async function claimDue(ending: AbortSignal, signal: AbortSignal) {
    if (ending.aborted) return
    await db.entry(visibilityRuns.recover)
    if (!registry.hasScheduledCapable() || ending.aborted) return
    const versions = await db.entry((tx) => visibilityRuns.duePriceVersions(tx))
    const uniqueVersions = [...new Set([1, ...versions])]
    const offers = uniqueVersions.flatMap((pv) => registry.offersForScope(undefined, pv))
    const ticket = await db.entry((tx) =>
      visibilityRuns.claim(tx, registry.planOffers(offers), undefined, registry.googleAccount()?.hash),
    )
    // A plan moved to its next date for a reason that its owner cannot see or
    // solve. A low balance and a reached limit are ordinary and stay quiet.
    if (ticket === 'conflict' || ticket === 'quota')
      logEvent('warn', 'visibility.plan_deferred', { code: ticket })
    if (ticket && typeof ticket !== 'string') {
      const current = offers.find((o) => o.provider === ticket.provider && o.model === ticket.model)
      await measure(ticket, signal, undefined, undefined, current?.profile)
    }
  }

  const batches = visibilityBatches(db, registry, measure)

  // The price of the scope of a schedule. The caller already holds the module. agreeing: the member
  // saves it now, for these questions or all tracked ones (null).
  const scheduleTerms: VisibilityLookup = async (tx, s, providers, agreeing) => {
    const { wallet, all, account } = await buildRunOffers(tx, s, 'standard')
    const { closed } = await visibilityRuns.overview(tx, s, account)
    const open = sellable(all, closed).offers
    const terms = visibilityTerms(
      open,
      providers,
      wallet?.priceVersion ?? 1,
      channel,
      registry.scheduleProfile,
    )
    if (!terms) return null
    if (agreeing) await requireApps(tx, s, providers, agreeing.prompts)
    const sender = senderOf(s, providers, account)
    return { terms, account: sender, needs: needsOf(providers, sender) }
  }

  // Everything the page about the schedule needs in one answer.
  function schedulePage(actor: Principal, site: WorkspaceId) {
    return moduleQuery('visibility', db, actor, site, VisibilitySchedulePage, async (tx, s) => {
      const { wallet, all, account } = await buildRunOffers(tx, s, 'standard')
      const { closed, ...overview } = await visibilityRuns.overview(
        tx,
        s,
        account,
        registry.planOffers(all),
      )
      const { payer, offers } = sellable(all, closed)
      const { startMs, endMs } = monthWindowMs(Date.now())
      const schedules = await automation.listSchedules(tx, s, startMs, endMs)
      const schedule = schedules.find((row) => row.toolKind === 'visibility') ?? null
      const languages = await visibilityApp.languages(tx, s, null)
      return {
        ...overview,
        workspaceId: s.site,
        payer,
        availableCents: payer === 'wallet' && wallet ? Cents.parse(wallet.availableCents) : null,
        offers: offers.map((o) => ({
          provider: o.provider,
          label: o.label,
          model: o.model,
          ...(o.via && { via: o.via }),
          webSearch: o.webSearch,
          ...answerPrice(o, channel),
        })),
        schedule,
        locked: appProviders.filter((app) => languages.some((language) => !appSpeaks(app, language))),
        // Another account sends now than the one the member agreed to. Only this fact leaves the server.
        reconfirm: !!schedule && (await visibilityApp.accountChanged(tx, s, schedule.id, account)),
      }
    })
  }

  // Every assistant this website can be asked with right now and what one answer costs.
  function assistants(actor: Principal, site: WorkspaceId) {
    return moduleQuery('visibility', db, actor, site, Assistants, async (tx, s) => {
      const { all, account } = await buildRunOffers(tx, s, 'standard')
      const { offers } = sellable(all, await visibilityRuns.closedSuppliers(tx, s, account))
      return offers.map((offer) => ({
        ...{ provider: offer.provider, label: offer.label, model: offer.model },
        ...{ payer: paidThrough(offer), ...unitPrices(offer, channel) },
      }))
    })
  }

  // Only installation offers are paid by the operator. With no workspace
  // argument this does not even resolve a workspace supplier.
  function schedulePrices() {
    const prices: Record<string, number> = {}
    for (const offer of registry.planOffers(registry.offersForScope())) {
      if (offer.payer === 'operator' && offer.externalMaximumCents !== undefined)
        prices[offer.profile] = offer.externalMaximumCents
    }
    return prices
  }

  return {
    change,
    runDue,
    runBatches: batches.tick,
    batchesIdle: batches.idle,
    scheduleTerms,
    priceRun,
    startRun,
    priceExploration: explorer.priceExploration,
    acceptExploration: explorer.acceptExploration,
    reconcileOrder: explorer.reconcileOrder,
    schedulePage,
    assistants,
    attachSupplier,
    configure: registry.configure,
    schedulePrices,
  }
}
export type VisibilityService = ReturnType<typeof visibilityService>

const micros = VisibilitySchedulePage.shape.offers.element.shape
const Assistants = z
  .strictObject({
    ...{ provider: micros.provider, label: micros.label, model: micros.model },
    // In euros, with payer supplier in US dollars.
    ...{ payer: Payer, usual: DecimalAmount, most: DecimalAmount },
  })
  .array()
// Capabilities only get the database of their call. The server names the service behind it once.
const offered = new WeakMap<Database, Pick<VisibilityService, 'assistants'>>()
export function offerVisibility(db: Database, service: Pick<VisibilityService, 'assistants'>) {
  offered.set(db, service)
}
export function visibilityOf(db: Database) {
  const service = offered.get(db)
  if (!service) throw new Error('AI visibility is not set up for this database')
  return service
}
