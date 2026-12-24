import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { free, invoiceJson, keywordTag, taskId } from './dataforseo-protocol.ts'
import { asJson, type Transport } from './provider-http.ts'

import { response } from './keyword-data-protocol.ts'
import { units } from '../amount.ts'
import { products, receiptUrl, resultRoot, type PurchasePath } from './dataforseo-products.ts'
const limit = 1000
const tagSchema = z.union([keywordTag, z.uuid()])
const listed = z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,24})?$/)
// id_list documents strings and returns integers on live accounts.
// Do not coerce whitespace, null, booleans or out-of-range numbers.
export const listedStatus = z.union([
  z.string().regex(/^[1-5]\d{4}$/),
  z.int().min(10000).max(59999).transform(String),
])
const row = z.object({
  id: taskId,
  url: z.string(),
  status: listedStatus,
  cost: listed,
  datetime_posted: z.string(),
  metadata: z.record(z.string(), z.unknown()),
})
const list = z.object({
  ...free,
  tasks_count: z.literal(1),
  tasks_error: z.literal(0),
  tasks: z.tuple([
    z.object({
      ...free,
      path: z.tuple([z.literal('v3'), z.string(), z.literal('id_list')]),
      result_count: z.int().nonnegative().lt(limit),
      result: z
        .array(row)
        .max(limit - 1)
        .nullable()
        .transform((rows) => rows ?? []),
    }),
  ]),
})
type Receipt = {
  id: string
  tag: string
  costUsd: string
  status: string
  metadata: Record<string, unknown>
}

export function listedAmountMatches(value: string, confirmed: string) {
  if (!listed.safeParse(value).success || !DecimalAmount.safeParse(confirmed).success) return false
  if (DecimalAmount.safeParse(value).success) return units(value) === units(confirmed)
  if (units(confirmed) === 0n) return false
  const factor = 10n ** BigInt(value.split('.')[1]!.length - 18)
  const difference = BigInt(value.replace('.', '')) - units(confirmed) * factor
  return difference >= -factor && difference <= factor
}

// Some finished organic tasks have >18 fractional places in id_list. The
// listing can identify a task, but never round it into a bill. Require the
// exact, matching task_get receipt for this case. No other paid endpoint.
async function amount(send: Transport, line: Receipt) {
  const valid = DecimalAmount.safeParse(line.costUsd)
  if (valid.success) return valid.data
  if (line.metadata.api !== 'serp' || line.status !== '20000') return null
  const bill = response(await send({ method: 'GET', url: resultRoot + line.id }))
  const task = bill.tasks.get(line.tag)
  if (
    !bill.costUsd ||
    bill.tasks.size !== 1 ||
    task?.id !== line.id ||
    task.status_code !== 20000 ||
    task.data.api !== 'serp' ||
    task.data.function !== 'task_get' ||
    task.data.se !== 'google' ||
    task.data.se_type !== 'organic' ||
    units(bill.costUsd) === 0n
  )
    return null
  return listedAmountMatches(line.costUsd, bill.costUsd) ? bill.costUsd : null
}

// Local guard per endpoint, including failed attempts. A throttled lookup
// leaves the original purchase unresolved for a later read.
const attempts = new Map<string, number[]>()
function admit(api: string, now: number) {
  const recent = attempts.get(api)?.filter((at) => at > now - 60_000) ?? []
  if (recent.length >= 10) return false
  attempts.set(api, [...recent, now])
  return true
}

function utc(ms: number) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
}

// After retrieval, id_list may show the result path instead of task_post.
// It must still be a successful organic order with the full POST identity.
function listedPath(path: PurchasePath, url: string, status: string) {
  return (
    url === 'v3/' + path ||
    (path === products.tracking.path &&
      status === '20000' &&
      url === 'v3/serp/google/organic/task_get/advanced')
  )
}

// id_list is a free POST. It recovers evidence of a purchase, never the lost
// Labs/Backlinks Live payload. A full page cannot prove uniqueness.
export async function findReceipts(
  send: Transport,
  path: PurchasePath,
  tags: readonly string[],
  sentAt: number,
  purpose: 'delivery' | 'settlement' = 'delivery',
  missing?: () => void,
): Promise<Receipt[] | null> {
  try {
    if (
      !Number.isSafeInteger(sentAt) ||
      sentAt <= 0 ||
      !tags.length ||
      tags.length >= limit ||
      tags.some((tag) => !tagSchema.safeParse(tag).success)
    )
      return null
    const wanted = new Set(tags)
    if (wanted.size !== tags.length) return null
    const expected = Object.values(products).find((p) => p.path === path)?.metadata
    if (!expected) return null
    const now = Date.now()
    const datetime_from = utc(sentAt - 120_000)
    const postedUntil = utc(Math.min(now, sentAt + 600_000))
    // The list can still quote the submission price when the period ends
    // before retrieval. Widen only the settlement read, never the order match.
    const datetime_to =
      purpose === 'settlement' && expected.api === 'serp'
        ? utc(Math.min(now, sentAt + 86_400_000))
        : postedUntil
    if (datetime_from >= datetime_to) return null
    // Distinguish an unavailable listing or no matching tag from an
    // ambiguous or contradictory row. Only the former permits a later read.
    if (!admit(expected.api, now)) {
      missing?.()
      return null
    }
    let raw: string
    try {
      raw = await send({
        method: 'POST',
        url: receiptUrl(expected.api),
        ...asJson([{ datetime_from, datetime_to, limit, include_metadata: true }]),
      })
    } catch {
      missing?.()
      return null
    }
    const task = list.parse(invoiceJson(raw)).tasks[0]
    if (task.path[1] !== expected.api || task.result_count !== task.result.length) return null
    const ids = new Set<string>()
    const found = new Map<string, Receipt>()
    for (const line of task.result) {
      const { id, url, status, metadata, datetime_posted } = line
      if (ids.has(id)) return null
      ids.add(id)
      const tag = metadata.tag
      if (typeof tag !== 'string' || !wanted.has(tag)) continue
      if (
        found.has(tag) ||
        !listedPath(path, url, status) ||
        Object.entries(expected).some(([key, value]) => metadata[key] !== value) ||
        datetime_posted < datetime_from ||
        datetime_posted > postedUntil ||
        datetime_posted !== utc(Date.parse(datetime_posted))
      )
        return null
      found.set(tag, { id, tag, status, costUsd: line.cost, metadata })
    }
    if (!found.size) missing?.()
    if (found.size !== wanted.size) return null
    const ordered = tags.map((tag) => found.get(tag)!)
    for (const receipt of ordered) {
      const cost = await amount(send, receipt)
      if (!cost) return null
      receipt.costUsd = cost
    }
    return ordered
  } catch {
    return null
  }
}
