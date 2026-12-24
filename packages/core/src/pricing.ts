import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import { DecimalAmount as rate } from '@crawlfoundry/contracts/order-money'
import { decimal, scale, units } from './amount.ts'
import { Fault } from './fault.ts'

// All unit prices and fees are in the supplier's major currency unit. A fixed
// fee is a separate line with quantity 1. Never silently round an input rate.
const bps = 10000n
const quantity = z.strictObject({ id: z.string().trim().min(1), quantity: z.int().nonnegative() })
const line = quantity.extend({ quantity: z.int().positive(), unitPrice: rate, unitFee: rate.optional() })
function unique(lines: { id: string }[]) {
  return new Set(lines.map((item) => item.id)).size === lines.length
}
const purchase = z.strictObject({
  currency: z.enum(['EUR', 'USD']),
  eurPerUnit: rate,
  lines: z.array(line).min(1).refine(unique),
})
const basis = purchase.extend({
  channel: z.enum(['cloud', 'connect', 'selfhost']),
  priceVersion: z.int().positive(),
  lines: z
    .array(line.extend({ discountBps: z.int().min(0).max(10000).optional() }))
    .min(1)
    .refine(unique),
})
const confirmation = z.strictObject({
  confirmed: z.literal(true),
  priceVersion: basis.shape.priceVersion,
  maximumCents: Cents,
  capturedCents: Cents,
  delivered: z.array(quantity).refine(unique),
})

export type PurchaseInput = z.input<typeof purchase>
export type PriceInput = z.input<typeof basis>
export type SettlementInput = z.input<typeof confirmation>
export type PriceQuote = ReturnType<typeof quotePrice>
export type PurchaseCost = ReturnType<typeof purchaseCost>
export type PriceSettlement = ReturnType<typeof settlePrice>

function checked<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Fault('invalid_request')
  return parsed.data
}

function calculate(input: Pick<PriceInput, 'currency' | 'eurPerUnit' | 'lines'>) {
  const fx = units(input.eurPerUnit)
  if (fx === 0n || (input.currency === 'EUR' && fx !== scale)) throw new Fault('invalid_request')
  let base = 0n
  let fees = 0n
  let discount = 0n
  for (const item of input.lines) {
    const count = BigInt(item.quantity)
    const price = units(item.unitPrice) * count
    const fee = units(item.unitFee ?? '0') * count
    base += price
    fees += fee
    discount += (price + fee) * BigInt(item.discountBps ?? 0)
  }
  const total = (base + fees) * fx
  return {
    total,
    discount: discount * fx,
    purchase: {
      currency: input.currency,
      eurPerUnit: input.eurPerUnit,
      subtotal: decimal(base, scale),
      fees: decimal(fees, scale),
      total: decimal(base + fees, scale),
      totalEur: decimal(total, scale * scale),
    },
  }
}

// An actual invoice is reconciled independently. It can include failed work,
// exchange-rate changes or overruns, none of which changes an agreed price.
export function purchaseCost(input: PurchaseInput) {
  return calculate(checked(purchase, input)).purchase
}

// Supplier exposure is independent of the customer price, including when
// the caller pays through their own account. Round only the final EUR amount.
export function ceilingCents(amount: string): Cents {
  const [whole, fraction = ''] = amount.split('.')
  const cents =
    BigInt(whole + fraction.padEnd(2, '0').slice(0, 2)) + (/[1-9]/.test(fraction.slice(2)) ? 1n : 0n)
  if (cents > 2147483647n) throw new Fault('limit_reached')
  return Cents.parse(Number(cents))
}

export function usdCostCents(costUsd: string, eurPerUsd: string): Cents {
  const invoice = purchaseCost({
    currency: 'USD',
    eurPerUnit: eurPerUsd,
    lines: [{ id: 'supplier', quantity: 1, unitPrice: costUsd }],
  })
  return ceilingCents(invoice.totalEur)
}

const denominator = scale * scale * bps

function customerAmount(input: PriceInput) {
  const { purchase, total, discount } = calculate(input)
  const percent = { cloud: 50n, connect: 40n, selfhost: 0n }[input.channel]
  const factor = input.channel === 'selfhost' ? 0n : 100n + percent
  // Percentage points also convert the EUR result to cents. Round exactly once.
  const numerator = (total * bps - discount) * factor
  return { purchase, total, discount, percent, factor, numerator }
}

// Display only. The charge is rounded once for the full order, never per lookup.
export function quotedUnitPrice(quote: PriceQuote, ...ids: string[]) {
  const lines = quote.basis.lines.filter((item) => ids.includes(item.id))
  if (!lines.length) return '0'
  const unit = customerAmount({
    ...quote.basis,
    lines: lines.map((line) => ({ ...line, quantity: 1 })),
  })
  return quote.basis.channel === 'selfhost'
    ? unit.purchase.total
    : decimal(unit.numerator, denominator * 100n)
}

function price(input: PriceInput) {
  const { purchase, total, discount, percent, factor, numerator } = customerAmount(input)
  const rounded = (numerator + denominator - 1n) / denominator
  return {
    purchase,
    markupEur: decimal(total * percent, scale * scale * 100n),
    discountEur: decimal(discount * factor, denominator * 100n),
    cents: checked(Cents, Number(rounded)),
  }
}

// A quote conveys no authority to buy. The caller binds it to a payer, scope,
// expiry and request identity and supplies the stored version at settlement.
export function quotePrice(input: PriceInput) {
  const frozen = checked(basis, input)
  const { cents, ...amounts } = price(frozen)
  return { basis: frozen, ...amounts, maximumCents: cents }
}

// Quantities and captures are cumulative within one confirmed offer. Only
// delivered lines are billable. Omitted lines release their share of the hold.
export function settlePrice(quote: PriceQuote, input: SettlementInput) {
  const accepted = checked(confirmation, input)
  const offer = quotePrice(quote?.basis)
  if (
    !isDeepStrictEqual(offer, quote) ||
    accepted.priceVersion !== offer.basis.priceVersion ||
    accepted.maximumCents !== offer.maximumCents
  )
    throw new Fault('conflict')
  const remaining = new Map(accepted.delivered.map((item) => [item.id, item.quantity]))
  const lines = offer.basis.lines.map((item) => {
    const quantity = remaining.get(item.id) ?? 0
    if (quantity > item.quantity) throw new Fault('conflict')
    remaining.delete(item.id)
    return { ...item, quantity }
  })
  if (remaining.size) throw new Fault('conflict')
  const { cents, ...amounts } = price({ ...offer.basis, lines })
  const totalCents = cents < accepted.maximumCents ? cents : accepted.maximumCents
  if (accepted.capturedCents > totalCents) throw new Fault('conflict')
  return {
    ...amounts,
    totalCents,
    captureCents: Cents.parse(totalCents - accepted.capturedCents),
    releaseCents: Cents.parse(accepted.maximumCents - totalCents),
  }
}
