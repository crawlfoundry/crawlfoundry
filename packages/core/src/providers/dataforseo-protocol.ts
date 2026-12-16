import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { units } from '../amount.ts'

// Supplier task IDs have GUID shape but don't use RFC UUID version bits.
export const taskId = z
  .guid()
  .toLowerCase()
  .refine((id) => id !== '00000000-0000-0000-0000-000000000000')
export const keywordTag = z.string().regex(/^[0-9a-f]{64}$/)
export const free = {
  status_code: z.literal(20000),
  cost: DecimalAmount.refine((amount) => units(amount) === 0n),
}

export function invoiceJson(raw: string) {
  // A repeated field disappears during JSON.parse. Count object fields outside
  // strings and keep the original decimal token even beyond Number precision.
  // The root holder is visited once with the key "". A single empty field name
  // (e.g. an unknown TLD) is a regular property, a repeated one is ambiguous.
  let fields = (raw.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g)?.length ?? 0) + 1
  const data: unknown = JSON.parse(
    raw,
    function (this: unknown, key: string, value: unknown, context?: { source?: string }) {
      if (!Array.isArray(this)) fields--
      if (key === 'balance' || key === 'cost' || key === 'cpc' || key === 'competition')
        return typeof value === 'number' ? context?.source : value === null ? null : false
      if (typeof value === 'number' && Number.isInteger(value) && context?.source !== String(value))
        return null
      return value
    },
  )
  return fields === 0 ? data : null
}
