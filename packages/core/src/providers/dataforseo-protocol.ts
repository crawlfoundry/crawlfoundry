import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { units } from '../amount.ts'
import { receiptJson } from './receipt-json.ts'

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
  return receiptJson(raw, (key, value, source) => {
    if (key === 'balance' || key === 'cost' || key === 'cpc' || key === 'competition')
      return typeof value === 'number' ? source : value === null ? null : false
    // A non-canonical number must never manufacture the explicit nulls used
    // to prove an empty Labs result. These fields cannot contain a boolean.
    if (typeof value === 'number' && Number.isInteger(value) && source !== String(value))
      return ['items', 'location_code', 'language_code', 'total_count'].includes(key) ? false : null
    return value
  })
}
