import { z } from 'zod'
import { Cents } from './access.ts'

// Provider amounts remain exact decimal strings. The EUR risk budget is
// independent of both a platform payment and an external invoice.
export const DecimalAmount = z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/)
export const PurchaseLimit = z.strictObject({
  scope: z.enum([
    'installation',
    'person',
    'organization',
    'customer',
    'workspace',
    'host',
    'member',
    'grant',
    'purchase',
  ]),
  period: z.enum(['daily', 'monthly', 'lifetime', 'purchase', '30days']),
  remainingCents: z.int().nonnegative().nullable(),
  canRaise: z.boolean(),
  raise: z
    .strictObject({
      budgetKind: z.enum(['customer', 'workspace', 'organization']),
      target: z.uuid(),
      revision: z.int().nonnegative(),
      currentCents: z.int().nonnegative(),
      ceilingCents: z.int().nonnegative().nullable(),
      neededCents: z.int().positive().max(2147483646),
    })
    .nullable(),
})
export type PurchaseLimit = z.infer<typeof PurchaseLimit>
// wallet: the balance of the organization. connect: the Connect balance of this installation.
// supplier: the installation's own account there. Its invoice comes from the supplier in US
// dollars, so cents are an estimate in euros and supplierUsd is what counts.
export const Payer = z.enum(['wallet', 'connect', 'supplier'])
export type Payer = z.infer<typeof Payer>

export const Budget = z.strictObject({ maximumCents: Cents, eurPerUsd: DecimalAmount })
// An order paid from the balance. The markup covers the complete purchase.
export const WalletTerms = z.discriminatedUnion('channel', [
  z.strictObject({ channel: z.literal('cloud'), markupPercent: z.literal(50) }),
  z.strictObject({ channel: z.literal('connect'), markupPercent: z.literal(40) }),
])
export type WalletTerms = z.infer<typeof WalletTerms>
export const BudgetUsage = Budget.extend({ usedCents: Cents.nullable() })

// Sum invoice ceilings exactly before display. The EUR risk budget is rounded
// separately for each order. DecimalAmount allows up to 18 fractional digits.
export function sumUsd(amounts: readonly string[]) {
  const total = amounts.reduce((sum, amount) => {
    const [whole, fraction = ''] = DecimalAmount.parse(amount).split('.')
    return sum + BigInt(whole + fraction.padEnd(18, '0'))
  }, 0n)
  const digits = total.toString().padStart(19, '0')
  const fraction = digits.slice(-18).replace(/0+$/, '')
  return digits.slice(0, -18) + (fraction ? '.' + fraction : '')
}
