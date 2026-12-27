import { isDeepStrictEqual } from 'node:util'
import type { QuestionRun } from '@crawlfoundry/contracts/agent/ai-visibility'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  answerRounding,
  visibilityRunCents,
  type VisibilityAction,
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
import { moduleQuery, purchaseCommand } from './modules.ts'
import { explorerReply } from './visibility-exploration.ts'
import type { Registry, VisibilityOffers } from './visibility-offers.ts'
import { draftsOf, saveMeasuredQuestions } from './visibility-questions.ts'
import type { visibilityQuotes } from './visibility-quote.ts'
import { needsOf, paidThrough, refused, unitPrices, visibilityTerms } from './visibility-terms.ts'
import type { PurchaseChannel } from './wallet-purchase.ts'

// Not enough money or room. Thrown, so that new questions of the order are not stored either.
class Unpaid extends Error {
  readonly issue: 'balance' | 'limit'
  constructor(issue: 'balance' | 'limit') {
    super(issue)
    this.issue = issue
  }
}

// The purchase of one run with many questions, by a person or a program.
export function visibilityRunOrders(
  db: Database,
  channel: PurchaseChannel,
  registry: Registry,
  prices: ReturnType<typeof visibilityQuotes>,
  { buildOffers, buildRunOffers, senderOf, requireApps, requireSale }: VisibilityOffers,
) {
  // One purchase for all questions. It returns at once, runDue sends the questions.
  async function runBatch(
    actor: Principal,
    site: WorkspaceId,
    input: Extract<VisibilityAction, { action: 'run-batch' }>,
  ) {
    const started = await purchaseCommand('visibility', db, actor, site, async (tx, s) => {
      // A repeated request finds its run first, whatever became of the price or the questions since.
      const known = await visibilityRuns.batchKnown(tx, s, input.request)
      if (known === 'conflict') throw new Fault('conflict')
      if (known) return known
      const { wallet, all, account } = await buildRunOffers(tx, s, 'priority')
      if (prices.exceeds(input, all)) return 'price_changed'
      const chosen = prices.confirm(s, input, all)
      const terms = visibilityTerms(all, input.providers, wallet?.priceVersion ?? 1, channel)
      if (!terms) throw new Fault('conflict')
      const cents = input.maximumCents + (input.approval?.externalMaximumCents ?? 0)
      if (chosen.some((o) => o.paid) && !cents) throw new Fault('conflict')
      const versions = await saveMeasuredQuestions(tx, s, draftsOf(input.prompts))
      const refs = input.prompts.map((entry) => ({
        prompt: entry.prompt,
        version: 'version' in entry ? entry.version : versions.get(entry.prompt)!,
      }))
      const result = await visibilityRuns.startBatch(
        tx,
        s,
        input.request,
        refs,
        terms,
        cents,
        senderOf(s, input.providers, account),
      )
      // Checked with the stored questions. A refusal rolls everything back.
      if (result === 'ok')
        await requireApps(
          tx,
          s,
          input.providers,
          refs.map((p) => p.prompt),
        )
      if (result === 'conflict') throw new Fault('conflict')
      if (result === 'closed') throw new Fault('conflict', { reason: 'sale_closed' })
      if (result === 'balance' || result === 'limit') throw new Unpaid(result)
      return result
    }).catch((error: unknown) => {
      if (error instanceof Unpaid) return error.issue
      throw error
    })
    if (started === 'price_changed') return null
    const issue = started === 'balance' || started === 'limit' ? started : undefined
    return moduleQuery('visibility', db, actor, site, explorerReply, async (tx, s) => {
      const { all, offers } = await buildOffers(tx, s)
      // A new question that was not stored, or one deleted since, has no state of its own.
      const state =
        (await visibilityRuns.status(tx, s, input.prompts[0]!.prompt, registry.planOffers(all))) ??
        (await visibilityRuns.explorerStatus(tx, s))
      if (!state) return undefined
      return { ...state, offer: offers[0] ?? null, offers, ...(issue && { issue }) }
    })
  }

  // One run for a program. The preview asks for its price and the purchase asks again. The caller
  // holds the module.
  async function priceRun(
    tx: Tx,
    s: Scope,
    questions: readonly { prompt: DocumentId; version: number }[],
    providers: readonly VisibilityProvider[],
    languages: string[] = [],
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
      languages,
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
    if (now.cents > cents)
      throw new Fault('conflict', { reason: 'preview_outdated', newMaximumCents: now.cents })
    if (now.cents !== cents || !isDeepStrictEqual(now.terms, terms)) throw new Fault('conflict')
    const { account } = now
    const result = await visibilityRuns.startBatch(tx, s, request, questions, terms, cents, account)
    if (result === 'conflict') throw new Fault('conflict')
    if (result === 'closed') throw new Fault('conflict', { reason: 'sale_closed' })
    if (result === 'limit' || result === 'balance') throw new Fault('limit_reached')
  }

  return { runBatch, priceRun, startRun }
}
