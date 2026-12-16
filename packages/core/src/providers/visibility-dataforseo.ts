import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { locationCodes } from './dataforseo-products.ts'
import { VISIBILITY_MODEL_DEFAULTS } from './visibility-models.ts'
import {
  cleanFollowUps,
  cleanResponseText,
  dispatchJsonGet,
  dispatchJsonPost,
  extractBrands,
  partitionLinks,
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

const DEFAULT_ORIGIN = 'https://api.dataforseo.com'

const RefSchema = z.object({
  url: z.string().optional(),
  title: z.string().optional(),
  domain: z.string().optional(),
  text: z.string().optional(),
})

const NestedAiComponent = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  markdown: z.string().optional(),
  references: z.array(RefSchema).optional(),
})

const SerpItem = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
  text: z.string().optional(),
  markdown: z.string().optional(),
  asynchronous_ai_overview: z.boolean().optional(),
  references: z.array(RefSchema).optional(),
  items: z
    .array(
      z.object({
        type: z.string().optional(),
        title: z.string().optional(),
        text: z.string().optional(),
        markdown: z.string().optional(),
        url: z.string().optional(),
        references: z.array(RefSchema).optional(),
        components: z.array(NestedAiComponent).optional(),
      }),
    )
    .optional(),
})

const TaskSchema = z.object({
  id: z.string().optional(),
  status_code: z.int(),
  status_message: z.string().optional(),
  cost: z.union([z.number(), z.string()]).optional(),
  data: z.object({ tag: z.string().optional() }).optional(),
  result: z
    .array(
      z.object({
        keyword: z.string().optional(),
        items: z.array(SerpItem).optional(),
      }),
    )
    .nullable()
    .optional(),
})

const ApiResponse = z.object({
  status_code: z.int(),
  tasks: z.array(TaskSchema).optional(),
})

const IdListResponse = z.object({
  status_code: z.int(),
  tasks: z
    .array(
      z.object({
        status_code: z.int(),
        result: z
          .array(
            z.object({
              id: z.string(),
              tag: z.string().optional(),
              status_code: z.int().optional(),
              cost: z.union([z.number(), z.string()]).optional(),
              metadata: z.object({ tag: z.string().optional() }).optional(),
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

function parseSerpTask(
  kind: 'google_ai_overview' | 'google_ai_mode',
  model: string,
  task: z.infer<typeof TaskSchema>,
  prompt: Prompt,
  requestId: string,
): ProviderOutcome {
  if (task.status_code !== 20000) {
    const prebill = task.status_code >= 40000 && task.status_code < 50000 && task.status_code !== 40102
    return {
      kind: 'failed',
      issue: task.status_code === 40102 ? 'invalid' : 'unavailable',
      confirmedUnbilled: prebill,
      receipt: { provider: kind, requestId, taskId: task.id, statusCode: task.status_code },
    }
  }

  const items = task.result?.[0]?.items ?? []
  const textChunks: string[] = []
  const rawCitations: string[] = []
  const rawSources: string[] = []
  const rawFollowUps: string[] = []
  const extraBrands: string[] = []

  for (const item of items) {
    if (item.type === 'ai_overview') {
      if (item.markdown) textChunks.push(item.markdown)
      else if (item.text) textChunks.push(item.text)
      for (const ref of item.references ?? []) {
        if (ref.url) rawCitations.push(ref.url)
      }
      for (const sub of item.items ?? []) {
        if (sub.markdown) textChunks.push(sub.markdown)
        else if (sub.text) textChunks.push(sub.text)
        for (const ref of sub.references ?? []) {
          if (ref.url) rawCitations.push(ref.url)
        }
        for (const comp of sub.components ?? []) {
          if (comp.markdown) textChunks.push(comp.markdown)
          else if (comp.text) textChunks.push(comp.text)
          for (const ref of comp.references ?? []) {
            if (ref.url) rawCitations.push(ref.url)
          }
        }
      }
    } else if (item.type === 'organic') {
      if (item.url) rawSources.push(item.url)
      if (item.title && kind === 'google_ai_mode') extraBrands.push(item.title)
    } else if (item.type === 'people_also_ask' || item.type === 'related_searches') {
      for (const sub of item.items ?? []) {
        if (sub.title) rawFollowUps.push(sub.title)
        else if (sub.text) rawFollowUps.push(sub.text)
      }
    }
  }

  const rawText =
    textChunks.join('\n\n').trim() ||
    items
      .filter((i) => i.type === 'organic' && i.title)
      .slice(0, 5)
      .map((i) => `${i.title ?? ''} (${i.url ?? ''})`)
      .join('\n')
      .trim()

  if (!rawText) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: kind, requestId, taskId: task.id ?? null },
    }
  }

  let response: string
  try {
    response = cleanResponseText(rawText)
  } catch {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: kind, requestId, taskId: task.id ?? null },
    }
  }

  const { citations, sources } = partitionLinks(rawCitations, rawSources)
  const costParsed = task.cost !== undefined ? DecimalAmount.safeParse(String(task.cost)) : null
  const actualUsd = costParsed?.success
    ? costParsed.data
    : (VISIBILITY_MODEL_DEFAULTS[kind].unitFeeUsd ?? '0.004')

  return {
    kind: 'completed',
    provider: kind,
    model,
    response,
    citations,
    sources,
    followUps: cleanFollowUps(rawFollowUps),
    brands: extractBrands(response, prompt.brand, extraBrands),
    actualUsd,
    receipt: {
      provider: kind,
      requestId,
      taskId: task.id ?? null,
      tag: task.data?.tag ?? requestId,
      costUsd: actualUsd,
    },
  }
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
    headers: { authorization: basicHeader(config) },
    body: taskPayload,
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', ...res }

  const parsed = ApiResponse.safeParse(res.json)
  const task = parsed.success ? parsed.data.tasks?.[0] : undefined
  if (!parsed.success || parsed.data.status_code !== 20000 || !task) {
    return {
      kind: 'failed',
      issue: 'unavailable',
      confirmedUnbilled: false,
      receipt: { provider: kind, requestId, tag: requestId },
    }
  }
  return parseSerpTask(kind, model, task, prompt, requestId)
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
    body: [{ datetime_from: from, datetime_to: to, limit: 100 }],
    authorize,
    send,
  })
  if (!idList.ok) return 'pending'
  const listParsed = IdListResponse.safeParse(idList.json)
  if (!listParsed.success || listParsed.data.status_code !== 20000) return 'pending'
  const entries = listParsed.data.tasks?.[0]?.result ?? []
  const match = entries.find((item) => (item.metadata?.tag ?? item.tag) === requestId)
  if (!match) {
    return {
      kind: 'failed',
      issue: 'unavailable',
      confirmedUnbilled: true,
      receipt: { provider: kind, requestId, tag: requestId, notFoundInIdList: true },
    }
  }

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
  const task = getParsed.success ? getParsed.data.tasks?.[0] : undefined
  if (!task) return 'pending'
  return parseSerpTask(kind, model, task, prompt, requestId)
}
