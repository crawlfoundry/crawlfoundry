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

// Only a zero count can stand in for an omitted result.
export function emptyResult(task: { result_count?: number | null | undefined; result?: unknown }) {
  return (
    task.result_count === 0 &&
    (task.result == null || (Array.isArray(task.result) && !task.result.length))
  )
}

// Labs can omit the locale of an empty list. Only a verified echo can restore it.
export const emptyList = z.looseObject({
  total_count: z.literal(0).nullish(),
  items_count: z.literal(0),
  items: z.tuple([]).nullable(),
})

export function withMarket(value: unknown, market: Record<string, unknown>) {
  const empty = emptyList.safeParse(value).data
  if (!empty || empty.location_code !== null || empty.language_code !== null) return value
  const { location_code, language_code } = market
  return { ...empty, location_code, language_code }
}

export function invoiceJson(raw: string) {
  return receiptJson(raw, (key, value, source) => {
    if (key === 'balance' || key === 'cost' || key === 'cpc' || key === 'competition')
      return typeof value === 'number' ? source : value === null ? null : false
    // A non-canonical number must never manufacture the explicit nulls used
    // to prove an empty Labs result. These fields cannot contain a boolean.
    if (typeof value === 'number' && Number.isInteger(value) && source !== String(value))
      return ['result', 'items', 'location_code', 'language_code', 'total_count'].includes(key)
        ? false
        : null
    return value
  })
}

const status = z.int().min(10000).max(60000)
const fault = z.looseObject({
  status_code: status,
  cost: DecimalAmount,
  tasks: z.array(z.looseObject({ status_code: status, cost: DecimalAmount })).nullish(),
})
// The supplier failed itself (5xxxx) and stated a cost of zero for everything.
// Only then is a new attempt certainly no second purchase. A missing or
// unreadable cost is no proof.
export function unbilledFault(raw: string) {
  let value: unknown
  try {
    value = invoiceJson(raw)
  } catch {
    return false
  }
  const { data } = fault.safeParse(value)
  if (!data || units(data.cost) !== 0n) return false
  return data.tasks?.length
    ? data.tasks.every((task) => task.status_code >= 50000 && units(task.cost) === 0n)
    : data.status_code >= 50000
}
