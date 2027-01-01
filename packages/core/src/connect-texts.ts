import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import type { TextConsent, TextPreview } from '@crawlfoundry/contracts/connect-installation'
import type { LinkStatus, PartReply } from '@crawlfoundry/contracts/connect-link'
import {
  company,
  connectInstallation as store,
  spendLimits,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { maximumRequestUsd, pickModel, type PickedModel } from './agent-model-catalog.ts'
import { decimal, units } from './amount.ts'
import type { ConnectService } from './connect-installation.ts'
import { RelayUnavailable, type linkClient } from './connect-relay/client.ts'
import { fitTextBody, textInputTokens } from './connect-relay/texts.ts'
import { Fault } from './fault.ts'
import type { TextSize } from './model-texts.ts'
import { moduleQuery } from './modules.ts'
import { platformDesk } from './platform-catalog.ts'
import { untilStop } from './purchase-stop.ts'

type Client = ReturnType<typeof linkClient>
type Link = NonNullable<Awaited<ReturnType<typeof company.textLink>>>
export type TextAccess = Pick<ConnectService, 'textClient' | 'textProof'>
export type TextQuote = {
  link: Link
  preview: TextPreview
  hiddenBudget: boolean
  picked: PickedModel
  usd: string
  groups?: { rate: string; totals: number[]; quantity?: number }
  client: Client
}
export type Consent = { request: string; connect?: TextConsent | undefined }

function textBudget(link: Link, status: LinkStatus) {
  return Math.max(
    0,
    Math.min(
      link.availableCents,
      status.stopped ? 0 : (status.availableCents ?? 0),
      status.sellableCents ?? Infinity,
      (status.monthlyLimit ?? Infinity) - status.monthCents,
    ),
  )
}

function offersText(status: LinkStatus) {
  return (
    status.state === 'active' &&
    status.products.some((p) => p.product === 'text' && p.supplier === 'openrouter' && !p.blocked)
  )
}

// One signed ceiling per selection, never a sum of rounded parts.
async function textCeilings(
  client: Client,
  usd: string,
  size: TextSize,
  link: Link,
  stop: AbortSignal,
  accepted?: Consent,
) {
  const amounts = Array.from({ length: size.groups ?? 1 }, (_, i) => decimal(units(usd) * BigInt(i + 1)))
  // Old relays quote up to 50 prices but refuse knowledge part 11.
  const extended = amounts.length > 10
  const price = await untilStop(client.price(amounts, stop, extended ? 50 : undefined), stop, null)
  if (!price) return null
  if (!('maximumCents' in price) || price.priceVersion !== link.priceVersion) {
    if (accepted) throw new Fault('conflict')
    return null
  }
  return extended && price.knowledgeParts !== 50 ? null : price
}

type QuoteSize = TextSize & { questions?: boolean; comparison?: boolean }

function textOrigin(size: QuoteSize, review?: string) {
  if (size.comparison) return 'comparison'
  if (size.questions || review) return 'review'
  return size.groups ? 'analysis' : 'stored'
}

// Network calls take place outside the website transaction.
export async function quoteText(
  db: Database,
  access: TextAccess,
  actor: Principal,
  site: WorkspaceId,
  size: QuoteSize,
  selection?: ModelSelection | null,
  review?: string,
  accepted?: Consent,
): Promise<TextQuote | undefined | null> {
  const origin = textOrigin(size, review)
  const context = await moduleQuery(
    origin === 'comparison' ? 'content' : origin === 'review' ? 'keywords' : 'knowledge',
    db,
    actor,
    site,
    z.custom<{ link: Link | null; org: string; buyer: string; hiddenBudget: boolean }>(),
    async (tx, s) => {
      const link = await company.textLink(tx, s, origin)
      const room = link ? await spendLimits.purchase(tx, s, 0) : null
      return { link, org: s.org, buyer: s.actor, hiddenBudget: room?.limit?.remainingCents === null }
    },
  )
  const { link, org, buyer } = context
  if (!link) {
    if (accepted?.connect) throw new Fault('conflict')
    return undefined
  }
  if (accepted && !accepted.connect) throw new Fault('conflict')
  const client = await access.textClient(link.grantId)
  if (!client) return null
  const stop = AbortSignal.timeout(8_000)
  const status = await untilStop(client.status(false, stop), stop, null)
  if (!status) return null
  if (!offersText(status)) {
    if (accepted) throw new Fault('conflict')
    return null
  }
  const catalog = await untilStop(
    size.questions ? client.questionModel(stop) : client.agentModels(stop),
    stop,
    null,
  )
  if (!catalog) return null
  const desk = platformDesk(link, catalog)
  const input = textInputTokens(size)
  const models = catalog.models.filter(
    (m) =>
      (link.selection.policy === 'auto' || link.selection.models.includes(m.model)) &&
      m.storage.kind === 'none' &&
      m.price.route?.storage === 'none' &&
      m.contextTokens >= input + size.tokens,
  )
  const picked = pickModel({
    catalog: { ...desk.catalog, models },
    selection: selection ?? link.selection,
    role: 'watcher',
    sale: { channel: 'connect', rules: link.rules, eurPerUsd: catalog.eurPerUsd },
  })
  if (typeof picked === 'string') return null
  const usd = maximumRequestUsd(picked.price, input, size.tokens)
  const price = await textCeilings(client, usd, size, link, stop, accepted)
  if (!price) return null
  const unitCents = price.maximumCents[0]
  if (!unitCents || unitCents > 100) return null
  const request = accepted?.request ?? randomUUID()
  const until = Math.min(price.expiresAt, link.validUntil)
  const expiresAt = accepted?.connect?.expiresAt ?? until
  const proof = access.textProof([
    request,
    buyer,
    org,
    site,
    review ?? null,
    link.grantId,
    link.payer,
    link.priceVersion,
    picked.hash,
    usd,
    unitCents,
    expiresAt,
  ])
  if (expiresAt <= Date.now() || expiresAt > until || (accepted && accepted.connect?.proof !== proof))
    throw new Fault('conflict')
  const remaining = textBudget(link, status)
  const { hiddenBudget } = context
  const preview: TextPreview = {
    request,
    proof,
    expiresAt,
    payer: link.payer,
    currency: 'EUR',
    quantity: 1,
    unitCents,
    feesCents: 0,
    reused: 0,
    availableCents: hiddenBudget && !size.groups ? (remaining >= unitCents ? unitCents : 0) : remaining,
  }
  const quote = { link, preview, client, picked, usd, hiddenBudget }
  if (!size.groups) return quote
  const tariff = status.tariff
  if (!tariff || tariff.priceVersion !== link.priceVersion || price.maximumCents.length !== size.groups)
    return null
  return { ...quote, groups: { rate: tariff.eurPerUsd, totals: price.maximumCents } }
}

export async function currentText(tx: Tx, s: Scope, source: company.TextSource, quote: TextQuote) {
  const now = await company.textLink(tx, s, source)
  const { link, preview, groups } = quote
  const maximumCents =
    source === 'analysis' || source === 'comparison'
      ? groups?.totals[(groups.quantity ?? 0) - 1]
      : preview.unitCents
  if (
    !maximumCents ||
    !now ||
    now.grantId !== link.grantId ||
    now.payer !== link.payer ||
    now.priceVersion !== link.priceVersion ||
    now.revision !== link.revision ||
    now.rules.revision !== link.rules.revision ||
    preview.expiresAt <= Date.now()
  )
    throw new Fault('conflict')
  return {
    picked: quote.picked,
    maximumCents,
    supplierCents: maximumCents,
    balance:
      Math.min(now.availableCents, preview.availableCents) >= maximumCents
        ? ('enough' as const)
        : ('short' as const),
    connect: quote,
  }
}

const lines = z.array(z.string().min(1).max(1800)).min(1).max(3)
const answer = z.string().min(1).max(4096)

// A restart enters here with fetch only. A committed result skips straight to close.
export async function collectText(
  db: Database,
  client: Client,
  operation: string,
  kind: 'brief' | 'review' | 'saved',
  first?: PartReply,
) {
  let text: string | string[] | null = null
  let reason: 'model_price' | undefined
  if (kind !== 'saved') {
    const fetch = () => client.part({ action: 'fetch', operation, part: 1 })
    let reply = first ?? (await fetch())
    const until = Date.now() + 100_000
    while (first && reply.state === 'pending' && Date.now() < until) {
      await delay(500)
      reply = await fetch()
    }
    if (reply.state === 'pending') return undefined
    if (reply.state === 'refused' && !first && !['unknown', 'closed'].includes(reply.reason))
      return undefined
    if (reply.state === 'failed' && reply.free) reason = reply.reason
    if (reply.state === 'answered')
      text = (kind === 'brief' ? lines : answer).parse(JSON.parse(reply.answer))
    const saved = await store.saveText(db, operation, text, reason)
    if (!saved) return undefined
    if (saved === 'failed') text = null
  }
  const receipt = await client.close(operation)
  if (receipt.state === 'refused') {
    if (receipt.reason !== 'unknown') return undefined
    await store.settleText(db, operation, null, 0, 'failed')
  } else if (receipt.state !== 'pending') {
    await store.settleText(db, operation, receipt.saleId, receipt.chargedCents, receipt.state)
  } else return undefined
  const free = receipt.state === 'refused' || receipt.chargedCents === 0
  return { text, free, reason: free ? reason : undefined }
}

export async function buyText(
  db: Database,
  actor: Principal,
  operation: string,
  quote: TextQuote,
  kind: 'brief' | 'review',
  language: string,
  data: unknown,
) {
  const { client, link, preview, picked, usd } = quote
  const path = kind === 'brief' ? 'text/brief' : 'text/review'
  const body = fitTextBody(path, { language, data, model: picked.price.model, priceHash: picked.hash })
  try {
    if (!body) return await collectText(db, client, operation, kind, { state: 'failed' })
    const open = await client.open({
      operation,
      product: 'text',
      supplier: 'openrouter',
      usd,
      maximumCents: preview.unitCents,
      priceVersion: link.priceVersion,
    })
    const reply =
      open.state === 'open' && (await company.textCurrent(db, actor, operation))
        ? await client.sendText(operation, path, body)
        : { state: 'failed' as const }
    return await collectText(db, client, operation, kind, reply)
  } catch (error) {
    if (error instanceof RelayUnavailable) {
      if (kind === 'brief') return undefined
      throw new Fault('unavailable')
    }
    throw error
  }
}
