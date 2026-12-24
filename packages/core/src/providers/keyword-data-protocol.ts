import { z } from 'zod'
import { normalize, KeywordId, type Keyword } from '@crawlfoundry/contracts/keywords'

import { DecimalAmount as cost } from '@crawlfoundry/contracts/order-money'
import { scale, units } from '../amount.ts'
import { invoiceJson, keywordTag, taskId } from './dataforseo-protocol.ts'

// A local search names a DataForSEO location such as "Munich,Bavaria,Germany".
// The country code then only selects the market and the result.
export type Target = Pick<Keyword, 'id' | 'phrase' | 'device' | 'language'> & {
  locationCode: number
  locationName?: string
}
export const sameLocation = (target: Target, code: number | null | undefined, name?: string) =>
  target.locationName === undefined
    ? code === target.locationCode && name === undefined
    : name?.toLowerCase() === target.locationName.toLowerCase()

export const ticket = z.strictObject({
  id: KeywordId,
  tag: keywordTag,
  taskId,
  costUsd: cost,
})

const task = z
  .object({
    id: taskId,
    cost,
    status_code: z.int().min(10000).max(60000),
    data: z.object({
      api: z.string(),
      function: z.string(),
      se_type: z.string(),
      se: z.string().optional(),
      tag: ticket.shape.tag,
      keywords: z.array(z.string().max(800)).max(100).optional(),
      keyword: z.string().max(800).optional(),
      language_code: z.string(),
      location_code: z.int().optional(),
      location_name: z.string().max(200).optional(),
      device: z.string().optional(),
      depth: z.int().optional(),
      max_crawl_pages: z.int().optional(),
      priority: z.literal(1).optional(),
      load_async_ai_overview: z.literal(false).optional(),
      resolve_poisoned_results: z.boolean().optional(),
      include_clickstream_data: z.literal(false).optional(),
    }),
    result_count: z.int().min(0).max(1),
    result: z.array(z.unknown()).max(1).nullable(),
  })
  .refine((t) => (t.result?.length ?? 0) === t.result_count)
export type Task = z.infer<typeof task>
// id_list can add the default OS. Other unrequested options may affect cost or coverage.
export const receiptData = task.shape.data
  .extend({ os: z.enum(['windows', 'android']).optional() })
  .strict()
const envelope = z
  .object({
    status_code: z.literal(20000),
    tasks_count: z.int().min(1).max(100),
    tasks_error: z.int().min(0).max(100),
    cost,
    tasks: z.array(z.unknown()).max(100),
  })
  .refine((b) => b.tasks.length === b.tasks_count && b.tasks_error <= b.tasks_count)

// Only displayed metrics use hundredths. The invoice keeps the original units.
export function hundredths(maximum: bigint) {
  return cost
    .transform(units)
    .refine((value) => value <= maximum * scale)
    .transform((value) => Number((value * 100n + scale / 2n) / scale))
}

export function response(raw: string) {
  return readResponse(raw, task)
}

export const areaData = receiptData.extend({
  location_coordinate: z.string().max(48),
  resolve_poisoned_results: z.literal(false).optional(),
})
const areaTask = task.safeExtend({ data: areaData })
export function areaResponse(raw: string) {
  return readResponse(raw, areaTask)
}

function readResponse<T extends Task>(raw: string, schema: z.ZodType<T>) {
  const batch = envelope.parse(invoiceJson(raw))
  const tasks = new Map<string, T>()
  const byId = new Map<string, string>()
  const conflicts = new Set<string>()
  let total = 0n
  for (const row of batch.tasks) {
    const parsed = schema.safeParse(row)
    if (!parsed.success) continue
    const t = parsed.data
    const tag = t.data.tag
    const prior = byId.get(t.id)
    if (prior !== undefined) conflicts.add(prior)
    if (prior !== undefined || tasks.has(tag)) conflicts.add(tag)
    tasks.set(tag, t)
    byId.set(t.id, tag)
    total += units(t.cost)
  }
  for (const tag of conflicts) tasks.delete(tag)
  const consistent =
    batch.tasks_error <= [...tasks.values()].filter((item) => item.status_code !== 20000).length
  return {
    tasks,
    costUsd:
      consistent && tasks.size === batch.tasks_count && total === units(batch.cost) ? batch.cost : null,
  }
}

// Search operators can change the purchase price. This adapter only orders
// standard keyword searches without optional paid extensions.
const operator =
  /(?:allinanchor|allintext|allintitle|allinurl|cache|define|filetype|id|inanchor|info|intext|intitle|inurl|link|site)\s*:/iu

export function hasOperator(key: string) {
  // Check encoded ASCII as well. A literal percent is escaped separately for transmission.
  const clean = key.replace(/\p{Cf}/gu, '')
  if (operator.test(clean)) return true
  const decoded = clean.replace(/%(?:25)*([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )
  return operator.test(decoded)
}

export function encodePhrase(raw: string) {
  // A literal "+" would otherwise be decoded as a space.
  return raw.normalize('NFC').replaceAll('%', '%25').replaceAll('+', '%2B')
}
export function matches(
  t: Pick<Task, 'data'>,
  targets: readonly Target[],
  stage: 'metrics' | 'post' | 'get',
  depth: number,
  protect = false,
) {
  const first = targets[0]
  const data = t.data
  if (
    !first ||
    // An answer may leave the option out. The tag covers it.
    (data.resolve_poisoned_results ?? protect) !== protect ||
    !sameLocation(first, data.location_code, data.location_name) ||
    first.language !== data.language_code
  )
    return false
  if (stage === 'metrics') {
    if (
      data.api !== 'dataforseo_labs' ||
      data.function !== 'keyword_overview' ||
      data.se_type !== 'google' ||
      data.keywords?.length !== targets.length
    )
      return false
    const echo = new Set(data.keywords.map(normalize))
    return (
      echo.size === targets.length &&
      (targets.every((target) => echo.has(normalize(encodePhrase(target.phrase)))) ||
        targets.every((target) => echo.has(normalize(target.phrase))))
    )
  }
  return (
    data.api === 'serp' &&
    data.function === 'task_' + stage &&
    data.se === 'google' &&
    data.se_type === 'organic' &&
    data.device === first.device &&
    data.depth === depth &&
    (data.max_crawl_pages === undefined || data.max_crawl_pages === depth / 10) &&
    data.keyword !== undefined &&
    (normalize(data.keyword) === normalize(first.phrase) ||
      normalize(data.keyword) === normalize(encodePhrase(first.phrase)))
  )
}

// Only explicit rejection before processing is final on a POST. Neither an
// HTTP failure nor an unrecognised error proves that the purchase was refused.
export function rejected(t: Pick<Task, 'cost' | 'status_code'>) {
  return (
    units(t.cost) === 0n &&
    [
      40000, 40006, 40100, 40104, 40200, 40201, 40202, 40203, 40205, 40206, 40207, 40209, 40210, 40501,
      40502, 40503, 40505, 40506, 40507,
    ].includes(t.status_code)
  )
}
