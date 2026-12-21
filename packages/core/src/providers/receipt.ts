import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AiProviderKind, ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'

export const externalId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/)

// Only the ID from the supplier's envelope may identify an invoice line.
// A local request ID, a prompt or a price estimate is never a substitute.
export function providerReceipt(
  provider: ProviderReceipt['provider'],
  id: unknown,
  usd: unknown,
): ProviderReceipt {
  const valid = externalId.safeParse(id).data
  return {
    provider,
    hash: valid ? createHash('sha256').update(valid).digest('hex') : null,
    usd: DecimalAmount.safeParse(usd).data ?? null,
  }
}

const envelope = z.object({
  id: z.unknown().optional(),
  responseId: z.unknown().optional(),
  usage: z.object({ cost: z.unknown().optional() }).nullish().catch(null),
})
// Read billing fields separately. An invalid answer can still be billed.
export function aiReceipt(provider: AiProviderKind, json: unknown) {
  const data = envelope.safeParse(json).data
  const cost = data?.usage?.cost
  const reported =
    provider === 'openrouter'
      ? cost
      : provider === 'perplexity'
        ? z.object({ currency: z.literal('USD'), total_cost: z.unknown() }).safeParse(cost).data
            ?.total_cost
        : null
  return providerReceipt(
    provider,
    provider === 'gemini' ? data?.responseId : data?.id,
    usdText(reported),
  )
}

// Normalize tiny JSON numbers, e.g. 1.2e-7, without rounding to a fixed tariff.
export function usdText(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  let text = String(value)
  const tiny = /^(\d)(?:\.(\d+))?[eE]-(\d{1,2})$/u.exec(text)
  if (tiny && Number(tiny[3]) >= 1 && Number(tiny[3]) <= 18)
    text = '0.' + '0'.repeat(Number(tiny[3]) - 1) + tiny[1] + (tiny[2] ?? '')
  return DecimalAmount.safeParse(text).data ?? null
}
export const reportedCost = z.union([z.number(), z.string()]).refine((value) => usdText(value) !== null)
