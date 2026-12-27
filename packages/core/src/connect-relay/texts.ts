import { z } from 'zod'
import type { PlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { maximumRequestUsd, priceProof } from '../agent-model-catalog.ts'
import { briefLines, briefRequest, briefSize } from '../company-brief-model.ts'
import { answerRequest, answerText, reviewSize } from '../review-model.ts'
import { groupSize, knowledgeRequest, verifiedStatements } from '../knowledge-text.ts'
import type { ChatOutcome, ChatRequest } from '../providers/agent-models.ts'
import type { TextSize } from '../text-request.ts'

const fields = {
  language: z.enum(['de', 'en']),
  model: z.string().min(1).max(100),
  priceHash: z.string().regex(/^[a-f0-9]{64}$/),
}
const page = { title: z.string().max(2000), description: z.string().max(4000) }
const brief = z.strictObject({
  ...fields,
  data: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('document'), data: z.string().min(1).max(12000) }),
    z.strictObject({
      kind: z.literal('page'),
      data: z.strictObject({
        ...page,
        url: z.string().max(2000),
        text: z.string().max(24000),
      }),
    }),
    z.strictObject({
      kind: z.literal('website'),
      data: z.strictObject({
        website: z.string().max(253),
        pages: z.array(z.strictObject({ ...page, path: z.string().max(4000) })).max(40),
        searches: z.array(z.string().max(2100)).max(20),
      }),
    }),
  ]),
})
const review = z.strictObject({
  ...fields,
  data: z.strictObject({
    known: z.strictObject({
      brand: z.string().max(500),
      facts: z
        .array(
          z.strictObject({
            about: z.enum(['rule', 'tone', 'brand', 'offer', 'fact']),
            text: z.string().max(600),
          }),
        )
        .max(100),
    }),
    review: z.strictObject({
      rating: z.number().min(0).max(5).nullable(),
      text: z.string().max(5200).nullable(),
      published: z.string().max(5200).nullable(),
      previous: z.string().max(4096).nullable(),
    }),
  }),
})
const knowledge = z.strictObject({
  ...fields,
  data: z
    .array(z.strictObject({ path: PagePath, text: z.string().min(1).max(5500) }))
    .min(1)
    .max(10),
})
export const textBodies = {
  'text/brief': brief,
  'text/review': review,
  'text/knowledge': knowledge,
}
export type TextRequest = {
  [P in keyof typeof textBodies]: { path: P; body: z.infer<(typeof textBodies)[P]> }
}[keyof typeof textBodies]

function prepare(path: string, raw: unknown) {
  if (path === 'text/brief') {
    const body = brief.safeParse(raw).data
    return (
      body && {
        body,
        size: briefSize,
        request: briefRequest(body.model, body.data, body.language),
        accept: briefLines,
      }
    )
  }
  if (path === 'text/review') {
    const body = review.safeParse(raw).data
    if (!body) return
    const { known, review: item } = body.data
    return {
      body,
      size: reviewSize,
      request: answerRequest(body.model, known, item, body.language),
      accept: (outcome: ChatOutcome) => answerText(outcome, known, item),
    }
  }
  if (path !== 'text/knowledge') return
  const body = knowledge.safeParse(raw).data
  if (!body) return
  const request = knowledgeRequest(body.model, body.data, body.language)
  return {
    body,
    size: groupSize,
    request,
    accept: (outcome: ChatOutcome) => {
      if (!outcome.ok || outcome.toolCalls.length) return null
      return verifiedStatements(outcome.text, body.data, true)
    },
  }
}

// Reserve one token per UTF-8 byte plus the chat framing.
const inputBytes = (size: TextSize) => Math.floor(size.chars / 3)
export const textInputTokens = (size: TextSize) => inputBytes(size) + 64
const fits = ({ request, size }: { request: ChatRequest; size: TextSize }) =>
  Buffer.byteLength(JSON.stringify(request)) <= inputBytes(size)

// Keep the first pages and the highest priority facts. Never split a fact or a surrogate pair.
function portion(data: z.infer<typeof brief>['data'] | z.infer<typeof review>['data'], limit: number) {
  const cut = (value: string) => value.slice(0, limit).toWellFormed()
  const count = Math.floor(limit / 128)
  if ('review' in data) {
    const { known, review: item } = data
    return {
      known: { brand: cut(known.brand), facts: known.facts.slice(0, count) },
      review: {
        rating: item.rating,
        text: item.text && cut(item.text),
        published: item.published && cut(item.published),
        previous: item.previous && cut(item.previous),
      },
    }
  }
  const { kind, data: source } = data
  if (kind === 'document') return { kind, data: cut(source) }
  if (kind === 'page')
    return {
      kind,
      data: {
        url: cut(source.url),
        title: cut(source.title),
        description: cut(source.description),
        text: cut(source.text),
      },
    }
  return {
    kind,
    data: {
      website: cut(source.website),
      pages: source.pages.slice(0, count + 1).map((page) => ({
        path: cut(page.path),
        title: cut(page.title),
        description: cut(page.description),
      })),
      searches: source.searches.slice(0, count).map(cut),
    },
  }
}

export function fitTextBody(path: 'text/brief' | 'text/review', raw: unknown) {
  const body = textBodies[path].safeParse(raw).data
  if (!body) return null
  const full = prepare(path, body)
  if (full && fits(full)) return body
  let low = 1
  let high = inputBytes(path === 'text/brief' ? briefSize : reviewSize)
  let best: typeof full
  while (low <= high) {
    const limit = Math.floor((low + high) / 2)
    const task = prepare(path, { ...body, data: portion(body.data, limit) })
    if (task && fits(task)) {
      best = task
      low = limit + 1
    } else high = limit - 1
  }
  return best?.body
}

// Only this process selects the route, instructions, tools and output limit.
export function textLine(path: string, raw: unknown, catalog: PlatformCatalog | null) {
  const task = prepare(path, raw)
  if (!task || !fits(task)) return null
  const entry = catalog?.models.find((m) => m.model === task.body.model)
  if (
    !entry ||
    entry.storage.kind !== 'none' ||
    entry.price.route?.storage !== 'none' ||
    priceProof(entry.price).hash !== task.body.priceHash
  )
    return null
  const { size, request, accept } = task
  const input = textInputTokens(size)
  if (input + size.tokens > entry.contextTokens) return null
  const maximumUsd = maximumRequestUsd(entry.price, input, size.tokens)
  return { tags: [], maximumUsd, text: { price: entry.price, request, accept } }
}
export type TextLine = NonNullable<ReturnType<typeof textLine>>['text']
