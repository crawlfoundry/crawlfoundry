import { z } from 'zod'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { units } from '../amount.ts'
import { apiOrigin, googleRedirect, locationCodes, organicLiveMs } from './dataforseo-products.ts'
import { liveSearchRefusal } from './dataforseo-client.ts'
import { isLinkLogin } from '../connect-relay/account.ts'
import { listedAmountMatches, listedStatus } from './dataforseo-lookup.ts'
import { externalId, providerReceipt, usdText } from './receipt.ts'
import { VISIBILITY_MODEL_DEFAULTS } from './visibility-models.ts'
import {
  cleanResponseText,
  dispatchJsonGet,
  dispatchJsonPost,
  extractBrands,
  invalidAnswer,
  linkText,
  normalizeAnswer,
  type ProviderOutcome,
} from './visibility-normalize.ts'
import type { Transport } from './provider-http.ts'

export const DataForSeoVisibilityConfig = z.strictObject({
  login: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
  origin: z.url().optional(),
  eurPerUsd: z.string().optional(),
  simulated: z.boolean().optional(),
  overviewModel: z.string().optional(),
  aiModeModel: z.string().optional(),
})
export type DataForSeoVisibilityConfig = z.infer<typeof DataForSeoVisibilityConfig>

const DEFAULT_ORIGIN = apiOrigin

const NestedAiComponent = z.object({
  text: z.string().nullish(),
  markdown: z.string().nullish(),
  references: z.array(z.object({ url: z.string().nullish(), domain: z.string().nullish() })).nullish(),
})

type AiPart = z.infer<typeof NestedAiComponent> & {
  items?: (AiPart | string)[] | null | undefined
  components?: AiPart[] | null | undefined
}

function children<T extends z.ZodType<AiPart>>(child: T) {
  return {
    items: z.array(z.union([z.string(), child])).nullish(),
    components: z.array(child).nullish(),
  }
}

// Bound parsing to the result, its items, their subitems and leaf components.
const element = NestedAiComponent.extend(children(NestedAiComponent))
const detail = NestedAiComponent.extend({ title: z.string().nullish(), ...children(element) })
const SerpItem = NestedAiComponent.extend({
  type: z.string().optional(),
  url: z.string().nullish(),
  ...children(detail),
})

const TaskSchema = z.object({
  id: externalId,
  status_code: z.int(),
  status_message: z.string().optional(),
  cost: z.union([z.number(), z.string()]).optional(),
  data: z.object({
    tag: z.string(),
    resolve_poisoned_results: z.unknown().optional(),
    resolve_goto_urls: z.unknown().optional(),
  }),
  result: z
    .array(
      z.object({
        keyword: z.string().optional(),
        items: z.array(SerpItem).nullish(),
      }),
    )
    .nullable()
    .optional(),
})

const ApiResponse = z.object({
  status_code: z.int(),
  cost: z.union([z.number(), z.string()]).optional(),
  tasks_count: z.literal(1).optional(),
  tasks_error: z.int().optional(),
  tasks: z.tuple([TaskSchema]).optional(),
})

// A whole call that was refused comes without a task and without a charge.
const Refused = z.object({
  status_code: z.int(),
  cost: z.literal([0, '0']).optional(),
  tasks: z.array(z.unknown()).max(0).nullish(),
})

function consistentCharge(envelope: z.infer<typeof ApiResponse>, task: z.infer<typeof TaskSchema>) {
  if (task.status_code === 20000 && envelope.tasks_error) return false
  if (envelope.cost === undefined) return true
  const total = usdText(envelope.cost)
  const cost = usdText(task.cost)
  return total !== null && cost !== null && units(total) === units(cost)
}

const IdListResponse = z.object({
  status_code: z.int(),
  tasks: z
    .array(
      z.object({
        status_code: z.int(),
        result: z
          .array(
            z.object({
              id: externalId,
              tag: z.string().optional(),
              url: z.string().optional(),
              status: listedStatus.optional(),
              status_code: z.int().optional(),
              cost: z.union([z.number(), z.string()]).optional(),
              metadata: z
                .object({ tag: z.string().optional(), function: z.string().optional() })
                .optional(),
            }),
          )
          .nullable()
          .optional(),
      }),
    )
    .optional(),
})

function basicHeader(config: Pick<DataForSeoVisibilityConfig, 'login' | 'password'>) {
  return 'Basic ' + Buffer.from(`${config.login}:${config.password}`).toString('base64')
}

// A parser that found no text is not proof of an empty answer. Only a
// complete Live result with a matching census of non-AI items qualifies.
const searchFields = {
  keyword: z.string(),
  location_code: z.int(),
  language_code: z.string(),
}
const liveEvidence = z.object({
  status_code: z.literal(20000),
  tasks_count: z.literal(1),
  tasks_error: z.literal(0),
  cost: z.unknown(),
  tasks: z.tuple([
    z.object({
      id: z.guid(),
      result_count: z.literal(1),
      path: z.array(z.string()),
      data: z.object({
        ...searchFields,
        api: z.literal('serp'),
        function: z.literal('live'),
        se: z.literal('google'),
        se_type: z.string(),
      }),
      result: z.tuple([
        z.object({
          ...searchFields,
          type: z.string(),
          item_types: z.array(z.string()),
          items_count: z.int(),
          items: z.array(z.object({ type: z.string() })),
        }),
      ]),
    }),
  ]),
})
// Unknown or nested result formats may contain AI text we cannot read yet.
const nonAiItems = new Set([
  'answer_box',
  'app',
  'carousel',
  'multi_carousel',
  'featured_snippet',
  'google_flights',
  'google_reviews',
  'third_party_reviews',
  'images',
  'jobs',
  'knowledge_graph',
  'local_pack',
  'hotels_pack',
  'map',
  'organic',
  'paid',
  'people_also_ask',
  'related_searches',
  'people_also_search',
  'shopping',
  'top_stories',
  'twitter',
  'video',
  'events',
  'recipes',
  'top_sights',
  'scholarly_articles',
  'popular_products',
  'questions_and_answers',
  'find_results_on',
  'stocks_box',
  'commercial_units',
  'local_services',
  'google_hotels',
  'math_solver',
  'currency_box',
  'product_considerations',
  'short_videos',
  'refine_products',
  'perspectives',
  'discussions_and_forums',
  'compare_sites',
])

function verifiedEmptyLive(raw: unknown, prompt: Prompt, endpoint: 'organic' | 'ai_mode', usd: string) {
  const parsed = liveEvidence.safeParse(raw)
  if (!parsed.success) return false
  const total = usdText(parsed.data.cost)
  if (total === null || units(total) !== units(usd)) return false
  const [task] = parsed.data.tasks
  const [result] = task.result
  const path = task.path.join('/')
  // Both permutations occur in the documented Google Organic examples.
  if (
    task.path.length !== 6 ||
    (path !== `v3/serp/google/${endpoint}/live/advanced` &&
      !(endpoint === 'organic' && path === 'v3/serp/google/organic/advanced/live'))
  )
    return false
  if (
    task.data.se_type !== endpoint ||
    result.type !== endpoint ||
    ![task.data, result].every(
      (row) =>
        row.keyword === prompt.text &&
        row.location_code === locationCodes[prompt.market] &&
        row.language_code === prompt.language,
    )
  )
    return false
  const types = new Set(result.items.map((item) => item.type))
  return (
    result.items_count === result.items.length &&
    (endpoint === 'organic' || result.items_count === 0) &&
    types.size === result.item_types.length &&
    types.size === new Set(result.item_types).size &&
    result.item_types.every((type) => nonAiItems.has(type) && types.has(type))
  )
}

const heading = /^\s*#{1,6}\s/u

// Older Explorer rows stored the Markdown followed by its flattened items.
// Without a component tree, only collapse a complete, exact second rendering
// missing the headings. A repeated paragraph alone is not sufficient.
export function googleAnswerText(response: string) {
  if (!response.includes('#')) return response
  const lines = [...response.matchAll(/[^\r\n]+/gu)].filter((line) => line[0].trim())
  const body = lines.filter((line) => !heading.test(line[0]))
  const half = body.length / 2
  if (lines.length === body.length || !Number.isInteger(half) || half < 3) return response
  const copy = lines.slice(-half)
  const start = copy[0]!.index
  if (
    !/\r?\n\r?\n$/u.test(response.slice(0, start)) ||
    !copy.every((line, i) => line[0] === body[i]![0]) ||
    !copy.some((line) => /^\s*[-+*]\s/u.test(line[0]))
  )
    return response
  return response.slice(0, start).trimEnd()
}

// Compare the text of the two representations only. Keep the chosen document
// intact, including its Markdown, citations and repeated passages.
function content(value: string) {
  return linkText(value.replace(/^[ \t]*[-+*][ \t]+/gmu, ''))
    .replace(/\*\*|__/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function paragraphs(value: string) {
  return value.split(/\r?\n/u).filter((line) => !heading.test(line))
}

function combine(component: AiPart, parts: string[]) {
  const markdown = component.markdown?.trim()
  const parent = markdown || component.text?.trim() || ''
  if (!parent || !parts.length) return parent || parts.join('\n\n')
  const lines = paragraphs(parent)
  const nested = parts.join('\n\n')
  const joined = content(nested)
  const overview = content(parent)
  if (joined === overview)
    return !markdown && /(?:\*\*|__|\]\(https?:\/\/)/u.test(nested) ? nested : parent
  if (joined === content(lines.join('\n'))) return parent
  if (nested.includes('#') && content(paragraphs(nested).join('\n')) === overview) return nested

  // A partial overview may only contain some of the child paragraphs. Consume
  // each matching line once. Never deduplicate siblings against one another.
  const remaining = new Map<string, number>()
  for (const line of lines) {
    const key = content(line)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  const result = [parent]
  for (const part of parts) {
    const key = content(part)
    const copies = remaining.get(key) ?? 0
    if (copies) remaining.set(key, copies - 1)
    else result.push(part)
  }
  return result.join('\n\n')
}

function aiText(part: AiPart, citations: unknown[]): string {
  for (const ref of part.references ?? []) if (ref.url) citations.push(ref)
  const nested = [...(part.items ?? []), ...(part.components ?? [])]
  const parts: string[] = []
  for (const child of nested) {
    if (typeof child === 'string') continue
    const text = aiText(child, citations)
    if (text) parts.push(text)
  }
  return combine(part, parts)
}

export function storedOverview(raw: unknown) {
  const block = z.object({ items: z.array(z.unknown()) }).safeParse(raw).data
  const citations: unknown[] = []
  const joined = block?.items
    .flatMap((row) => {
      const item = SerpItem.safeParse(row).data
      return item?.type === 'ai_overview' ? [aiText(item, citations)] : []
    })
    .join('\n\n')
    .trim()
  if (!joined) return
  const answer = normalizeAnswer('Google', { joined, rawCitations: citations })
  if (!answer) return
  const { response, sources, followUps } = answer
  return { response, sources, followUps, citations: answer.citations }
}

function readSerpItems(task: z.infer<typeof TaskSchema>) {
  const items = task.result?.[0]?.items ?? []
  const textChunks: string[] = []
  const rawCitations: unknown[] = []
  const rawSources: string[] = []
  const rawQueries: string[] = []

  for (const item of items) {
    if (item.type === 'ai_overview') {
      const text = aiText(item, rawCitations)
      if (text) textChunks.push(text)
    } else if (item.type === 'organic') {
      if (item.url && !googleRedirect(item.url)) rawSources.push(item.url)
    } else if (item.type === 'people_also_ask' || item.type === 'related_searches') {
      for (const sub of item.items ?? []) {
        if (typeof sub === 'string') rawQueries.push(sub)
        else if (sub.title) rawQueries.push(sub.title)
        else if (sub.text) rawQueries.push(sub.text)
      }
    }
  }

  return { joined: textChunks.join('\n\n').trim(), rawCitations, rawSources, rawQueries }
}

// The supplier charges extra for checking results of others for manipulation, and does so unless told
// otherwise. The offered price is without it. What was asked for stays with the answer, so that a later
// look at the receipt compares with the order and not with today's rule.
const unchecked = { resolve_poisoned_results: false, resolve_goto_urls: true } as const
const ordered = (kind: 'google_ai_overview' | 'google_ai_mode') =>
  kind === 'google_ai_overview' && { sent: unchecked }
export type SentOptions = Record<string, unknown> | null | undefined
const sentOptions = z.object({
  resolve_poisoned_results: z.literal(false),
  resolve_goto_urls: z.literal(true).optional(),
})
const optionsOf = (receipt: SentOptions) => sentOptions.safeParse(receipt?.sent).data

// Missing is accepted and noted. Another value belongs to another order.
function matchesOrder(task: z.infer<typeof TaskSchema>, sent: SentOptions) {
  const options = optionsOf(sent)
  return (
    !options ||
    Object.entries(options).every(([key, value]) => {
      const echo = task.data[key as keyof typeof options]
      return echo === undefined || echo === value
    })
  )
}

// An empty account, and the cost limit that its owner has set there.
// https://docs.dataforseo.com/v3/appendix/errors/
const refusals: Partial<Record<number, 'balance' | 'provider_limit'>> = {
  40200: 'balance',
  40203: 'provider_limit',
  40210: 'balance',
}
function parseSerpTask(
  kind: 'google_ai_overview' | 'google_ai_mode',
  model: string,
  task: z.infer<typeof TaskSchema>,
  prompt: Prompt,
  requestId: string,
  sent: SentOptions,
  live?: unknown,
): ProviderOutcome {
  const actualUsd = [20100, 40601, 40602].includes(task.status_code) ? null : usdText(task.cost)
  const free = actualUsd !== null && units(actualUsd) === 0n
  const options = optionsOf(sent)
  const unconfirmed = Object.keys(options ?? {}).filter((key) => !Object.hasOwn(task.data, key))
  const receipt = {
    provider: kind,
    requestId,
    taskId: task.id,
    tag: task.data.tag,
    supplier: providerReceipt('dataforseo', task.id, actualUsd),
    statusCode: task.status_code,
    costUsd: actualUsd,
    ...(options && {
      sent: options,
      ...(unconfirmed.length && { unconfirmed }),
    }),
  }
  if (task.status_code !== 20000) {
    const prebill = task.status_code >= 40000 && task.status_code < 50000 && task.status_code !== 40102
    return {
      kind: 'failed',
      issue:
        task.status_code === 40102
          ? 'invalid'
          : (prebill && refusals[task.status_code]) || 'unavailable',
      confirmedUnbilled: prebill && free,
      receipt,
    }
  }

  // An organic SERP may be billable even when Google shows no AI answer.
  const output = readSerpItems(task)
  const rawText = output.joined
  if (!rawText || actualUsd === null) {
    const liveNoAnswer =
      !rawText &&
      actualUsd !== null &&
      !free &&
      live !== undefined &&
      verifiedEmptyLive(live, prompt, kind === 'google_ai_overview' ? 'organic' : 'ai_mode', actualUsd)
    return {
      kind: 'failed',
      issue: 'unavailable',
      confirmedUnbilled: free,
      receipt: {
        ...receipt,
        missing: !rawText ? 'ai_answer' : 'cost',
        ...(liveNoAnswer && { liveNoAnswer }),
      },
    }
  }

  const answer = normalizeAnswer(prompt.brand, output)
  if (!answer) return invalidAnswer(receipt, free)
  return { kind: 'completed', provider: kind, model, ...answer, actualUsd, receipt }
}

export async function askDataForSeoVisibility(
  config: DataForSeoVisibilityConfig,
  kind: 'google_ai_overview' | 'google_ai_mode',
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const spec = VISIBILITY_MODEL_DEFAULTS[kind]
  const model =
    kind === 'google_ai_overview'
      ? (config.overviewModel ?? spec.defaultModel)
      : (config.aiModeModel ?? spec.defaultModel)
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')

  if (config.simulated) {
    const response = cleanResponseText(
      `[Simulated ${kind}] AI search summary mentioning ${prompt.brand} in ${prompt.market}.`,
    )
    return {
      kind: 'completed',
      provider: kind,
      model,
      response,
      citations: ['https://support.google.com/websearch'],
      sources: ['https://developers.google.com/search'],
      followUps: [`${prompt.text} pricing`, `${prompt.text} comparison`],
      brands: extractBrands(response, prompt.brand),
      actualUsd: spec.estimatedUsd,
      receipt: {
        provider: kind,
        requestId,
        tag: requestId,
        simulated: true,
        costUsd: spec.estimatedUsd,
      },
    }
  }

  const locationCode = locationCodes[prompt.market]
  if (!locationCode || origin !== apiOrigin || !(await authorize().catch(() => false))) {
    return { kind: 'failed', issue: 'access', confirmedUnbilled: true }
  }
  const authorization = basicHeader(config)
  // Crawl Foundry checks its own account at the supplier.
  const refusal = isLinkLogin(config.login)
    ? null
    : await liveSearchRefusal(config.login, authorization, spec.maximumUsd, authorize, send)
  if (refusal) return { kind: 'failed', issue: refusal, confirmedUnbilled: true }
  const endpoint =
    kind === 'google_ai_overview'
      ? `${origin}/v3/serp/google/organic/live/advanced`
      : `${origin}/v3/serp/google/ai_mode/live/advanced`

  const taskPayload =
    kind === 'google_ai_overview'
      ? [
          {
            keyword: prompt.text,
            location_code: locationCode,
            language_code: prompt.language,
            depth: 10,
            load_async_ai_overview: true,
            ...unchecked,
            tag: requestId,
          },
        ]
      : [
          {
            keyword: prompt.text,
            location_code: locationCode,
            language_code: prompt.language,
            tag: requestId,
          },
        ]

  const res = await dispatchJsonPost({
    url: endpoint,
    headers: { authorization },
    body: taskPayload,
    authorize,
    send,
    timeoutMs: kind === 'google_ai_overview' ? organicLiveMs : 60_000,
  })
  const sent = ordered(kind) || undefined
  if (!res.ok) return { kind: 'failed', ...res, ...(sent && { receipt: { ...res.receipt, ...sent } }) }

  const refused = Refused.safeParse(res.json).data?.status_code ?? 0
  const issue = refusals[refused]
  if (issue)
    return {
      ...{ kind: 'failed', issue, confirmedUnbilled: true },
      receipt: { provider: kind, requestId, statusCode: refused, ...sent },
    }
  const parsed = ApiResponse.safeParse(res.json)
  const task = parsed.success ? parsed.data.tasks?.[0] : undefined
  if (
    !parsed.success ||
    parsed.data.status_code !== 20000 ||
    !task ||
    task.data.tag !== requestId ||
    !consistentCharge(parsed.data, task) ||
    !matchesOrder(task, sent)
  ) {
    return {
      kind: 'failed',
      issue: 'unavailable',
      confirmedUnbilled: false,
      receipt: { provider: kind, requestId, ...sent },
    }
  }
  return parseSerpTask(kind, model, task, prompt, requestId, sent, res.json)
}

function lookupStandardTask(json: unknown, requestId: string) {
  const listParsed = IdListResponse.safeParse(json)
  if (!listParsed.success || listParsed.data.status_code !== 20000) return null
  // A bounded id_list is neither exhaustive nor necessarily up to date.
  const list = listParsed.data.tasks?.[0]
  if (
    listParsed.data.tasks?.length !== 1 ||
    list?.status_code !== 20000 ||
    !list.result ||
    list.result.length >= 100
  )
    return null
  const matches = list.result.filter(
    (item) => item.metadata?.tag === requestId || item.tag === requestId,
  )
  if (matches.length !== 1) return null
  const match = matches[0]!
  // Live delivers the result synchronously. An ID-list entry alone cannot
  // prove what was returned, and task_get belongs to the Standard workflow.
  if (
    match.metadata?.function === 'live' ||
    match.url?.split('/').includes('live') ||
    (match.status !== undefined && match.status !== '20000') ||
    (match.status_code !== undefined && match.status_code !== 20000) ||
    list.result.filter((item) => item.id === match.id).length !== 1 ||
    (match.tag !== undefined && match.tag !== requestId) ||
    (match.metadata?.tag !== undefined && match.metadata.tag !== requestId)
  )
    return null
  return match
}

// Reconcile an interrupted/unresolved DataForSEO call using read-only id_list +
// task_get endpoints so an uncertain POST never causes a duplicate paid submission.
export async function reconcileDataForSeoVisibility(
  config: DataForSeoVisibilityConfig,
  kind: 'google_ai_overview' | 'google_ai_mode',
  prompt: Prompt,
  requestId: string,
  startedAtMs: number,
  authorize: () => Promise<boolean>,
  send?: Transport,
  // The stored receipt of this order. Without it the order is older than the rule or was interrupted.
  sent?: SentOptions,
): Promise<ProviderOutcome | 'pending'> {
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')
  const model =
    kind === 'google_ai_overview'
      ? (config.overviewModel ?? VISIBILITY_MODEL_DEFAULTS.google_ai_overview.defaultModel)
      : (config.aiModeModel ?? VISIBILITY_MODEL_DEFAULTS.google_ai_mode.defaultModel)

  if (config.simulated) {
    return {
      kind: 'failed',
      issue: 'unavailable',
      confirmedUnbilled: true,
      receipt: { provider: kind, requestId, tag: requestId, reconciled: true },
    }
  }

  const from = new Date(startedAtMs - 60_000).toISOString().slice(0, 19).replace('T', ' ')
  const to = new Date(startedAtMs + 600_000).toISOString().slice(0, 19).replace('T', ' ')
  const idList = await dispatchJsonPost({
    url: `${origin}/v3/serp/id_list`,
    headers: { authorization: basicHeader(config) },
    body: [{ datetime_from: from, datetime_to: to, limit: 100, include_metadata: true }],
    authorize,
    send,
  })
  if (!idList.ok) return 'pending'
  const match = lookupStandardTask(idList.json, requestId)
  if (!match) return 'pending'
  const getPath =
    kind === 'google_ai_overview'
      ? `${origin}/v3/serp/google/organic/task_get/advanced/${encodeURIComponent(match.id)}`
      : `${origin}/v3/serp/google/ai_mode/task_get/advanced/${encodeURIComponent(match.id)}`
  const taskGet = await dispatchJsonGet({
    url: getPath,
    headers: { authorization: basicHeader(config) },
    authorize,
    send,
  })
  if (!taskGet.ok) return 'pending'
  const getParsed = ApiResponse.safeParse(taskGet.json)
  const task =
    getParsed.success && getParsed.data.status_code === 20000 ? getParsed.data.tasks?.[0] : undefined
  if (!task || task.id !== match.id || task.data.tag !== requestId || !matchesOrder(task, sent))
    return 'pending'
  // A fallback list price is not evidence of this particular charge.
  const cost = usdText(task.cost)
  if (cost === null) return 'pending'
  if (match.cost !== undefined) {
    if (!listedAmountMatches(String(match.cost), cost)) return 'pending'
  }
  const outcome = parseSerpTask(kind, model, task, prompt, requestId, sent)
  if (outcome.kind === 'failed' && (!outcome.confirmedUnbilled || units(cost) !== 0n)) return 'pending'
  return outcome
}
