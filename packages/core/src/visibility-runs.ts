import { createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { belongsTo, DocumentId } from '@crawlfoundry/contracts/documents'
import {
  answersPerRunLimit,
  mentions,
  VisibilityAction,
  VisibilityState,
  type Exploration,
  type ExplorationProviderResult,
  type VisibilityOffer,
} from '@crawlfoundry/contracts/visibility'
import {
  visibilityRuns,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { visibilityQuotes } from './visibility-quote.ts'
import { extractBrands, type ProviderOutcome } from './providers/visibility-normalize.ts'
import { googleAnswerText } from './providers/visibility-dataforseo.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import type { SupplierSource } from './providers/market-supplier.ts'
import {
  createVisibilityRegistry,
  sumDecimalAmounts,
  usdToActualCents,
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

function deterministicUuid(parts: readonly string[]) {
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
  offer: VisibilityOffer,
  res: ProviderOutcome,
  brand: string,
  domain: string,
): ExplorationProviderResult {
  if (res.kind === 'completed') {
    const chargedCents = usdToActualCents(res.actualUsd, offer.eurPerUsd, offer.maximumCents)
    const cited = res.citations.some((url) => belongsTo(new URL(url).hostname, domain))
    const mentioned = mentions(res.response, brand)
    return {
      provider: offer.provider,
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
    }
  }
  const unresolvedItem = !res.confirmedUnbilled && !res.billedNoAnswerUsd
  const rejected = refusal(res)
  return {
    provider: offer.provider,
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
  }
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
  const registry = createVisibilityRegistry(config, initialSupplier)
  const prices = visibilityQuotes(
    Buffer.from(hkdfSync('sha256', sourceKey, '', 'crawl-foundry/visibility-quote/v1', 32)),
  )

  function attachSupplier(supplier?: SupplierSource) {
    if (supplier) registry.setSupplier(supplier)
  }

  async function measure(
    ticket: visibilityRuns.Ticket,
    signal: AbortSignal,
    actor?: Principal,
    expiresAt = Infinity,
  ) {
    if (!registry.hasAny()) throw new Fault('forbidden')
    const execute = <T>(run: (tx: Tx) => Promise<T>) =>
      actor ? moduleCommand('visibility', db, actor, ticket.workspaceId, run) : db.entry(run)
    const sent = await execute((tx) => visibilityRuns.markSent(tx, ticket.id, ticket.profile))
    if (!sent) {
      await execute((tx) =>
        visibilityRuns.finish(tx, ticket.id, ticket.profile, {
          issue: 'revoked',
          confirmedUnbilled: true,
        }),
      )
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
      const chargedCents = usdToActualCents(outcome.actualUsd, ticket.eurPerUsd, ticket.maximumCents)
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

    const ok = await execute((tx) => visibilityRuns.finish(tx, ticket.id, ticket.profile, payload))
    if (!ok && actor) throw new Fault('forbidden')
  }

  async function buildOffers(tx: Tx, s: Scope) {
    const wallet = await visibilityRuns.wallet(tx, s)
    const priceVersion = wallet?.priceVersion ?? 1
    return { wallet, offers: registry.offersForScope(s, priceVersion) }
  }

  async function runExploration(
    actor: Principal,
    site: WorkspaceId,
    input: Extract<VisibilityAction, { action: 'explorer-run' }>,
    signal: AbortSignal,
  ) {
    const started = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
      const { wallet, offers } = await buildOffers(tx, s)
      const selectedOffers = prices.confirm(s, input, offers)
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
      const sent = await moduleCommand('visibility', db, actor, site, (tx, s) =>
        visibilityRuns.markExplorationSent(tx, s, explorationId),
      )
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
          explorationResult(offer, res, input.brand, started.scope.domain),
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

        await moduleCommand('visibility', db, actor, site, (tx, s) =>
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
      )
      if (!result || result === 'pending' || (result.kind === 'failed' && !result.confirmedUnbilled))
        continue
      // Commit each recovered line before the next network call. Keep the
      // shared wallet hold until all providers have a definitive outcome.
      await moduleCommand('visibility', db, actor, site, async (tx, s) => {
        const current = await visibilityRuns.explorationReceipt(tx, s, id)
        const previous = current?.exploration.results[index]
        if (!current || previous?.provider !== line.provider || previous.state !== 'unresolved') return
        const results = current.exploration.results.with(
          index,
          explorationResult(offer, result, e.brand, scope.domain),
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

  async function runBatch(
    actor: Principal,
    site: WorkspaceId,
    input: Extract<VisibilityAction, { action: 'run-batch' }>,
    signal: AbortSignal,
  ) {
    if (input.prompts.length * input.providers.length > answersPerRunLimit) {
      throw new Fault('limit_reached')
    }
    const { selectedOffers } = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
      const { offers } = await buildOffers(tx, s)
      const chosen = prices.confirm(s, input, offers)
      const base = await visibilityRuns.status(tx, s, input.prompts[0]!.prompt, offers)
      if (!base) throw new Fault('not_found')
      return { selectedOffers: chosen }
    })

    let issue: VisibilityState['issue']
    for (const target of input.prompts) {
      for (const offer of selectedOffers) {
        if (signal.aborted) break
        const reqId = deterministicUuid([input.request, target.prompt, offer.provider])
        const claimed = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
          const { offers } = await buildOffers(tx, s)
          if (
            Date.now() >= (input.approval?.expiresAt ?? Infinity) ||
            !offers.some((o) => o.profile === offer.profile && o.priceVersion === offer.priceVersion)
          )
            throw new Fault('conflict')
          return visibilityRuns.claim(tx, offers, {
            scope: s,
            input: {
              action: 'run',
              prompt: target.prompt,
              version: target.version,
              provider: offer.provider,
              profile: offer.profile,
              maximumCents: offer.maximumCents,
              priceVersion: offer.priceVersion,
              confirmed: true,
              request: reqId,
            },
            offer,
          })
        })
        if (!claimed || claimed === 'conflict') throw new Fault('conflict')
        if (claimed === 'balance' || claimed === 'limit' || claimed === 'quota' || claimed === 'busy') {
          issue = claimed
          break
        }
        if (typeof claimed !== 'string') {
          await measure(claimed, signal, actor, input.approval?.expiresAt)
        }
      }
      if (issue) break
    }

    return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
      const { offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.status(tx, s, input.prompts[0]!.prompt, offers)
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
        const { wallet, offers } = await buildOffers(tx, s)
        const order = input.action === 'quote' ? input.target : input
        const first =
          order.action === 'run-batch' ? order.prompts[0] : 'prompt' in order ? order : undefined
        const state = first
          ? await visibilityRuns.status(tx, s, first.prompt, offers)
          : await visibilityRuns.explorerStatus(tx, s)
        if (!state || !wallet) return undefined
        if (!state.canManage) throw new Fault('forbidden')
        if (first && state.version !== first.version) throw new Fault('conflict')
        const quote = await prices.quote(s, order, offers, wallet, (lines, quantity) =>
          registry.available(tx, lines, quantity),
        )
        const base = { ...state, offer: offers[0] ?? null, offers }
        if (order.action !== 'explorer-quote') return { ...base, quote }
        const { text, brand, market, language } = order
        return { ...base, explorationQuote: { ...quote, text, brand, market, language } }
      })
    }

    if (input.action === 'explorer-run') {
      return runExploration(actor, site, input, signal)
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
      return runBatch(actor, site, input, signal)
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
          )
          if (
            outcome &&
            outcome !== 'pending' &&
            (outcome.kind === 'completed' || outcome.confirmedUnbilled)
          ) {
            await moduleCommand('visibility', db, actor, site, (tx, s) => {
              if (outcome.kind === 'completed') {
                return visibilityRuns.reconcile(tx, s, row.id, {
                  status: 'completed',
                  response: outcome.response,
                  citations: outcome.citations,
                  sources: outcome.sources,
                  followUps: outcome.followUps,
                  chargedCents: usdToActualCents(outcome.actualUsd, row.eurPerUsd, row.maximumCents),
                  actualUsd: outcome.actualUsd,
                  receipt: outcome.receipt,
                })
              }
              return visibilityRuns.reconcile(tx, s, row.id, {
                status: 'failed',
                ...(outcome.receipt ? { receipt: outcome.receipt } : {}),
              })
            })
          }
        }
      }
      const promptId = input.prompt
      return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
        const { offers } = await buildOffers(tx, s)
        const state = promptId
          ? await visibilityRuns.status(tx, s, promptId, offers)
          : await visibilityRuns.explorerStatus(tx, s)
        if (!state) return undefined
        return { ...state, offer: offers[0] ?? null, offers }
      })
    }

    let issue: VisibilityState['issue']
    if (input.action !== 'status') {
      const ticket = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
        const { offers } = await buildOffers(tx, s)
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

        const [matchedOffer] = prices.confirm(s, input, offers)
        if (!matchedOffer) throw new Fault('conflict')
        if (input.action === 'run') {
          const claimed = await visibilityRuns.claim(tx, offers, {
            scope: s,
            input,
            offer: matchedOffer,
          })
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
      const { offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.status(tx, s, input.prompt, offers)
      if (!state) return undefined
      return { ...state, offer: offers[0] ?? null, offers, ...(issue && { issue }) }
    })
  }

  async function runDue(signal: AbortSignal) {
    if (signal.aborted) return
    await db.entry(visibilityRuns.recover)
    if (!registry.hasScheduledCapable() || signal.aborted) return
    const versions = await db.entry((tx) => visibilityRuns.duePriceVersions(tx))
    const uniqueVersions = [...new Set([1, ...versions])]
    const offers = uniqueVersions.flatMap((pv) => registry.offersForScope(undefined, pv))
    const ticket = await db.entry((tx) => visibilityRuns.claim(tx, offers))
    if (ticket && typeof ticket !== 'string') await measure(ticket, signal)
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

  return { change, runDue, attachSupplier, configure: registry.configure, schedulePrices }
}
export type VisibilityService = ReturnType<typeof visibilityService>
