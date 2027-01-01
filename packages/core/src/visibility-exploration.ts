import { createHash } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { belongsTo, type DocumentId } from '@crawlfoundry/contracts/documents'
import {
  LiveVisibilityProvider,
  mentions,
  VisibilityState,
  Exploration,
  type SharedExploration,
  type ExplorationProviderResult,
  type VisibilityAction,
  type VisibilityOffer,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import {
  visibilityRuns,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import { googleAnswerText } from './providers/visibility-dataforseo.ts'
import { extractBrands, type ProviderOutcome } from './providers/visibility-normalize.ts'
import { answerCharge, sumDecimalAmounts } from './providers/visibility.ts'
import { answerPrice, paidThrough, unitPrices } from './visibility-terms.ts'
import { purchasing, serviceStop, type Purchase } from './purchase-stop.ts'
import type { Registry, VisibilityOffers } from './visibility-offers.ts'
import type { visibilityQuotes } from './visibility-quote.ts'
import type { PurchaseChannel } from './wallet-purchase.ts'

// Project only authorized replies. Settlement and replay keep their original receipts.
export function displayedExploration<T extends SharedExploration>(exploration: T): T {
  const results = exploration.results.map((result) => {
    if (result.state !== 'completed' || !result.response) return result
    const google = result.provider === 'google_ai_overview' || result.provider === 'google_ai_mode'
    const response = google ? googleAnswerText(result.response) : result.response
    return { ...result, response, brands: extractBrands(response, exploration.brand) }
  })
  return { ...exploration, results }
}

export const explorerReply = VisibilityState.transform<VisibilityState>((state) => ({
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
  if (res.issue === 'balance' || res.issue === 'provider_limit') return res.issue
  if (res.issue === 'access' && res.receipt?.httpStatus) return 'access'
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

// One question to several assistants, bought and answered while the person waits.
export function visibilityExplorer(
  db: Database,
  channel: PurchaseChannel,
  registry: Registry,
  prices: ReturnType<typeof visibilityQuotes>,
  { buildOffers, requireSale }: VisibilityOffers,
) {
  type Order = Extract<VisibilityAction, { action: 'explorer-run' }>
  async function priceExploration(
    tx: Tx,
    s: Scope,
    input: Pick<Order, 'text' | 'brand' | 'market' | 'language' | 'providers'>,
    request?: string,
  ) {
    const { wallet, all, offers } = await buildOffers(tx, s)
    if (!wallet) throw new Fault('not_configured')
    await requireSale(tx, s, all, input.providers)
    const { text, brand, market, language, providers } = input
    const quote = await prices.quote(
      s,
      { action: 'explorer-quote', text, brand, market, language, providers },
      offers,
      wallet,
      (lines, quantity) => registry.available(tx, lines, quantity),
      request,
    )
    const lines = quote.lines.map((offer) => ({
      provider: offer.provider,
      payer: offer.paid ? paidThrough(offer) : null,
      usual: unitPrices(offer, channel).usual,
      estimatedMicros: answerPrice(offer, channel).estimatedMicros,
      maximumUsd: offer.maximumUsd,
      eurPerUsd: offer.eurPerUsd,
      validUntil: offer.validUntil,
      count: 1,
    }))
    return { quote, lines }
  }

  async function reserve(tx: Tx, s: Scope, input: Order) {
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
    return { ...outcome, selectedOffers, scope: s }
  }
  type Started = { id: DocumentId; selectedOffers: VisibilityOffer[]; scope: Scope }

  async function dispatch(
    database: Database,
    actor: Principal,
    input: Order,
    started: Started,
    signal: AbortSignal,
    purchase: Purchase,
  ) {
    const explorationId = started.id
    const { site } = started.scope
    // Unsent, the reservation ends on its own and nothing was bought.
    const sent =
      purchase.leave() &&
      (await moduleCommand('visibility', database, actor, site, (tx, s) =>
        visibilityRuns.markExplorationSent(tx, s, explorationId),
      ))
    if (sent) {
      const authorize = async () =>
        !signal.aborted &&
        (await moduleCommand('visibility', database, actor, site, (tx, s) =>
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

      await purchaseCommand('visibility', database, actor, site, (tx, s) =>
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
      if (finalState === 'unresolved') return 'unresolved' as const
    }
    return undefined
  }

  async function acceptExploration(tx: Tx, s: Scope, actor: Principal, input: Order) {
    const started = await reserve(tx, s, input)
    if (started.status === 'replay') throw new Fault('conflict')
    if (started.status !== 'ok' || !(await registry.available(tx, started.selectedOffers, 1)))
      throw new Fault('limit_reached')
    const send = async (database: Database) => {
      await purchasing(database, (purchase) =>
        dispatch(database, actor, input, started, purchase.stop, purchase),
      )
    }
    return Object.assign(send, { id: started.id })
  }

  async function runExploration(
    actor: Principal,
    site: WorkspaceId,
    input: Order,
    signal: AbortSignal,
    purchase: Purchase,
  ) {
    const started = await purchaseCommand('visibility', db, actor, site, (tx, s) =>
      reserve(tx, s, input),
    )

    let issue: VisibilityState['issue']
    let startedId: DocumentId | undefined

    if (started.status === 'balance' || started.status === 'limit') {
      issue = started.status
    } else if (started.status === 'replay') {
      startedId = started.exploration.id
    } else if (started.status === 'ok') {
      startedId = started.id
      issue = await dispatch(db, actor, input, started, signal, purchase)
    }

    return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
      const { offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.explorerStatus(tx, s)
      if (!state) return undefined
      const exploration = startedId ? await visibilityRuns.explorerItem(tx, s, startedId) : null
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

  async function reconcileOrder(actor: Principal, site: WorkspaceId, id: DocumentId) {
    await reconcileExplorer(actor, site, id, serviceStop(db))
    return moduleQuery('visibility', db, actor, site, Exploration.shape.state, (tx, s) =>
      visibilityRuns.explorationState(tx, s, id),
    )
  }

  return { runExploration, reconcileExplorer, priceExploration, acceptExploration, reconcileOrder }
}
