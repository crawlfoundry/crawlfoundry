import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { normalize, Phrase, Statistics } from '@crawlfoundry/contracts/keywords'
import { LocalVolumeRow } from '@crawlfoundry/contracts/local-volume'
import { units } from '../amount.ts'
import { invoiceJson, taskId } from './dataforseo-protocol.ts'
import { hundredths } from './keyword-data-protocol.ts'

// Google Ads search volume of one place: one live task per order.
export type LocalVolumeRequest = {
  // The order number, also the supplier tag.
  id: string
  sentAt?: number
  locationCode: number
  language: string
  phrases: readonly { key: string; phrase: string }[]
}
// As written: Google Ads refuses every % and with it the whole task, so nothing is encoded here.
export const localVolumeBody = (request: LocalVolumeRequest) => [
  {
    location_code: request.locationCode,
    language_code: request.language,
    keywords: request.phrases.map((item) => item.phrase.normalize('NFC')),
    tag: request.id,
  },
]

const identity = z.object({
  api: z.literal('keywords_data'),
  function: z.literal('search_volume'),
  se: z.literal('google_ads'),
  location_code: z.int(),
  language_code: z.string(),
  tag: z.string(),
  keywords: z.array(z.string().max(800)).max(1000),
})
const status = z.int().min(10000).max(60000)
const envelope = z.object({
  status_code: status,
  cost: DecimalAmount,
  tasks: z.array(z.unknown()).max(1).nullish(),
})
const outcome = z.object({ status_code: status, cost: DecimalAmount })
const task = outcome.extend({ id: taskId, data: identity })

const count = Statistics.shape.volume.unwrap()
const row = z.object({
  keyword: z.string().max(800),
  spell: z.string().max(800).nullish(),
  // Often null in rows without a figure. The task names the place in any case.
  location_code: z.int().nullish(),
  language_code: z.string().nullish(),
  // Required: without it a changed answer would read as "no value".
  search_volume: count.nullable(),
  competition_index: Statistics.shape.competition.optional(),
  cpc: hundredths(1000000n).nullish(),
  monthly_searches: z
    .array(
      z.object({
        year: z.int().min(2000).max(9999),
        month: z.int().min(1).max(12),
        search_volume: count.nullable(),
      }),
    )
    .max(120)
    .nullish(),
})

export type LocalVolumeReceipt = { taskId: string; externalUsd: string }
export type LocalVolumeAnswer =
  | { state: 'answered'; receipt: LocalVolumeReceipt; rows: LocalVolumeRow[] }
  // Certainly not charged. busy may be sent again.
  | { state: 'refused'; reason: 'busy' | 'balance' | 'account' | 'rejected' }
  // Paid and identified, but its rows cannot be read by this version.
  | { state: 'unreadable'; receipt: LocalVolumeReceipt }
  // Nothing proves what happened. Only a receipt tells.
  | { state: 'unclear' }

function matches(data: z.infer<typeof identity>, request: LocalVolumeRequest) {
  return (
    data.tag === request.id &&
    data.location_code === request.locationCode &&
    data.language_code === request.language
  )
}

// The receipt search finds the order by its tag. Place, language and the number of
// keywords have to fit as well. The keywords themselves are never kept.
export function localVolumeReceipt(
  metadata: unknown,
  request: Omit<LocalVolumeRequest, 'phrases'> & { ordered: number },
) {
  const { data } = identity.safeParse(metadata)
  return !!data && matches(data, { ...request, phrases: [] }) && data.keywords.length === request.ordered
}

// Refused before processing. A cost of zero has to be stated for the answer and its task.
function refusal(code: number) {
  // 40202 and 40209 only say that we asked too fast. 5xxxx: the supplier failed itself.
  if (code === 40202 || code === 40209 || code >= 50000) return 'busy'
  if (code === 40200 || code === 40210) return 'balance'
  if (code === 40201 || (code >= 40100 && code < 40200 && code !== 40102 && code !== 40106))
    return 'account'
  return [40000, 40006, 40203, 40205, 40206, 40207, 40501, 40502, 40503, 40505, 40506, 40507].includes(
    code,
  )
    ? 'rejected'
    : null
}

function trend(months: z.infer<typeof row>['monthly_searches'], sentAt: number) {
  const known = (months ?? [])
    .flatMap(({ year, month, search_volume }) =>
      search_volume === null
        ? []
        : [{ month: `${year}-${String(month).padStart(2, '0')}-01`, volume: search_volume }],
    )
    .filter(({ month }) => Date.parse(month) <= sentAt)
    .sort((a, b) => a.month.localeCompare(b.month))
  // A month named twice leaves no course to show. The volume itself stays.
  return known.some((item, index) => item.month === known[index - 1]?.month) ? [] : known.slice(-24)
}

function readRow(item: unknown, request: LocalVolumeRequest & { sentAt: number }) {
  const read = row.safeParse(item).data
  if (
    !read ||
    (read.location_code != null && read.location_code !== request.locationCode) ||
    (read.language_code && read.language_code !== request.language)
  )
    return null
  const volume = read.search_volume
  const spelled = Phrase.safeParse(read.spell).data
  return {
    volume,
    competition: volume === null ? null : (read.competition_index ?? null),
    cpc: volume === null ? null : (read.cpc ?? null),
    trend: volume === null ? [] : trend(read.monthly_searches, request.sentAt),
    spelled: spelled && normalize(spelled) !== normalize(read.keyword) ? spelled : null,
  }
}

// One unusable row never costs the others, which are paid. Null: not a single row is usable.
function readRows(result: unknown, request: LocalVolumeRequest & { sentAt: number }) {
  const items = z
    .array(z.unknown())
    .max(2000)
    .safeParse(result === null ? [] : result).data
  if (!items) return null
  // A key does not always equal its own normalized form, so that one leads to it as well.
  const keys = new Map(
    request.phrases.flatMap(({ key, phrase }) => [
      [normalize(phrase), key] as const,
      [normalize(key), key] as const,
    ]),
  )
  // The supplier may return a plus as a space. That name counts only if it leads to one keyword.
  const spaced = Map.groupBy(
    request.phrases.filter(({ phrase }) => phrase.includes('+')),
    ({ phrase }) => normalize(phrase.replaceAll('+', ' ')),
  )
  for (const [name, [only, ...more]] of spaced)
    if (only && name && !more.length && !keys.has(name)) keys.set(name, only.key)
  const rows: LocalVolumeRow[] = []
  let usable = 0
  for (const item of items) {
    const { data: name } = z.object({ keyword: z.string().max(800) }).safeParse(item)
    const named = name && normalize(name.keyword)
    // PostgreSQL stores no zero character and no half of a pair.
    if (!named || named.includes('\0') || !named.isWellFormed()) continue
    const key = keys.get(named) ?? named
    const value = LocalVolumeRow.safeParse({ key, ...readRow(item, request) }).data
    if (value) {
      usable++
      rows.push(value)
    } else if (keys.has(named))
      rows.push({
        key,
        volume: null,
        competition: null,
        cpc: null,
        trend: [],
        spelled: null,
        unread: true,
      })
  }
  return items.length && !usable ? null : rows
}

// Strict about the order, the place, the language and the amount. Unusable, foreign and
// repeated rows are passed on, the database leaves them out and counts them.
export function readLocalVolume(raw: string, request: LocalVolumeRequest): LocalVolumeAnswer {
  const unclear = { state: 'unclear' } as const
  let body: unknown
  try {
    body = invoiceJson(raw)
  } catch {
    return unclear
  }
  const answer = envelope.safeParse(body).data
  if (!answer) return unclear
  const [only] = answer.tasks ?? []
  const free = units(answer.cost) === 0n
  if (only === undefined) {
    const reason = free ? refusal(answer.status_code) : null
    return reason ? { state: 'refused', reason } : unclear
  }
  const said = outcome.safeParse(only).data
  if (!said) return unclear
  if (free && units(said.cost) === 0n) {
    const reason = refusal(said.status_code)
    if (reason) return { state: 'refused', reason }
  }
  const read = task.safeParse(only).data
  if (
    !read ||
    answer.status_code !== 20000 ||
    units(answer.cost) !== units(read.cost) ||
    !matches(read.data, request) ||
    // 40102: the supplier searched and found nothing.
    (read.status_code !== 20000 && read.status_code !== 40102)
  )
    return unclear
  const receipt = { taskId: read.id, externalUsd: read.cost }
  const rows = readRows((only as { result?: unknown }).result, {
    ...request,
    sentAt: request.sentAt ?? Date.now(),
  })
  return rows ? { state: 'answered', receipt, rows } : { state: 'unreadable', receipt }
}
