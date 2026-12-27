import type { TextSize } from './text-request.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  currentText,
  quoteText,
  type Consent,
  type TextAccess,
  type TextQuote,
} from './connect-texts.ts'
import { RelayUnavailable } from './connect-relay/client.ts'
import type { ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import { Cents } from '@crawlfoundry/contracts/access'
import {
  agentModels,
  company,
  providerSettings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { decimal, units } from './amount.ts'
import { maximumRequestUsd, pickModel, type PickedModel } from './agent-model-catalog.ts'
import { channelOf, saleOf } from './agent-model-catalog-service.ts'
import type { InstallationProfile } from './provider-settings.ts'
import {
  estimateTokens,
  operatorCents,
  platformGateway,
  platformProvider,
  usageUsd,
  type ChatOutcome,
  type ChatRequest,
} from './providers/agent-models.ts'
import type { Transport } from './providers/provider-http.ts'
import { limitCode } from './spending.ts'
import { channelCents, purchaseCharge } from './wallet-purchase.ts'

// One call of a cheap model that returns a short text: the text about a company
// (company-brief.ts) and the answer to a review (review-answers.ts). It is reserved and
// settled like every other purchase. A self-hosted installation pays its own provider
// account. In the Cloud the balance pays the price of the channel, and only for a usable text.

export type TextHub = { refresh(): Promise<unknown>; profile(): InstallationProfile }
export type TextDeps = { hub: TextHub; send?: Transport | undefined; connect?: TextAccess }
// Two amounts: what the payer confirms and what the operator's account pays.
export type TextOffer = {
  connect?: TextQuote
  picked: PickedModel
  maximumCents: number
  supplierCents: number
  balance: 'enough' | 'short' | null
}
// setup: no account or no model. limit: a limit of the organization, the client, the website or
// the person. account: the operator's account takes no order now. closed: nothing is sold here.
export type NoText = 'setup' | 'limit' | 'account' | 'closed'
export type TextResult = 'ready' | 'little' | 'failed'
export { requestSize, fitting, plain, type TextSize } from './text-request.ts'

export function textCharge(
  channel: 'cloud' | 'selfhost' | 'connect',
  rate: string | null | undefined,
  usd: string | null,
  terms: Pick<TextOffer, 'supplierCents' | 'maximumCents'>,
) {
  if (usd === null || !rate) return null
  const supplierCents = operatorCents(usd, rate)
  if (supplierCents > terms.supplierCents) return null
  const maximumCents = Cents.parse(terms.maximumCents)
  const chargedCents =
    channel === 'cloud'
      ? purchaseCharge({ channel, eurPerUsd: rate, maximumCents }, usd).chargedCents
      : supplierCents
  return { usd, supplierCents, chargedCents }
}

// The most a call or a group of calls of this size can cost.
export function textPrice(
  channel: ReturnType<typeof channelOf>,
  price: PickedModel['price'],
  rate: string,
  size: TextSize,
) {
  const unit = maximumRequestUsd(price, estimateTokens(size.chars), size.tokens)
  const usd = size.groups ? decimal(units(unit) * BigInt(size.groups)) : unit
  const supplierCents = Math.max(1, operatorCents(usd, rate))
  return {
    supplierCents,
    maximumCents: channel === 'cloud' ? channelCents(channel, usd, rate) : supplierCents,
  }
}

export function modelTexts(db: Database, { hub, send, connect }: TextDeps, size: TextSize) {
  const channel = channelOf(db)
  const gateway = platformGateway(() => hub.profile(), send)
  // A second click waits for the same call instead of ordering another one.
  const running = new Map<string, Promise<unknown>>()

  async function prepare(
    actor: Principal,
    site: WorkspaceId,
    selection?: ModelSelection | null,
    review?: string,
    accepted?: Consent,
  ) {
    if (!connect || channel !== 'selfhost' || actor.kind !== 'session') {
      if (accepted?.connect) throw new Fault('conflict')
      return undefined
    }
    try {
      return await quoteText(db, connect, actor, site, size, selection, review, accepted)
    } catch (error) {
      if (!(error instanceof RelayUnavailable)) throw error
      if (accepted) throw new Fault('unavailable')
      return null
    }
  }

  // Model, highest price and every limit. The caller checks the rights.
  async function offer(
    tx: Tx,
    s: Scope,
    source: company.TextSource,
    // Without one the models the organization chose for its agents.
    selection: ModelSelection | undefined,
    rate: string | null,
    quote?: TextQuote | null,
  ): Promise<TextOffer | NoText> {
    if (quote === null) return 'closed'
    if (quote) return currentText(tx, s, source, quote)
    if (channel === 'connect') return 'closed'
    const entry = hub.profile().ai.openrouter
    if (!rate || !entry || !gateway.eurPerUsd?.()) return 'setup'
    const desk =
      source === 'analysis'
        ? await agentModels.knowledgeDesk(tx, s.site)
        : await agentModels.view(tx, s.org)
    if (!desk) return 'setup'
    const picked = pickModel({
      catalog: desk.catalog,
      sale: saleOf(desk, rate, channel),
      selection: selection ?? desk.selection,
      role: 'watcher',
    })
    if (typeof picked === 'string') return 'setup'
    if (source === 'analysis' && picked.price.route?.storage === 'kept') return 'setup'
    const { supplierCents, maximumCents } = textPrice(channel, picked.price, rate, size)
    const room = await company.briefRoom(tx, s, maximumCents, source)
    if (room === 'channel') return 'closed'
    if (room === 'limit') return 'limit'
    const binding = providerSettings.priceBinding(entry)
    if (!(await providerSettings.available('openrouter', supplierCents, binding, tx))) return 'account'
    const balance = channel === 'cloud' ? (room === 'ok' ? 'enough' : 'short') : null
    return { picked, maximumCents, supplierCents, balance }
  }

  // Checked again next to the reservation. The transaction of the caller ends before the call.
  async function reserve(
    tx: Tx,
    s: Scope,
    order: Pick<company.BriefOrder, 'ref' | 'automatic' | 'source' | 'review'> & {
      quote?: TextQuote | null | undefined
      destination?: { note: string; language: string }
      selection?: ModelSelection
      // What the person saw.
      agreedCents: number
      rate: string | null
    },
  ) {
    const { selection, agreedCents, rate, quote, destination, ...rest } = order
    const terms = await offer(tx, s, order.source, selection, rate, quote)
    const entry = hub.profile().ai.openrouter
    if (typeof terms === 'string' || terms.maximumCents > agreedCents) throw new Fault('conflict')
    const { maximumCents, supplierCents } = terms
    if (quote && (order.automatic || maximumCents !== agreedCents || terms.balance === 'short'))
      throw new Fault('conflict')
    const binding = quote
      ? {
          channel: 'connect',
          grantId: quote.link.grantId,
          priceVersion: quote.link.priceVersion,
          usd: quote.usd,
          rules: quote.link.rules,
          revision: quote.link.revision,
          expiresAt: quote.preview.expiresAt,
          priceHash: quote.picked.hash,
          model: quote.picked.price.model,
          ...destination,
        }
      : entry && providerSettings.priceBinding(entry)
    if (!binding) throw new Fault('conflict')
    const status = await company.orderBrief(tx, s, { ...rest, maximumCents, supplierCents, binding })
    if (status === 'limit') throw new Fault(await limitCode(tx, maximumCents))
    if (status === 'balance') throw new Fault('limit_reached')
    if (status === 'busy') throw new Fault('rate_limited', { retryAfter: 3600 })
    if (status === 'channel' || status === 'account') throw new Fault('unavailable')
    return { ...terms, status }
  }

  // The rights and the account are checked once more right before the request leaves. usd is null
  // without a reliable amount.
  async function ask(
    ref: string,
    { picked }: TextOffer,
    request: (model: string) => ChatRequest,
  ): Promise<{ outcome: ChatOutcome; usd: string | null }> {
    const { price } = picked
    const opened = gateway.open({ provider: platformProvider, model: price.model, price })
    const outcome: ChatOutcome = opened
      ? await opened.client
          .chat(request(price.model), () => company.briefCurrent(db, ref))
          .catch(() => ({ ok: false, confirmedUnbilled: false }))
      : { ok: false, confirmedUnbilled: true }
    if (!outcome.ok) return { outcome, usd: outcome.confirmedUnbilled ? '0' : null }
    return { outcome, usd: opened && outcome.usage ? usageUsd(opened.price, outcome.usage) : null }
  }

  // An amount above the reservation is no reliable one. answer: stored with the settlement.
  async function settle(
    ref: string,
    status: TextResult,
    usd: string | null,
    terms: TextOffer,
    answer?: string | null,
  ) {
    const close = (paid: Parameters<typeof company.settleBrief>[3]) =>
      company.settleBrief(db, ref, status, paid, answer)
    const rate = gateway.eurPerUsd?.()
    return close(textCharge(channel, rate, usd, terms))
  }

  return {
    ...{ channel, prepare, offer, reserve, ask, settle },
    // The caller has to check the rights first.
    once<T>(ref: string, work: () => Promise<T>): Promise<T> {
      const open = running.get(ref) as Promise<T> | undefined
      if (open) return open
      const started = work().finally(() => running.delete(ref))
      running.set(ref, started)
      return started
    },
  }
}
