import { priceRefresh } from './agent-model-refresh.ts'
import { z } from 'zod'
import { personal, type AiWay } from '@crawlfoundry/contracts/ai-payer'
import { aiPayer, personalText, textOffer, type PlanOffer, type PlanOrder } from './ai-payer.ts'
import type { PlanService } from './chatgpt-link.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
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
  account,
  chatgpt,
  agentModels,
  answerLab,
  company,
  competitorStudy,
  providerSettings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { requireAi } from './ai-display.ts'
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

// Interactive texts can use a personal plan. Only paid orders enter the ledger.

export type TextHub = { refresh(): Promise<unknown>; profile(): InstallationProfile }
export type TextDeps = {
  hub: TextHub
  send?: Transport | undefined
  connect?: TextAccess
  plan?: PlanService | undefined
}
// Two amounts: what the payer confirms and what the operator's account pays.
export type TextOffer = {
  connect?: TextQuote
  picked: PickedModel
  maximumCents: number
  supplierCents: number
  balance: 'enough' | 'short' | null
}
type TextOrder = Pick<company.BriefOrder, 'ref' | 'automatic' | 'source' | 'review'> & {
  quote?: TextQuote | null | undefined
  destination?: { note: string; language: string }
  selection?: ModelSelection
  agreedCents: number
  rate: string | null
}
export type PersonalOffer =
  | PlanOffer
  | (TextOffer & {
      way: 'wallet' | 'own_key' | 'connect'
      planStamp?: never
      google?: never
    })
// setup: no account or no model. limit: a limit of the organization, the client, the website or
// the person. account: the operator's account takes no order now. closed: nothing is sold here.
export type NoText = 'setup' | 'limit' | 'account' | 'closed'
export type TextResult = 'ready' | 'little' | 'failed' | 'model_price'
export function textResult(outcome: ChatOutcome, usable: boolean): TextResult {
  if (outcome.ok) return usable ? 'ready' : 'little'
  return outcome.confirmedUnbilled && outcome.reason === 'model_price' ? outcome.reason : 'failed'
}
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

// Without a reliable promise of the operator some texts never leave.
function storageRefusal(
  source: company.TextSource,
  { entry, price }: PickedModel,
): 'closed' | 'setup' | undefined {
  const route = price.route?.storage
  if (source === 'answer_lab' && (entry.storage.kind !== 'none' || (route && route !== 'none')))
    return 'closed'
  if (source === 'comparison' && (entry.storage.kind === 'kept' || route === 'kept')) return 'closed'
  if ((source === 'analysis' || source === 'study') && route === 'kept') return 'setup'
  return undefined
}

export function modelTexts(db: Database, { hub, send, connect, plan }: TextDeps, size: TextSize) {
  const channel = channelOf(db)
  const gateway = platformGateway(() => hub.profile(), send, priceRefresh(db.entry, send))
  // A second click waits for the same call instead of ordering another one.
  const running = new Map<string, Promise<unknown>>()

  async function prepare(
    actor: Principal,
    site: WorkspaceId,
    selection?: ModelSelection | null,
    review?: string,
    accepted?: Consent,
  ) {
    if (!size.groups && actor.kind === 'session' && channel === 'selfhost') {
      await hub.refresh()
      const chosen = await moduleQuery(
        review ? 'keywords' : 'knowledge',
        db,
        actor,
        site,
        z.string(),
        async (tx, s) => (await payer(tx, s)).way,
      )
      if (chosen !== 'connect') {
        if (accepted?.connect) throw new Fault('conflict')
        return undefined
      }
    }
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
    // The search lab measures answers. Every other text is written for the person who asks.
    if (source !== 'answer_lab' && (await account.aiHidden(tx))) return 'closed'
    if (source === 'answer_lab' && (channel !== 'selfhost' || quote)) return 'closed'
    if (
      source === 'study' &&
      (channel !== 'selfhost' || quote || (await competitorStudy.textStep(tx, s, 'check', {})) !== true)
    )
      return 'closed'
    if (quote === null) return 'closed'
    if (quote) return currentText(tx, s, source, quote)
    if (channel === 'connect') return 'closed'
    const entry = hub.profile().ai.openrouter
    if (!rate || !entry || !gateway.eurPerUsd?.()) return 'setup'
    const desk =
      source === 'comparison'
        ? await agentModels.comparisonDesk(tx, s.site)
        : source === 'answer_lab'
          ? await answerLab.models(tx, s)
          : source === 'study'
            ? await competitorStudy.desk(tx, s)
            : source === 'analysis'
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
    const kept = storageRefusal(source, picked)
    if (kept) return kept
    const { supplierCents, maximumCents } = textPrice(channel, picked.price, rate, size)
    const room = await company.briefRoom(tx, s, maximumCents, source)
    if (room === 'channel') return 'closed'
    if (room === 'limit') return 'limit'
    const binding = providerSettings.priceBinding(entry)
    if (!(await providerSettings.available('openrouter', supplierCents, binding, tx))) return 'account'
    const balance = channel === 'cloud' ? (room === 'ok' ? 'enough' : 'short') : null
    return { picked, maximumCents, supplierCents, balance }
  }

  function payer(tx: Tx, s: Scope, wallet = false) {
    return aiPayer(tx, s, 'text', {
      wallet,
      cloud: channel === 'cloud',
      ownKey: channel === 'selfhost' && !!hub.profile().ai.openrouter,
      connect:
        !!connect &&
        (channel === 'selfhost' || ('comparison' in size && db.serviceMode === 'connect-local')),
    })
  }

  async function personalOffer(
    tx: Tx,
    s: Scope,
    source: company.TextSource,
    selection: ModelSelection | undefined,
    rate: string | null,
    quote?: TextQuote | null,
    payWith?: 'wallet',
  ): Promise<PersonalOffer | NoText> {
    if (payWith && channel !== 'cloud') return 'closed'
    // Who turned AI off still compares pages, by their words.
    if (source === 'comparison' && (await account.aiHidden(tx))) return 'closed'
    const chosen = await payer(tx, s, payWith === 'wallet')
    if (!chosen.ready) return chosen.reason === 'setup' ? 'setup' : 'closed'
    if (personal(chosen.way))
      return quote ? 'closed' : textOffer(tx, s, chosen.way, source, plan, selection)
    if (chosen.way !== 'wallet' && chosen.way !== 'own_key' && chosen.way !== 'connect') return 'closed'
    if (chosen.way === 'connect' && quote === undefined) return 'setup'
    if ((chosen.way === 'connect') !== !!quote) return 'closed'
    const paid = await offer(tx, s, source, selection, rate, quote)
    return typeof paid === 'string' ? paid : { ...paid, way: chosen.way }
  }

  async function orderText(
    tx: Tx,
    s: Scope,
    actor: Principal,
    accepted: {
      payWith?: 'wallet' | undefined
      way?: AiWay | undefined
      planStamp?: string | undefined
    },
    order: TextOrder,
  ) {
    if (actor.kind !== 'session' || actor.subject !== s.actor) throw new Fault('forbidden')
    if (order.source !== 'answer_lab') await requireAi(tx)
    const terms = await personalOffer(
      tx,
      s,
      order.source,
      order.selection,
      order.rate,
      order.quote,
      accepted.payWith,
    )
    if (typeof terms === 'string' || (accepted.way && accepted.way !== terms.way))
      throw new Fault('conflict')
    if (!('planId' in terms)) {
      if (accepted.planStamp || (accepted.payWith && (terms.way !== 'wallet' || order.automatic)))
        throw new Fault('conflict')
      if (accepted.payWith) await chatgpt.walletText(tx, order.ref)
      return reservePaid(tx, s, order, terms)
    }
    if (
      order.automatic ||
      order.agreedCents !== 0 ||
      accepted.way !== terms.way ||
      accepted.planStamp !== terms.planStamp
    )
      throw new Fault('conflict')
    const status = await company.orderBrief(tx, s, {
      ...order,
      maximumCents: 0,
      supplierCents: 0,
      binding: { channel: terms.way, planId: terms.planId, model: terms.model },
    })
    if (status !== 'ok' && status !== 'known' && status !== 'open') throw new Fault('conflict')
    const personal: PlanOrder = {
      ...terms,
      actor,
      site: s.site,
      feature:
        order.source === 'comparison' ? 'content' : order.source === 'review' ? 'keywords' : 'knowledge',
    }
    return { ...personal, status }
  }

  // Checked again next to the reservation. The transaction of the caller ends before the call.
  async function reserve(tx: Tx, s: Scope, order: TextOrder) {
    const terms = await offer(tx, s, order.source, order.selection, order.rate, order.quote)
    if (typeof terms === 'string') throw new Fault('conflict')
    return reservePaid(tx, s, order, terms)
  }

  async function reservePaid(tx: Tx, s: Scope, order: TextOrder, terms: TextOffer) {
    const { agreedCents, quote, destination } = order
    const entry = hub.profile().ai.openrouter
    if (terms.maximumCents > agreedCents) throw new Fault('conflict')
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
    const status = await company.orderBrief(tx, s, { ...order, maximumCents, supplierCents, binding })
    if (status === 'limit') throw new Fault(await limitCode(tx, maximumCents))
    if (status === 'balance') throw new Fault('limit_reached')
    if (status === 'busy') throw new Fault('rate_limited', { retryAfter: 3600, reason: 'ai_day' })
    if (status === 'ai_day' || status === 'ai_month')
      throw new Fault('limit_reached', { reason: status })
    if (status === 'channel' || status === 'account') throw new Fault('unavailable')
    return { ...terms, status }
  }

  // The rights and the account are checked once more right before the request leaves. usd is null
  // without a reliable amount.
  async function ask(
    ref: string,
    terms: TextOffer | PlanOrder,
    request: (model: string) => ChatRequest,
  ): Promise<{ outcome: ChatOutcome; usd: string | null }> {
    if ('planId' in terms) return personalText(db, plan, ref, terms, request(terms.model))
    const { price } = terms.picked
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
    terms: TextOffer | PlanOrder,
    answer?: string | null,
  ) {
    if ('planId' in terms)
      return moduleCommand(terms.feature, db, terms.actor, terms.site, (tx, s) =>
        chatgpt.finish(tx, s.site, ref, status, answer),
      )
    const close = (paid: Parameters<typeof company.settleBrief>[3]) =>
      company.settleBrief(db, ref, status, paid, answer)
    const rate = gateway.eurPerUsd?.()
    return close(textCharge(channel, rate, usd, terms))
  }

  return {
    ...{ channel, payer, prepare, offer, reserve, personalOffer, orderText, ask, settle },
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
