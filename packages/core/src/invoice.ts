import { createHash } from 'node:crypto'
import { z } from 'zod'
import { DecimalAmount as usd } from '@crawlfoundry/contracts/order-money'
import { decimal, eurOfUsd, units } from './amount.ts'
import { quotePrice, usdCostCents } from './pricing.ts'
import { externalId } from './providers/receipt.ts'

const provider = z.enum(['dataforseo', 'openai', 'gemini', 'anthropic', 'perplexity', 'openrouter'])
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const cents = z.int().nonnegative()
const item = z.strictObject({
  provider,
  externalId,
  amountUsd: usd,
  baseFeeUsd: usd.optional(),
})
export const Invoice = z
  .strictObject({
    organization: z.uuid().toLowerCase(),
    workspace: z.uuid().toLowerCase(),
    fromMs: z.int().nonnegative(),
    untilMs: z.int().positive(),
    currency: z.literal('USD'),
    totalUsd: usd,
    items: z.array(item).max(5000),
  })
  .refine((v) => v.fromMs < v.untilMs && v.untilMs - v.fromMs <= 31 * 86400000)

const line = z.strictObject({
  provider,
  hash: digest.nullable(),
  usd: usd.nullable(),
  base: usd.nullish(),
  batch: cents.optional(),
  batchUsd: usd.nullish(),
  metered: z.boolean().nullish(),
  recorded: cents.nullish(),
  operator: cents.nullish(),
  exposure: cents.nullish(),
  rate: usd.nullish(),
  eur: usd.nullish(),
  channel: z.enum(['selfhost', 'cloud', 'connect']).optional(),
  prior: cents.optional(),
  following: cents.nullish(),
  maximum: cents.optional(),
  version: z.int().positive().nullish(),
})
const order = z.strictObject({
  source: z.enum(['market', 'keyword', 'area', 'visibility', 'explorer', 'agent', 'discovery']),
  ref: digest,
  maximum: cents,
  charged: cents.nullable(),
  pending: z.boolean(),
  usd: usd.nullable(),
  operator: cents.nullable(),
  exposure: cents.nullable(),
  rate: usd.nullable(),
  valid: z.boolean().nullable(),
  budgetOpen: z.boolean().nullable(),
  reserved: cents,
  captured: cents,
  released: cents,
  lines: z.array(line).max(5000).nullable(),
})
const Evidence = z.strictObject({ wallet: z.boolean().nullable(), orders: z.array(order).max(500) })
type Order = z.infer<typeof order>
type Line = z.infer<typeof line>
type Item = z.infer<typeof item>
type Issue =
  | 'duplicate_invoice'
  | 'duplicate_receipt'
  | 'missing_invoice'
  | 'missing_receipt'
  | 'unknown'
  | 'pending'
  | 'amount'
  | 'fee'
  | 'invoice_total'
  | 'order_total'
  | 'wallet'
  | 'reservation'
  | 'ceiling'
  | 'conversion'
  | 'receipt'
  | 'batch_only'
type Finding = {
  issue: Issue
  order?: string
  receipt?: string
  expectedUsd?: string
  invoicedUsd?: string
}
type Flag = (issue: Issue, detail?: Omit<Finding, 'issue' | 'order'>) => void

function validateOrder(o: Order, flag: Flag) {
  if (o.valid === false) flag('receipt')
  if (o.pending) flag('pending')
  if (
    (o.budgetOpen && !o.pending) ||
    o.reserved !== o.maximum ||
    o.captured + o.released > o.reserved ||
    (o.charged === null ? o.captured + o.released !== 0 : o.captured + o.released !== o.reserved)
  )
    flag('reservation')
  if (o.captured !== (o.charged ?? 0)) flag('wallet')
  if (o.exposure !== null && o.operator !== null && o.operator > o.exposure) flag('ceiling')
  if (o.usd !== null && o.exposure !== null) {
    if (!o.rate || o.operator === null) flag('unknown')
    else if (usdCostCents(o.usd, o.rate) !== o.operator) flag('conversion')
  }
  if (
    o.source === 'visibility' &&
    o.maximum > 0 &&
    o.charged !== null &&
    o.usd &&
    o.rate &&
    Math.min(o.maximum, usdCostCents(o.usd, o.rate)) !== o.charged
  )
    flag('conversion')
  if (!o.lines?.length || (o.usd === null && !['agent', 'explorer', 'discovery'].includes(o.source)))
    flag('unknown')
}

function validateMeter(o: Order, l: Line, flag: Flag) {
  if (l.rate && l.usd && l.eur && units(l.eur) !== units(eurOfUsd(l.usd, l.rate))) flag('conversion')
  if (l.metered && (l.exposure == null || l.recorded !== l.operator)) flag('receipt')
  if (l.exposure == null) return
  if (l.operator == null) {
    flag('pending')
    return
  }
  if (l.operator > l.exposure) flag('ceiling')
  if (!l.usd || !l.rate) return
  if (l.operator !== usdCostCents(l.usd, l.rate)) flag('conversion')
  if (l.channel && o.maximum > 0 && l.version && l.prior !== undefined) {
    const charged =
      l.channel === 'selfhost'
        ? usdCostCents(l.usd, l.rate)
        : quotePrice({
            channel: l.channel,
            priceVersion: l.version,
            currency: 'USD',
            eurPerUnit: l.rate,
            lines: [{ id: 'model', quantity: 1, unitPrice: l.usd }],
          }).maximumCents
    if (
      charged > (l.maximum ?? 0) ||
      ((l.following ?? o.charged) !== null && l.prior + charged !== (l.following ?? o.charged))
    )
      flag('wallet')
  }
}

function compareLine(l: Line, i: Item, flag: Flag) {
  if (l.usd === null) {
    if (l.batch === undefined) flag('unknown')
  } else if (units(l.usd) !== units(i.amountUsd)) {
    flag('amount', { expectedUsd: l.usd, invoicedUsd: i.amountUsd })
  }
  if (i.baseFeeUsd !== undefined) {
    if (l.base == null) flag('unknown')
    else if (units(i.baseFeeUsd) > units(i.amountUsd) || units(i.baseFeeUsd) !== units(l.base))
      flag('fee', { expectedUsd: l.base, invoicedUsd: i.baseFeeUsd })
  }
}

// Explorer models and agent rounds reserve the operator's account separately.
// Only add up settled calls. The absence of a receipt is not a zero charge.
function operatorTotals(o: Order) {
  const calls = o.lines?.filter((line) => line.exposure != null) ?? []
  const complete = calls.length > 0 && calls.every((line) => line.operator != null)
  const knownUsd =
    ['agent', 'explorer', 'discovery'].includes(o.source) &&
    o.lines?.length &&
    o.lines.every((line) => line.usd !== null)
  return {
    internalUsd: knownUsd ? decimal(o.lines!.reduce((sum, line) => sum + units(line.usd!), 0n)) : o.usd,
    operatorCents: complete ? calls.reduce((sum, line) => sum + line.operator!, 0) : o.operator,
    operatorMaximumCents: calls.length
      ? calls.reduce((sum, line) => sum + line.exposure!, 0)
      : o.exposure,
  }
}

// Match only provider-issued IDs. No matching by price, arrival time, search
// term or the local request ID. Never use a missing amount as proof of zero.
export function compareInvoice(invoice: z.infer<typeof Invoice>, input: unknown) {
  const { wallet, orders } = Evidence.parse(input)
  const findings: Finding[] = []
  const external = new Map<string, Item>()
  const duplicates = new Set<string>()
  const seen = new Set<string>()
  let total = 0n
  for (const entry of invoice.items) {
    const key = entry.provider + ':' + createHash('sha256').update(entry.externalId).digest('hex')
    if (external.has(key)) duplicates.add(key)
    external.set(key, entry)
    total += units(entry.amountUsd)
  }
  for (const receipt of duplicates) findings.push({ issue: 'duplicate_invoice', receipt })
  if (total !== units(invoice.totalUsd))
    findings.push({ issue: 'invoice_total', expectedUsd: decimal(total), invoicedUsd: invoice.totalUsd })
  if (wallet !== true) findings.push({ issue: 'wallet' })
  const rows = orders.map((o) => {
    const report: Flag = (issue, detail) => findings.push({ issue, order: o.ref, ...detail })
    validateOrder(o, report)
    let invoiced = 0n
    let all = !!o.lines?.length
    const batches = new Map<number, { actual: bigint; expected: string }>()
    for (const l of o.lines ?? []) {
      if (!l.hash) {
        validateMeter(o, l, report)
        report('unknown')
        all = false
        continue
      }
      const receipt = l.provider + ':' + l.hash
      const flag: Flag = (issue, detail) => report(issue, { receipt, ...detail })
      validateMeter(o, l, flag)
      if (seen.has(receipt)) {
        flag('duplicate_receipt')
        all = false
        continue
      }
      seen.add(receipt)
      const entry = external.get(receipt)
      if (!entry) {
        flag('missing_invoice')
        all = false
        continue
      }
      if (duplicates.has(receipt)) {
        all = false
        continue
      }
      compareLine(l, entry, flag)
      invoiced += units(entry.amountUsd)
      if (l.batch !== undefined && l.batchUsd != null) {
        const b = batches.get(l.batch) ?? { actual: 0n, expected: l.batchUsd }
        b.actual += units(entry.amountUsd)
        batches.set(l.batch, b)
      }
    }
    if (all) {
      for (const b of batches.values())
        if (b.actual !== units(b.expected))
          report('amount', { expectedUsd: b.expected, invoicedUsd: decimal(b.actual) })
      if (o.usd !== null && invoiced !== units(o.usd))
        report('order_total', { expectedUsd: o.usd, invoicedUsd: decimal(invoiced) })
      if (o.lines?.some((l) => l.batch !== undefined && l.usd === null)) report('batch_only')
    }
    return {
      source: o.source,
      ref: o.ref,
      ...operatorTotals(o),
      invoicedUsd: all ? decimal(invoiced) : null,
      budgetOpen: o.budgetOpen,
      baseFeeUsd: o.lines?.length === 1 ? (o.lines[0]?.base ?? null) : null,
      walletReservedCents: o.reserved,
      walletCapturedCents: o.captured,
      walletReleasedCents: o.released,
      walletOpenCents: o.reserved - o.captured - o.released,
    }
  })
  for (const receipt of external.keys())
    if (!seen.has(receipt)) findings.push({ issue: 'missing_receipt', receipt })
  return {
    matched: !findings.length,
    walletMatched: wallet,
    fromMs: invoice.fromMs,
    untilMs: invoice.untilMs,
    invoiceUsd: invoice.totalUsd,
    items: invoice.items.length,
    orders: rows,
    findings,
  }
}
