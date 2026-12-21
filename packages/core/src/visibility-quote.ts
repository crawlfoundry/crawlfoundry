import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type {
  VisibilityAction,
  VisibilityOffer,
  VisibilityQuote,
  VisibilityTarget,
  VisibilityWallet,
} from '@crawlfoundry/contracts/visibility'
import type { Scope } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { sumDecimalAmounts } from './providers/visibility-models.ts'

type Preview = VisibilityTarget | Extract<VisibilityAction, { action: 'explorer-quote' }>
type Purchase = Extract<VisibilityAction, { confirmed: true }>

function target(input: Purchase): Preview {
  const { action } = input
  if (action === 'explorer-run') {
    const { text, brand, market, language, providers } = input
    return { action: 'explorer-quote', text, brand, market, language, providers }
  }
  if (action === 'run-batch') return { action, prompts: input.prompts, providers: input.providers }
  const { prompt, version, provider = 'local' } = input
  if (action === 'run') return { action, prompt, version, provider }
  return {
    action,
    prompt,
    version,
    provider,
    previous: input.previous,
    days: input.days,
    runs: input.runs,
  }
}

function selection(order: Preview, offers: readonly VisibilityOffer[]) {
  const providers = 'providers' in order ? order.providers : [order.provider]
  if (new Set(providers).size !== providers.length) throw new Fault('invalid_request')
  if ('prompts' in order && new Set(order.prompts.map((p) => p.prompt)).size !== order.prompts.length)
    throw new Fault('invalid_request')
  const lines = providers.map((provider) => {
    const offer = offers.find((o) => o.provider === provider)
    if (!offer) throw new Fault('conflict')
    return offer
  })
  const quantity = 'prompts' in order ? order.prompts.length : 'runs' in order ? order.runs : 1
  return {
    quantity,
    lines,
    totalMaximumCents: quantity * lines.reduce((sum, o) => sum + o.maximumCents, 0),
    externalMaximumCents: quantity * lines.reduce((sum, o) => sum + (o.externalMaximumCents ?? 0), 0),
  }
}

// Authority, prices, scope and exact selection are immutable. Balance and
// remaining limits are live checks, repeated at reservation and never trusted
// from the browser. The request id also fences retries in the database.
export function visibilityQuotes(key: Buffer) {
  function sign(
    s: Scope,
    order: Preview,
    cost: ReturnType<typeof selection>,
    request: string,
    expiresAt: number,
  ) {
    const authority = [s.actor, s.binding, s.org, s.site, s.customer, s.stamp]
    return createHmac('sha256', key)
      .update(JSON.stringify([authority, order, cost, request, expiresAt]))
      .digest()
  }

  async function quote(
    s: Scope,
    order: Preview,
    offers: readonly VisibilityOffer[],
    wallet: VisibilityWallet,
    available: (lines: VisibilityOffer[], quantity: number) => Promise<boolean>,
  ): Promise<VisibilityQuote> {
    const cost = selection(order, offers)
    const { lines, quantity, totalMaximumCents, externalMaximumCents } = cost
    const paid = lines.filter((o) => o.paid)
    const request = randomUUID()
    const now = Date.now()
    const expiresAt = Math.min(now + 300_000, ...paid.map((o) => o.validUntil ?? Infinity))
    if (expiresAt <= now) throw new Fault('conflict')
    const signature = sign(s, order, cost, request, expiresAt).toString('hex')
    const total = (field: 'estimatedUsd' | 'maximumUsd') =>
      paid.length
        ? sumDecimalAmounts(paid.flatMap((o) => Array.from({ length: quantity }, () => o[field]!)))
        : null
    const { availableCents, dailyRemainingCents } = wallet
    return {
      approval: { request, expiresAt, externalMaximumCents, signature },
      lines,
      quantity,
      totalMaximumCents,
      totalEstimatedUsd: total('estimatedUsd'),
      totalMaximumUsd: total('maximumUsd'),
      eurPerUsd: new Set(paid.map((o) => o.eurPerUsd)).size === 1 ? paid[0]!.eurPerUsd : null,
      priceVersion: paid.length ? wallet.priceVersion : null,
      availableCents,
      dailyRemainingCents,
      affordable:
        availableCents >= totalMaximumCents &&
        (dailyRemainingCents === null || dailyRemainingCents >= totalMaximumCents) &&
        (await available(lines, quantity)),
    }
  }

  function confirm(s: Scope, input: Purchase, offers: readonly VisibilityOffer[]) {
    const order = target(input)
    const cost = selection(order, offers)
    const { lines, totalMaximumCents, externalMaximumCents } = cost
    const profiles = 'profiles' in input ? input.profiles : [input.profile]
    const quantity = input.action === 'schedule' ? input.runs : 1
    if (
      profiles.length !== lines.length ||
      lines.some((o, i) => profiles[i] !== o.profile) ||
      input.maximumCents * quantity !== totalMaximumCents
    )
      throw new Fault('conflict')
    const paid = lines.find((o) => o.paid)
    if (!paid) return lines
    const proof = input.approval
    if (
      !proof ||
      proof.expiresAt <= Date.now() ||
      ('request' in input && input.request !== proof.request) ||
      input.priceVersion !== paid.priceVersion ||
      proof.externalMaximumCents !== externalMaximumCents ||
      !timingSafeEqual(
        Buffer.from(proof.signature, 'hex'),
        sign(s, order, cost, proof.request, proof.expiresAt),
      )
    )
      throw new Fault('conflict')
    return lines
  }
  return { quote, confirm }
}
