import { createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { QuestionRun } from '@crawlfoundry/contracts/agent/ai-visibility'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { belongsTo, DocumentId } from '@crawlfoundry/contracts/documents'
import {
  answerRounding,
  appProviders,
  appSpeaks,
  isAppProvider,
  LiveVisibilityProvider,
  mentions,
  VisibilityAction,
  visibilityRunCents,
  VisibilityState,
  type Exploration,
  type ExplorationProviderResult,
  type VisibilityOffer,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import {
  automation,
  visibilityApp,
  visibilityRuns,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { monthWindowMs } from './automation-schedule.ts'
import type { VisibilityLookup } from './automation-visibility.ts'
import { logEvent } from './log.ts'
import { marketServiceState, requireMarketService } from './market-service.ts'
import { receiptResolution, visibilityBatches } from './visibility-batches.ts'
import { visibilityQuotes } from './visibility-quote.ts'
import {
  answerPrice,
  fromGoogle,
  needsOf,
  onSale,
  paidThrough,
  refused,
  salesChannel,
  sellable,
  unitPrices,
  visibilityTerms,
} from './visibility-terms.ts'
import { purchasing, type Purchase } from './purchase-stop.ts'
import type { PurchaseChannel } from './wallet-purchase.ts'
import { extractBrands, type ProviderOutcome } from './providers/visibility-normalize.ts'
import { googleAnswerText } from './providers/visibility-dataforseo.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import type { SupplierSource } from './providers/market-supplier.ts'
import {
  answerCharge,
  createVisibilityRegistry,
  sumDecimalAmounts,
  type VisibilityConfig,
} from './providers/visibility.ts'

// Project only authorized replies. Settlement and replay keep their original receipts.
export function displayedExploration(exploration: Exploration): Exploration {
  const results = exploration.results.map((result) => {
    if (result.state !== 'completed' || !result.response) return result
    const google = result.provider === 'google_ai_overview' || result.provider === 'google_ai_mode'
    const response = google ? googleAnswerText(result.response) : result.response
    return { ...result, response, brands: extractBrands(response, exploration.brand) }
  })
  return { ...exploration, results }
}

const explorerReply = VisibilityState.transform<VisibilityState>((state) => ({
  ...state,
  ...(state.exploration && { exploration: displayedExploration(state.exploration) }),
  ...(state.explorations && { explorations: state.explorations.map(displayedExploration) }),
}))

export function deterministicUuid(parts: readonly string[]) {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest()
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function refusal(
  res: Extract<ProviderOutcome, { kind: 'failed' }>,
): ExplorationProviderResult['refusal'] {
  if (!res.confirmedUnbilled) return
  const proof = res.receipt
  if (proof?.statusCode === 40101) return 'searchFailure'
  switch (proof?.httpStatus) {
    case 429:
      return 'limit'
    case 401:
    case 403:
      return 'access'
    case 400:
    case 404:
    case 422:
      return 'request'
    default:
      return
  }
}

function explorationResult(
  channel: PurchaseChannel,
  offer: VisibilityOffer,
  res: ProviderOutcome,
  brand: string,
  domain: string,
): ExplorationProviderResult {
  const via = offer.via === 'connect' && { via: 'connect' as const }
  const provider = LiveVisibilityProvider.parse(offer.provider)
  if (res.kind === 'completed') {
    const chargedCents = answerCharge(channel, res.actualUsd, offer.eurPerUsd, offer.maximumCents)
    const cited = res.citations.some((url) => belongsTo(new URL(url).hostname, domain))
    const mentioned = mentions(res.response, brand)
    return {
      provider,
      label: offer.label,
      model: res.model,
      state: 'completed',
      response: res.response,
      citations: res.citations,
      sources: res.sources,
      followUps: res.followUps,
      brands: res.brands,
      mentioned,
      cited,
      maximumCents: offer.maximumCents,
      chargedCents,
      actualUsd: res.actualUsd,
      ...via,
    }
  }
  const unresolvedItem = !res.confirmedUnbilled && !res.billedNoAnswerUsd
  const rejected = refusal(res)
  return {
    provider,
    label: offer.label,
    model: offer.model,
    state: unresolvedItem ? 'unresolved' : res.issue === 'invalid' ? 'invalid' : 'unavailable',
    ...(rejected && { refusal: rejected }),
    response: null,
    citations: [],
    sources: [],
    followUps: [],
    brands: [],
    mentioned: false,
    cited: false,
    maximumCents: offer.maximumCents,
    chargedCents: unresolvedItem ? null : 0,
    actualUsd: unresolvedItem ? null : (res.billedNoAnswerUsd ?? '0'),
    ...via,
  }
}

// The stored proof of one line of an exploration.
function sentLine(receipt: Record<string, unknown> | null, provider: VisibilityProvider) {
  const items: unknown[] = Array.isArray(receipt?.items) ? receipt.items : []
  return items.find(
    (item): item is Record<string, unknown> =>
      !!item && typeof item === 'object' && 'provider' in item && item.provider === provider,
  )
}

function explorationSummary(results: ExplorationProviderResult[], maximumCents: number) {
  const completed = results.filter((r) => r.state === 'completed')
  const unresolved = results.some((r) => r.state === 'unresolved')
  const finalState = unresolved
    ? 'unresolved'
    : completed.length === results.length
      ? 'completed'
      : completed.length
        ? 'partial'
        : 'failed'
  const totalChargedCents = unresolved
    ? null
    : Math.min(
        maximumCents,
        completed.reduce((sum, item) => sum + (item.chargedCents ?? 0), 0),
      )
  // A subtotal or an unpriced response is not a verified aggregate.
  const actualUsd =
    unresolved || completed.some((r) => r.provider !== 'local' && r.actualUsd === null)
      ? null
      : sumDecimalAmounts(results.map((r) => r.actualUsd ?? '0'))
  return { finalState, totalChargedCents, actualUsd } as const
}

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

  function attachSupplier(supplier?: SupplierSource) {
    if (supplier) registry.setSupplier(supplier)
  }

  // A stopping service waits until the answer of a sent question is stored.
  const measure = (
    ticket: visibilityRuns.Ticket,
    signal: AbortSignal,
    actor?: Principal,
    expiresAt?: number,
  ) => purchasing(db, (purchase) => ask(ticket, signal, purchase, actor, expiresAt))
  async function ask(
    ticket: visibilityRuns.Ticket,
    signal: AbortSignal,
    purchase: Purchase,
    actor?: Principal,
    expiresAt = Infinity,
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
        ticket.profile,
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
            : outcome.issue === 'access'
              ? 'unavailable'
              : outcome.issue,
        confirmedUnbilled: outcome.confirmedUnbilled,
        ...(outcome.receipt ? { receipt: outcome.receipt } : {}),
      }
    }

    const ok = await finish(payload)
    if (!ok && actor) throw new Fault('forbidden')
  }

  async function buildOffers(tx: Tx, s: Scope) {
    const wallet = await visibilityRuns.wallet(tx, s)
    const all = registry.offersForScope(s, wallet?.priceVersion ?? 1)
    // Only what can be bought now is offered. A stored purchase is still found in all.
    return { wallet, all, offers: onSale(all, await visibilityRuns.closedSuppliers(tx, s)) }
  }
  // A run of many questions also asks the apps. account: the one that would send them.
  async function buildRunOffers(tx: Tx, s: Scope, queue: visibilityApp.AppQueue) {
    const { wallet, all: live, offers } = await buildOffers(tx, s)
    const found = registry.appOffers(s, queue, wallet?.priceVersion ?? 1)
    // Without a market service nobody orders them (market-service.ts).
    const apps = found && (await marketServiceState(db, tx)) !== 'missing' ? found : null
    return {
      wallet,
      live,
      offers,
      all: [...live, ...(apps?.offers ?? [])],
      account: apps?.account ?? null,
    }
  }
  // The account whose data this brings. Null when only models answer.
  const senderOf = (s: Scope, providers: readonly VisibilityProvider[], apps: string | null) =>
    providers.some(isAppProvider)
      ? apps
      : providers.some(fromGoogle)
        ? (registry.googleAccount(s)?.hash ?? null)
        : null
  // Before a price is agreed: the service that orders runs, and the app is known to speak the language.
  async function requireApps(
    tx: Tx,
    s: Scope,
    providers: readonly VisibilityProvider[],
    prompts: readonly string[] | null,
  ) {
    const apps = providers.filter(isAppProvider)
    if (!apps.length) return
    await requireMarketService(db, tx)
    const languages = await visibilityApp.languages(tx, s, prompts)
    const silent = apps.find((app) => languages.some((language) => !appSpeaks(app, language)))
    if (silent) throw refused('language_not_offered', silent)
  }
  // Refuses a closed supplier before anything is reserved.
  async function requireSale(
    tx: Tx,
    s: Scope,
    offers: readonly VisibilityOffer[],
    providers: readonly VisibilityProvider[],
    purchase?: string,
    account: string | null = null,
  ) {
    const chosen = offers.filter((o) => providers.includes(o.provider))
    const closed = await visibilityRuns.closedSuppliers(tx, s, account, purchase)
    if (onSale(chosen, closed).length < chosen.length)
      throw new Fault('conflict', { reason: 'sale_closed' })
  }

  async function runExploration(
    actor: Principal,
    site: WorkspaceId,
    input: Extract<VisibilityAction, { action: 'explorer-run' }>,
    signal: AbortSignal,
    purchase: Purchase,
  ) {
    const started = await purchaseCommand('visibility', db, actor, site, async (tx, s) => {
      const { wallet, all } = await buildOffers(tx, s)
      await requireSale(tx, s, all, input.providers, input.request)
      const selectedOffers = prices.confirm(s, input, all)
      const paidOffers = selectedOffers.filter((o) => o.paid)
      const eurPerUsd =
        new Set(paidOffers.map((o) => o.eurPerUsd)).size === 1 ? paidOffers[0]!.eurPerUsd : null
      const outcome = await visibilityRuns.startExploration(tx, s, {
        request: input.request,
        text: input.text,
        brand: input.brand,
        market: input.market,
        language: input.language,
        selection: selectedOffers.map((o) => ({
          provider: o.provider,
          label: o.label,
          model: o.model,
          profile: o.profile,
          maximumCents: o.maximumCents,
          ...(o.payer === 'operator' && { maximumUsd: o.maximumUsd }),
          externalMaximumCents: o.externalMaximumCents,
          eurPerUsd: o.eurPerUsd,
        })),
        maximumCents: input.maximumCents,
        priceVersion: paidOffers.length ? (wallet?.priceVersion ?? 1) : null,
        eurPerUsd,
      })
      if (!outcome) throw new Fault('conflict')
      if (outcome.status === 'conflict') throw new Fault('conflict')
      return { outcome, selectedOffers, eurPerUsd, scope: s }
    })

    let issue: VisibilityState['issue']
    const startedId = started.outcome.status === 'ok' ? started.outcome.id : null
    let latestExploration: Exploration | null = null

    if (started.outcome.status === 'balance' || started.outcome.status === 'limit') {
      issue = started.outcome.status
    } else if (started.outcome.status === 'replay') {
      latestExploration = started.outcome.exploration
    } else if (started.outcome.status === 'ok') {
      const explorationId = started.outcome.id
      // Unsent, the reservation ends on its own and nothing was bought.
      const sent =
        purchase.leave() &&
        (await moduleCommand('visibility', db, actor, site, (tx, s) =>
          visibilityRuns.markExplorationSent(tx, s, explorationId),
        ))
      if (sent) {
        const authorize = async () =>
          !signal.aborted &&
          (await moduleCommand('visibility', db, actor, site, (tx, s) =>
            visibilityRuns.activeExploration(tx, s, explorationId),
          )) &&
          Date.now() < (input.approval?.expiresAt ?? Infinity) &&
          !signal.aborted
        const promptObj = {
          kind: 'prompt' as const,
          text: input.text,
          brand: input.brand,
          market: input.market,
          language: input.language,
          tracked: false,
        }
        const outcomes = await Promise.all(
          started.selectedOffers.map(async (offer) => {
            const subRequestId = deterministicUuid([explorationId, offer.provider])
            try {
              const res = await registry.ask(
                offer.provider,
                promptObj,
                subRequestId,
                authorize,
                started.scope,
                offer.profile,
                input.approval?.expiresAt,
              )
              return { offer, subRequestId, res }
            } catch {
              return {
                offer,
                subRequestId,
                res: {
                  kind: 'failed' as const,
                  issue: 'unavailable' as const,
                  confirmedUnbilled: false,
                },
              }
            }
          }),
        )

        const results = outcomes.map(({ offer, res }) =>
          explorationResult(channel, offer, res, input.brand, started.scope.domain),
        )
        const { finalState, totalChargedCents, actualUsd } = explorationSummary(
          results,
          input.maximumCents,
        )
        const receipt = {
          explorationId,
          request: input.request,
          items: outcomes.map(({ offer, subRequestId, res }) => ({
            ...res.receipt,
            provider: offer.provider,
            subRequestId,
            status:
              res.kind === 'completed'
                ? 'completed'
                : res.confirmedUnbilled || res.billedNoAnswerUsd
                  ? 'failed'
                  : 'unresolved',
          })),
        }

        await purchaseCommand('visibility', db, actor, site, (tx, s) =>
          visibilityRuns.finishExploration(
            tx,
            s,
            explorationId,
            finalState,
            results,
            totalChargedCents,
            actualUsd,
            receipt,
          ),
        )
        if (finalState === 'unresolved') issue = 'unresolved'
      }
    }

    return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
      const { offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.explorerStatus(tx, s)
      if (!state) return undefined
      const exploration =
        latestExploration ?? state.explorations?.find((row) => row.id === startedId) ?? null
      return {
        ...state,
        offer: offers[0] ?? null,
        offers,
        exploration,
        ...(issue && { issue }),
      }
    })
  }

  async function reconcileExplorer(
    actor: Principal,
    site: WorkspaceId,
    id: DocumentId,
    signal: AbortSignal,
  ) {
    const snapshot = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
      const row = await visibilityRuns.explorationReceipt(tx, s, id)
      if (!row) return null
      return { row, scope: s, offers: registry.offersForScope(s, row.exploration.priceVersion) }
    })
    if (!snapshot) return
    const { row, scope, offers } = snapshot
    const { exploration: e } = row
    const prompt = {
      kind: 'prompt' as const,
      text: e.text,
      brand: e.brand,
      market: e.market,
      language: e.language,
      tracked: false,
    }
    for (const [index, line] of e.results.entries()) {
      if (line.state !== 'unresolved') continue
      const selected = row.selection.find((s) => s.provider === line.provider)
      // The profile binds payer, model, quoted cap and exchange rate per line.
      const offer = offers.find(
        (o) =>
          o.provider === line.provider &&
          o.profile === selected?.profile &&
          o.maximumCents === line.maximumCents &&
          (selected.externalMaximumCents === undefined ||
            o.externalMaximumCents === selected.externalMaximumCents) &&
          (selected.eurPerUsd === undefined || o.eurPerUsd === selected.eurPerUsd),
      )
      if (signal.aborted) return
      if (!offer) continue
      const subRequestId = deterministicUuid([e.id, line.provider])
      const result = await registry.reconcile(
        line.provider,
        prompt,
        subRequestId,
        row.sentAt,
        async () =>
          !signal.aborted &&
          (await moduleCommand('visibility', db, actor, site, async (tx, s) => {
            const current = await visibilityRuns.explorationReceipt(tx, s, id)
            return (
              !signal.aborted &&
              current?.exploration.results[index]?.state === 'unresolved' &&
              current.exploration.results[index]?.provider === line.provider
            )
          })),
        scope,
        offer.profile,
        sentLine(row.receipt, line.provider),
      )
      if (!result || result === 'pending' || (result.kind === 'failed' && !result.confirmedUnbilled))
        continue
      // Commit each recovered line before the next network call. Keep the
      // shared wallet hold until all providers have a definitive outcome.
      await purchaseCommand('visibility', db, actor, site, async (tx, s) => {
        const current = await visibilityRuns.explorationReceipt(tx, s, id)
        const previous = current?.exploration.results[index]
        if (!current || previous?.provider !== line.provider || previous.state !== 'unresolved') return
        const results = current.exploration.results.with(
          index,
          explorationResult(channel, offer, result, e.brand, scope.domain),
        )
        const prior: unknown[] = Array.isArray(current.receipt?.items) ? current.receipt.items : []
        const items = results.map(({ provider, state }, i) => {
          if (i === index) return { ...result.receipt, provider, subRequestId, status: result.kind }
          return (
            prior.find(
              (item) =>
                item && typeof item === 'object' && 'provider' in item && item.provider === provider,
            ) ?? {
              provider,
              subRequestId: deterministicUuid([e.id, provider]),
              status: state,
            }
          )
        })
        const { finalState, totalChargedCents, actualUsd } = explorationSummary(results, e.maximumCents)
        return visibilityRuns.reconcileExploration(
          tx,
          s,
          e.id,
          finalState,
          results,
          totalChargedCents,
          actualUsd,
          { ...current.receipt, explorationId: e.id, items },
        )
      })
    }
  }

  // One purchase for all questions. It returns at once, runDue sends the questions.
  async function runBatch(
    actor: Principal,
    site: WorkspaceId,
    input: Extract<VisibilityAction, { action: 'run-batch' }>,
  ) {
    const started = await purchaseCommand('visibility', db, actor, site, async (tx, s) => {
      const { wallet, all, account } = await buildRunOffers(tx, s, 'priority')
      const chosen = prices.confirm(s, input, all)
      const terms = visibilityTerms(all, input.providers, wallet?.priceVersion ?? 1, channel)
      if (!terms) throw new Fault('conflict')
      const cents = input.maximumCents + (input.approval?.externalMaximumCents ?? 0)
      if (chosen.some((o) => o.paid) && !cents) throw new Fault('conflict')
      const result = await visibilityRuns.startBatch(
        tx,
        s,
        input.request,
        input.prompts,
        terms,
        cents,
        senderOf(s, input.providers, account),
      )
      // A repeated request finds its run whatever the service does. A new one is rolled back here.
      if (result === 'ok') {
        const prompts = input.prompts.map((p) => p.prompt)
        await requireApps(tx, s, input.providers, prompts)
      }
      if (result === 'conflict') throw new Fault('conflict')
      if (result === 'closed') throw new Fault('conflict', { reason: 'sale_closed' })
      return result
    })
    const issue = started === 'balance' || started === 'limit' ? started : undefined
    return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
      const { all, offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.status(tx, s, input.prompts[0]!.prompt, all)
      if (!state) return undefined
      return { ...state, offer: offers[0] ?? null, offers, ...(issue && { issue }) }
    })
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
        return { ...state, offer: offers[0] ?? null, offers }
      })
    }

    if (input.action === 'quote' || input.action === 'explorer-quote') {
      return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
        const order = input.action === 'quote' ? input.target : input
        const many = order.action === 'run-batch'
        const run = many ? await buildRunOffers(tx, s, 'priority') : null
        const { wallet, all, offers } = run ?? (await buildOffers(tx, s))
        const first =
          order.action === 'run-batch' ? order.prompts[0] : 'prompt' in order ? order : undefined
        const state = first
          ? await visibilityRuns.status(tx, s, first.prompt, run?.live ?? all)
          : await visibilityRuns.explorerStatus(tx, s)
        if (!state || !wallet) return undefined
        if (order.action === 'schedule' ? !state.canManage : !state.canBuy) throw new Fault('forbidden')
        if (first && state.version !== first.version) throw new Fault('conflict')
        const providers = 'providers' in order ? order.providers : [order.provider]
        await requireSale(tx, s, all, providers, undefined, run?.account)
        if (order.action === 'run-batch') {
          const prompts = order.prompts.map((p) => p.prompt)
          await requireApps(tx, s, providers, prompts)
        }
        // requireSale refused what is closed. The other offers of the answer never contain the apps.
        const quote = await prices.quote(s, order, run ? all : offers, wallet, (lines, quantity) =>
          registry.available(tx, lines, quantity),
        )
        const base = { ...state, offer: offers[0] ?? null, offers }
        if (order.action !== 'explorer-quote') return { ...base, quote }
        const { text, brand, market, language } = order
        return { ...base, explorationQuote: { ...quote, text, brand, market, language } }
      })
    }

    if (input.action === 'explorer-run') {
      return purchasing(db, (purchase) => runExploration(actor, site, input, signal, purchase))
    }

    if (input.action === 'explorer-save') {
      let issue: VisibilityState['issue']
      await moduleCommand('visibility', db, actor, site, async (tx, s) => {
        const res = await visibilityRuns.saveExploration(
          tx,
          s,
          input.explorationId,
          DocumentId.parse(randomUUID()),
          input.title,
          input.tracked,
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
          exploration: state.explorations?.[0] ?? null,
          ...(issue && { issue }),
        }
      })
    }

    if (input.action === 'run-batch') {
      return runBatch(actor, site, input)
    }

    if (input.action === 'reconcile') {
      if (input.explorationId) await reconcileExplorer(actor, site, input.explorationId, signal)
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
          ? await visibilityRuns.status(tx, s, promptId, all)
          : await visibilityRuns.explorerStatus(tx, s)
        if (!state) return undefined
        return { ...state, offer: offers[0] ?? null, offers }
      })
    }

    let issue: VisibilityState['issue']
    if (input.action !== 'status') {
      const ticket = await purchaseCommand('visibility', db, actor, site, async (tx, s) => {
        const { all: offers } = await buildOffers(tx, s)
        if (input.action === 'pause') {
          const status = await visibilityRuns.status(tx, s, input.prompt, offers)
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
      const state = await visibilityRuns.status(tx, s, input.prompt, all)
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
      visibilityRuns.claim(tx, offers, undefined, registry.googleAccount()?.hash),
    )
    // A plan moved to its next date for a reason that its owner cannot see or
    // solve. A low balance and a reached limit are ordinary and stay quiet.
    if (ticket === 'conflict' || ticket === 'quota')
      logEvent('warn', 'visibility.plan_deferred', { code: ticket })
    if (ticket && typeof ticket !== 'string') await measure(ticket, signal)
  }

  const batches = visibilityBatches(db, registry, measure)

  // The price of the scope of a schedule. The caller already holds the module. agreeing: the member
  // saves it now, for these questions or all tracked ones (null).
  const scheduleTerms: VisibilityLookup = async (tx, s, providers, agreeing) => {
    const { wallet, all, account } = await buildRunOffers(tx, s, 'standard')
    const { closed } = await visibilityRuns.overview(tx, s, account)
    const open = sellable(all, closed).offers
    const terms = visibilityTerms(open, providers, wallet?.priceVersion ?? 1, channel)
    if (!terms) return null
    if (agreeing) await requireApps(tx, s, providers, agreeing.prompts)
    const sender = senderOf(s, providers, account)
    return { terms, account: sender, needs: needsOf(providers, sender) }
  }

  // One run for a program. The preview asks for its price and the purchase asks again. The caller
  // holds the module.
  async function priceRun(
    tx: Tx,
    s: Scope,
    questions: readonly { prompt: DocumentId; version: number }[],
    providers: readonly VisibilityProvider[],
  ) {
    const { wallet, all, account } = await buildRunOffers(tx, s, 'priority')
    const chosen = all.filter((o) => providers.includes(o.provider))
    if (!wallet || !all.length) throw new Fault('not_configured')
    const missing = providers.find((provider) => !chosen.some((o) => o.provider === provider))
    if (missing) throw refused('not_offered', missing)
    await requireSale(tx, s, all, providers, undefined, account)
    await requireApps(
      tx,
      s,
      providers,
      questions.map(({ prompt }) => prompt),
    )
    const terms = visibilityTerms(all, providers, wallet.priceVersion, channel)
    // One run has one payer.
    if (!terms) throw refused('several_payers')
    const sender = senderOf(s, providers, account)
    return {
      ...{ terms, account: sender },
      lines: terms.lines.flatMap(({ provider, estimatedMicros }) => {
        const offer = chosen.find((o) => o.provider === provider)
        if (!offer) return []
        const { paid, maximumUsd, eurPerUsd, validUntil } = offer
        const payer = paid ? paidThrough(offer) : null
        const { usual } = unitPrices(offer, channel)
        return { ...{ provider, payer, usual, estimatedMicros }, maximumUsd, eurPerUsd, validUntil }
      }),
      // What the limits still allow. Null: there are none.
      roomCents: wallet.limitRemainingCents,
      cents: visibilityRunCents(terms.lines, questions.length).advised + answerRounding(chosen),
      fits: await registry.available(tx, chosen, questions.length),
      needs: needsOf(providers, sender),
    }
  }
  async function startRun(tx: Tx, s: Scope, request: string, { questions, terms, cents }: QuestionRun) {
    const providers = terms.lines.map(({ provider }) => provider)
    // Whatever was offered in the preview and is not anymore changes the price.
    const now = await priceRun(tx, s, questions, providers).catch((error: unknown) => {
      throw error instanceof Fault && error.code === 'invalid_request' ? new Fault('conflict') : error
    })
    if (now.cents !== cents || !isDeepStrictEqual(now.terms, terms)) throw new Fault('conflict')
    const { account } = now
    const result = await visibilityRuns.startBatch(tx, s, request, questions, terms, cents, account)
    if (result === 'conflict') throw new Fault('conflict')
    if (result === 'closed') throw new Fault('conflict', { reason: 'sale_closed' })
    if (result === 'limit' || result === 'balance') throw new Fault('limit_reached')
  }

  // Everything the page about the schedule needs in one answer.
  function schedulePage(actor: Principal, site: WorkspaceId) {
    return moduleQuery('visibility', db, actor, site, VisibilitySchedulePage, async (tx, s) => {
      const { wallet, all, account } = await buildRunOffers(tx, s, 'standard')
      const { closed, ...overview } = await visibilityRuns.overview(tx, s, account)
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
    for (const offer of registry.offersForScope()) {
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
