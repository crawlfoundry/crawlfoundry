import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { free, invoiceJson, keywordTag, taskId } from './dataforseo-protocol.ts'
import { asJson, type Transport } from './provider-http.ts'

import { products, receiptUrl, type PurchasePath } from './dataforseo-products.ts'
const limit = 1000
const tagSchema = z.union([keywordTag, z.uuid()])
const row = z.object({
  id: taskId,
  url: z.string(),
  status: z.string().regex(/^[1-5]\d{4}$/),
  cost: DecimalAmount,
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
      result_count: z.int().positive().lt(limit),
      result: z.array(row).max(limit - 1),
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

// id_list is a free POST. It recovers evidence of a purchase, never the lost
// Labs/Backlinks Live payload. A full page cannot prove uniqueness.
export async function findReceipts(
  send: Transport,
  path: PurchasePath,
  tags: readonly string[],
  sentAt: number,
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
    const datetime_to = utc(Math.min(now, sentAt + 600_000))
    if (datetime_from >= datetime_to || !admit(expected.api, now)) return null
    const task = list.parse(
      invoiceJson(
        await send({
          method: 'POST',
          url: receiptUrl(expected.api),
          ...asJson([{ datetime_from, datetime_to, limit, include_metadata: true }]),
        }),
      ),
    ).tasks[0]
    if (task.path[1] !== expected.api || task.result_count !== task.result.length) return null
    const ids = new Set<string>()
    const found = new Map<string, Receipt>()
    for (const { id, url, status, cost, metadata, datetime_posted } of task.result) {
      if (ids.has(id)) return null
      ids.add(id)
      const tag = metadata.tag
      if (typeof tag !== 'string' || !wanted.has(tag)) continue
      if (
        found.has(tag) ||
        url !== 'v3/' + path ||
        Object.entries(expected).some(([key, value]) => metadata[key] !== value) ||
        datetime_posted < datetime_from ||
        datetime_posted > datetime_to ||
        datetime_posted !== utc(Date.parse(datetime_posted))
      )
        return null
      found.set(tag, { id, tag, status, costUsd: cost, metadata })
    }
    return found.size === wanted.size ? tags.flatMap((tag) => found.get(tag) ?? []) : null
  } catch {
    return null
  }
}
