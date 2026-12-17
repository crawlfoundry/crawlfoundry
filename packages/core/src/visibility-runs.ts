import { createHash, randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  answersPerRunLimit,
  ExplorationQuote,
  mentions,
  VisibilityAction,
  VisibilityState,
  type Exploration,
  type ExplorationProviderResult,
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
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import type { SupplierSource } from './providers/market-supplier.ts'
import {
  createVisibilityRegistry,
  sumDecimalAmounts,
  usdToActualCents,
  type VisibilityConfig,
} from './providers/visibility.ts'

function deterministicUuid(parts: readonly string[]) {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest()
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function matchOffer(
  offers: readonly VisibilityOffer[],
  input: {
    provider?: VisibilityProvider | undefined
    profile: string
    maximumCents: number
    priceVersion?: number | null | undefined
  },
): VisibilityOffer | undefined {
  const candidates = input.provider
    ? offers.filter((o) => o.provider === input.provider)
    : offers.filter((o) => o.profile === input.profile)
  const offer = candidates.find((o) => o.profile === input.profile)
  if (!offer) return undefined
  if (offer.maximumCents !== input.maximumCents) return undefined
  if (
    offer.paid &&
    input.priceVersion !== undefined &&
    input.priceVersion !== null &&
    offer.priceVersion !== input.priceVersion
  ) {
    return undefined
  }
  return offer
}

export function visibilityService(
  db: Database,
  config?: VisibilityConfig,
  initialSupplier?: SupplierSource,
) {
  const registry = createVisibilityRegistry(config, initialSupplier)

  function attachSupplier(supplier?: SupplierSource) {
    if (supplier) registry.setSupplier(supplier)
  }

  async function measure(ticket: visibilityRuns.Ticket, signal: AbortSignal, actor?: Principal) {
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
      !signal.aborted

    let outcome: Awaited<ReturnType<typeof registry.ask>>
    try {
      outcome = await registry.ask(ticket.provider, ticket.input, ticket.id, active, {
        site: ticket.workspaceId,
        org: ticket.organizationId,
        customer: ticket.customerId,
      })
    } catch {
      outcome = { kind: 'failed', issue: 'unavailable', confirmedUnbilled: false }
    }

    let payload: visibilityRuns.Outcome
    if (signal.aborted) {
      payload = {
        issue: 'interrupted',
        confirmedUnbilled: false,
        ...(outcome.kind === 'failed' && outcome.receipt ? { receipt: outcome.receipt } : {}),
      }
    } else if (outcome.kind === 'completed') {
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
        issue: outcome.issue === 'access' ? 'unavailable' : outcome.issue,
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

  function buildExplorationQuote(
    input: Extract<VisibilityAction, { action: 'explorer-quote' }>,
    offers: readonly VisibilityOffer[],
    wallet: NonNullable<Awaited<ReturnType<typeof visibilityRuns.wallet>>>,
  ) {
    const selectedProviders = [...new Set(input.providers)]
    const selectedOffers = selectedProviders.map((provider) => {
      const offer = offers.find((o) => o.provider === provider)
      if (!offer) throw new Fault('conflict')
      return offer
    })
    const paidOffers = selectedOffers.filter((o) => o.paid)
    const totalMaximumCents = selectedOffers.reduce((sum, o) => sum + o.maximumCents, 0)
    const estList = paidOffers.flatMap((o) => (o.estimatedUsd ? [o.estimatedUsd] : []))
    const maxList = paidOffers.flatMap((o) => (o.maximumUsd ? [o.maximumUsd] : []))
    const eurPerUsd = paidOffers[0]?.eurPerUsd ?? null
    const pv = paidOffers.length ? wallet.priceVersion : null
    const dailyRemaining = wallet.dailyRemainingCents
    const affordable =
      totalMaximumCents === 0 ||
      (wallet.availableCents >= totalMaximumCents &&
        (dailyRemaining === null || dailyRemaining >= totalMaximumCents))

    return ExplorationQuote.parse({
      text: input.text,
      brand: input.brand,
      market: input.market,
      language: input.language,
      lines: selectedOffers.map((o) => ({
        provider: o.provider,
        label: o.label,
        model: o.model,
        profile: o.profile,
        webSearch: o.webSearch,
        paid: o.paid,
        estimatedUsd: o.estimatedUsd,
        maximumUsd: o.maximumUsd,
        maximumCents: o.maximumCents,
        unitFeeUsd: o.unitFeeUsd,
      })),
      totalMaximumCents,
      totalEstimatedUsd: estList.length ? sumDecimalAmounts(estList) : null,
      totalMaximumUsd: maxList.length ? sumDecimalAmounts(maxList) : null,
      eurPerUsd,
      priceVersion: pv,
      availableCents: wallet.availableCents,
      dailyRemainingCents: dailyRemaining,
      affordable,
    })
  }

  async function runExploration(
    actor: Principal,
    site: WorkspaceId,
    input: Extract<VisibilityAction, { action: 'explorer-run' }>,
    signal: AbortSignal,
  ) {
    const started = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
      const { wallet, offers } = await buildOffers(tx, s)
      const selectedOffers = input.providers.map((provider, idx) => {
        const offer = offers.find((o) => o.provider === provider)
        if (!offer || offer.profile !== input.profiles[idx]) throw new Fault('conflict')
        return offer
      })
      if (new Set(selectedOffers.map((o) => o.provider)).size !== selectedOffers.length) {
        throw new Fault('invalid_request')
      }
      const totalMax = selectedOffers.reduce((sum, o) => sum + o.maximumCents, 0)
      if (totalMax !== input.maximumCents) throw new Fault('conflict')
      const paidOffers = selectedOffers.filter((o) => o.paid)
      if (
        paidOffers.length > 0 &&
        input.priceVersion !== undefined &&
        input.priceVersion !== null &&
        wallet?.priceVersion !== input.priceVersion
      ) {
        throw new Fault('conflict')
      }
      const eurPerUsd = paidOffers[0]?.eurPerUsd ?? null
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
        })),
        maximumCents: totalMax,
        priceVersion: paidOffers.length ? (wallet?.priceVersion ?? 1) : null,
        eurPerUsd,
      })
      if (!outcome) throw new Fault('conflict')
      if (outcome.status === 'conflict') throw new Fault('conflict')
      return { outcome, selectedOffers, eurPerUsd, scope: s }
    })

    let issue: VisibilityState['issue']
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
        const authorize = () => Promise.resolve(!signal.aborted)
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

        const hasAmbiguous =
          signal.aborted || outcomes.some((o) => o.res.kind === 'failed' && !o.res.confirmedUnbilled)
        const results: ExplorationProviderResult[] = outcomes.map(({ offer, res }) => {
          if (res.kind === 'completed') {
            const chargedCents = usdToActualCents(res.actualUsd, offer.eurPerUsd, offer.maximumCents)
            const cited = res.citations.length > 0
            const mentioned = mentions(res.response, input.brand)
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
          const unresolvedItem = signal.aborted || !res.confirmedUnbilled
          return {
            provider: offer.provider,
            label: offer.label,
            model: offer.model,
            state: unresolvedItem ? 'unresolved' : res.issue === 'invalid' ? 'invalid' : 'unavailable',
            response: null,
            citations: [],
            sources: [],
            followUps: [],
            brands: [],
            mentioned: false,
            cited: false,
            maximumCents: offer.maximumCents,
            chargedCents: unresolvedItem ? null : 0,
            actualUsd: unresolvedItem ? null : '0',
          }
        })

        const completedCount = results.filter((r) => r.state === 'completed').length
        const finalState = hasAmbiguous
          ? ('unresolved' as const)
          : completedCount === results.length
            ? ('completed' as const)
            : completedCount > 0
              ? ('partial' as const)
              : ('failed' as const)

        const totalChargedCents = hasAmbiguous
          ? null
          : Math.min(
              input.maximumCents,
              results.reduce((acc, r) => acc + (r.chargedCents ?? 0), 0),
            )
        const actualUsdValues = outcomes.flatMap((o) =>
          o.res.kind === 'completed' && o.res.actualUsd ? [o.res.actualUsd] : [],
        )
        const actualUsd = actualUsdValues.length
          ? sumDecimalAmounts(actualUsdValues)
          : hasAmbiguous
            ? null
            : '0'
        const receipt = {
          explorationId,
          request: input.request,
          items: outcomes.map(({ offer, subRequestId, res }) =>
            res.kind === 'completed'
              ? { provider: offer.provider, subRequestId, status: 'completed', ...res.receipt }
              : {
                  provider: offer.provider,
                  subRequestId,
                  status: res.confirmedUnbilled ? 'failed' : 'unresolved',
                  ...(res.receipt ?? {}),
                },
          ),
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
        if (hasAmbiguous) issue = 'unresolved'
      }
    }

    return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
      const { offers } = await buildOffers(tx, s)
      const state = await visibilityRuns.explorerStatus(tx, s)
      if (!state) return undefined
      const exploration = latestExploration ?? state.explorations?.[0] ?? null
      return {
        ...state,
        offer: offers[0] ?? null,
        offers,
        exploration,
        ...(issue && { issue }),
      }
    })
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
      const { wallet, offers } = await buildOffers(tx, s)
      const chosen = input.providers.map((provider, idx) => {
        const offer = offers.find((o) => o.provider === provider)
        if (!offer || offer.profile !== input.profiles[idx]) throw new Fault('conflict')
        return offer
      })
      if (new Set(chosen.map((o) => o.provider)).size !== chosen.length) {
        throw new Fault('invalid_request')
      }
      const perPromptMax = chosen.reduce((sum, o) => sum + o.maximumCents, 0)
      if (perPromptMax * input.prompts.length !== input.maximumCents) throw new Fault('conflict')
      const paid = chosen.some((o) => o.paid)
      if (
        paid &&
        input.priceVersion !== undefined &&
        input.priceVersion !== null &&
        wallet?.priceVersion !== input.priceVersion
      ) {
        throw new Fault('conflict')
      }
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
        if (claimed === 'balance' || claimed === 'limit' || claimed === 'quota') {
          issue = claimed
          break
        }
        if (claimed && typeof claimed !== 'string') {
          await measure(claimed, signal, actor)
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
      return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
        const { offers } = await buildOffers(tx, s)
        const state = await visibilityRuns.explorerStatus(tx, s)
        if (!state) return undefined
        return { ...state, offer: offers[0] ?? null, offers }
      })
    }

    if (input.action === 'explorer-quote') {
      return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
        const { wallet, offers } = await buildOffers(tx, s)
        const state = await visibilityRuns.explorerStatus(tx, s)
        if (!state || !wallet) return undefined
        const explorationQuote = buildExplorationQuote(input, offers, wallet)
        return { ...state, offer: offers[0] ?? null, offers, explorationQuote }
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
      return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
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
      if (input.runId) {
        const row = await moduleCommand('visibility', db, actor, site, (tx, s) =>
          visibilityRuns.readReceipt(tx, s, input.runId!),
        )
        if (row && row.failure === 'unresolved' && row.sentAt && row.input) {
          const outcome = await registry.reconcile(
            row.provider,
            row.input,
            row.id,
            row.sentAt,
            () => Promise.resolve(!signal.aborted),
            {
              site: row.workspaceId,
              org: row.organizationId,
              customer: row.customerId,
            },
          )
          if (outcome && outcome !== 'pending') {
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
      return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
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

        const matchedOffer = matchOffer(offers, input)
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
        await measure(ticket, signal, actor)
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
    if (!registry.hasScheduledCapable() || signal.aborted) return
    const versions = await db.entry((tx) => visibilityRuns.duePriceVersions(tx))
    const uniqueVersions = [...new Set([1, ...versions])]
    const offers = uniqueVersions.flatMap((pv) => registry.offersForScope(undefined, pv))
    const ticket = await db.entry((tx) => visibilityRuns.claim(tx, offers))
    if (ticket && typeof ticket !== 'string') await measure(ticket, signal)
  }

  return { change, runDue, attachSupplier, configure: registry.configure }
}
export type VisibilityService = ReturnType<typeof visibilityService>
