import { z } from 'zod'
import type { PartReply, RefusalReason } from '@crawlfoundry/contracts/connect-link'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { AppProvider, VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import type { visibilityApp } from '@crawlfoundry/database'
import { checkRelay } from '../connect-relay/checks.ts'
import { isLinkLogin } from '../connect-relay/account.ts'
import { decimal, units } from '../amount.ts'
import type { PurchaseChannel } from '../wallet-purchase.ts'
import { answerText, scraped } from './dataforseo-ai-tools.ts'
import { appAnswerAccount, type Refusal } from './dataforseo-client.ts'
import { appProducts, locationCodes } from './dataforseo-products.ts'
import { invoiceJson, taskId } from './dataforseo-protocol.ts'
import { encodePhrase, rejected } from './keyword-data-protocol.ts'
import { ProviderResponse, asJson, type Transport } from './provider-http.ts'
import { buildProviderOffer } from './visibility-models.ts'
import { cleanFollowUps, cleanResponseText, partitionLinks } from './visibility-normalize.ts'

type Queue = visibilityApp.AppQueue
type Question = visibilityApp.AppQuestion

// The account that orders answers from the apps, known by the hash of its login. A member agrees to
// one account, so another one never sends or fetches for that approval.
export type AppAccount = {
  hash: string
  login: string
  password: string
  eurPerUsd: string
  priceVersion: number
  validUntil: number | null
  simulated?: boolean | undefined
  connect?: boolean
  // The price permission of the operator. Missing where the balance of the customer pays.
  binding?: Record<string, unknown> | undefined
}

// Schedules wait in the standard queue, a person who measures now gets the faster and dearer one.
// Server and worker build the same offer from the same account.
export function appOffer(
  account: Omit<AppAccount, 'login' | 'password'>,
  provider: AppProvider,
  queue: Queue,
  options: { channel: PurchaseChannel; priceVersion: number | null },
): VisibilityOffer {
  const usd = appProducts[provider][queue]
  return buildProviderOffer({
    provider,
    ...(account.connect && { via: 'connect' as const }),
    ...(account.binding && { payer: 'operator' as const }),
    channel: options.channel,
    estimatedUsd: usd,
    maximumUsd: usd,
    eurPerUsd: account.eurPerUsd,
    priceVersion: options.priceVersion,
    validUntil: account.validUntil,
    profileInput: {
      provider,
      queue,
      account: account.hash,
      priceVersion: account.priceVersion,
      simulated: account.simulated === true,
    },
  })
}

// ---- Protocol ----
const data = z.object({
  api: z.string(),
  function: z.string(),
  se: z.string(),
  keyword: z.string().max(8000),
  location_code: z.int(),
  language_code: z.string(),
  tag: z.string().nullish(),
  priority: z.int().nullish(),
  force_web_search: z.boolean().nullish(),
})
const task = z.object({
  id: taskId,
  status_code: z.int().min(10000).max(60000),
  cost: DecimalAmount,
  data: z.unknown(),
  result_count: z.int().nonnegative().nullish(),
  result: z.array(z.unknown()).nullish(),
})
const envelope = z.object({
  status_code: z.int(),
  cost: DecimalAmount,
  tasks_count: z.int().nonnegative().optional(),
  tasks: z.array(z.unknown()).max(100).nullish(),
})

const flat = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim()
const priorities = { standard: 1, priority: 2 } as const

// The receipt must describe exactly this order. Null: it belongs to something else. The supplier does
// not document that it repeats the queue and the search switch, so a missing one is only noted.
function described(raw: unknown, provider: AppProvider, queue: Queue, question: Question) {
  const found = data.safeParse(raw).data
  if (!found) return null
  const { engine } = appProducts[provider]
  // The receipt of an order says chatgpt, the one of an answer chat_gpt.
  const engines: string[] = provider === 'chatgpt_app' ? [engine, 'chatgpt'] : [engine]
  const asked = flat(found.keyword)
  if (
    found.api !== 'ai_optimization' ||
    found.function !== 'llm_scraper' ||
    !engines.includes(found.se) ||
    (asked !== flat(question.text) && asked !== flat(encodePhrase(question.text))) ||
    found.location_code !== locationCodes[question.market] ||
    found.language_code !== question.language ||
    (found.tag != null && found.tag !== question.answer) ||
    (found.priority != null && found.priority !== priorities[queue]) ||
    found.force_web_search === true
  )
    return null
  return {
    tag: found.tag ?? null,
    missing: [
      ...(found.priority == null ? ['priority'] : []),
      ...(provider === 'chatgpt_app' && found.force_web_search == null ? ['force_web_search'] : []),
    ],
  }
}

// The reason the database keeps for a refused question: the matching HTTP status.
function refusalStatus(code: number) {
  if (code === 40202 || code === 40209) return 429
  if (code === 40200 || code === 40203 || code === 40210) return 402
  if (code >= 40100 && code < 40200) return 401
  return code >= 40200 && code < 40300 ? 403 : 400
}

export type AppSubmission =
  | { state: 'receipt'; tasks: visibilityApp.AppReceipt[] }
  | { state: 'refused'; http: number; code?: number }
  | { state: 'unclear' }
const unclear = { state: 'unclear' } as const
const retry = { state: 'refused', http: 429 } as const

function relayRefusal(reason: RefusalReason): AppSubmission {
  if (reason === 'balance') return { state: 'refused', http: 402 }
  if (reason === 'link' || reason === 'blocked') return { state: 'refused', http: 403 }
  return retry
}

function relayReceipt(
  reply: PartReply,
  provider: AppProvider,
  queue: Queue,
  questions: readonly Question[],
): AppSubmission {
  if (reply.state === 'answered') return readReceipt(reply.answer, provider, queue, questions)
  if (reply.state === 'refused') return relayRefusal(reply.reason)
  return reply.state === 'failed' && reply.free ? retry : unclear
}

function readReceipt(
  raw: string,
  provider: AppProvider,
  queue: Queue,
  questions: readonly Question[],
): AppSubmission {
  const body = envelope.parse(invoiceJson(raw))
  const rows = body.tasks ?? []
  if (body.status_code !== 20000) {
    const http = refusalStatus(body.status_code)
    const certain = rejected(body) && !rows.length && http !== 400
    return certain ? { state: 'refused', http, code: body.status_code } : unclear
  }
  if (rows.length !== questions.length || (body.tasks_count ?? rows.length) !== rows.length)
    return unclear
  const found = rows.map((row) => task.parse(row))
  const tagOf = (row: z.infer<typeof task>) =>
    z.object({ tag: z.string() }).safeParse(row.data).data?.tag ?? null
  const tags = found.map(tagOf)
  // Without any tag the order counts, but only when every single question matches its place.
  const tagged = tags.some((tag) => tag !== null)
  const byTag = new Map(found.map((row, i) => [tags[i], row]))
  if ((tagged && byTag.size !== rows.length) || new Set(found.map((r) => r.id)).size !== rows.length)
    return unclear
  const price = units(appProducts[provider][queue])
  let total = 0n
  const receipts: visibilityApp.AppReceipt[] = []
  for (const [i, question] of questions.entries()) {
    const row = tagged ? byTag.get(question.answer) : found[i]
    const order = row && described(row.data, provider, queue, question)
    if (!row || !order) return unclear
    total += units(row.cost)
    if (rejected(row)) {
      const code = row.status_code
      receipts.push({ answer: question.answer, code, http: refusalStatus(code) })
      continue
    }
    if (row.status_code !== 20100 || row.result?.length || units(row.cost) > price) return unclear
    receipts.push({ answer: question.answer, id: row.id, usd: row.cost, missing: order.missing })
  }
  return total === units(body.cost) ? { state: 'receipt', tasks: receipts } : unclear
}

export type AppReading =
  | { state: 'pending' }
  | { state: 'complete'; answer: visibilityApp.AppAnswer; issue: 'empty' | 'invalid' | null }
const pending = { state: 'pending' } as const

const page = scraped.extend({
  search_results: z
    .array(z.object({ url: z.string().max(16384).nullish() }))
    .max(2000)
    .nullish(),
})
function readAnswer(
  raw: string,
  provider: AppProvider,
  queue: Queue,
  question: visibilityApp.OrderedQuestion,
): AppReading {
  const body = envelope.parse(invoiceJson(raw))
  const row = task.parse(body.tasks?.[0])
  // Every other code only says that there is no answer yet. It is never an empty answer.
  if (body.status_code !== 20000 || body.tasks?.length !== 1 || row.status_code !== 20000) return pending
  const order = described(row.data, provider, queue, question)
  if (!order || row.id !== question.providerId || row.result?.length !== 1) return pending
  const result = page.safeParse(row.result[0]).data
  if (!result || result.markdown === undefined)
    return { state: 'complete', answer: { receipt: { provider } }, issue: 'invalid' }
  const observed = Date.parse((result.datetime ?? '').replace(' +00:00', 'Z').replace(' ', 'T'))
  const receipt = {
    provider,
    // Only noted. The amount of the order counts, the documentation contradicts itself here.
    reportedUsd: row.cost,
    ...(result.model && { model: result.model.slice(0, 100) }),
    ...(observed > 0 && { observedAt: observed }),
    ...(order.missing.length && { unconfirmed: order.missing }),
  }
  const text = answerText(result.markdown, 2_000_000)
  if (!text) return { state: 'complete', answer: { receipt }, issue: 'empty' }
  const cited = (result.sources ?? []).map((source) => source.url)
  const links = partitionLinks(
    cited,
    (result.search_results ?? []).map((source) => source.url),
  )
  const followUps = cleanFollowUps(result.fan_out_queries ?? [])
  const response = cleanResponseText(text)
  const shortened = [
    ...(response.length < text.length ? ['response'] : []),
    ...(links.citations.length === 50 && cited.length > 50 ? ['citations'] : []),
    ...(links.sources.length === 50 && (result.search_results?.length ?? 0) > 50 ? ['sources'] : []),
    ...(followUps.length === 25 && (result.fan_out_queries?.length ?? 0) > 25 ? ['followUps'] : []),
  ]
  return {
    state: 'complete',
    answer: {
      response,
      ...links,
      followUps,
      receipt: {
        ...receipt,
        ...(shortened.length && { shortened }),
        ...(shortened.includes('response') && { wholeWords: true }),
      },
    },
    issue: null,
  }
}

const listed = z.object({ id: taskId, tag: z.string() })

export type AppSupplier = ReturnType<typeof appSupplier>
export function appSupplier(
  account: Pick<AppAccount, 'login' | 'password'>,
  override?: Transport,
  relay?: visibilityApp.Relay,
  createClient = checkRelay,
) {
  const service = isLinkLogin(account.login) ? null : appAnswerAccount(account, override)
  const client = !service && relay ? createClient(account.password) : null
  return {
    // Whether the account sells one full call at the known price.
    covers: (
      provider: AppProvider,
      queue: Queue,
      authorize: () => Promise<boolean>,
    ): Promise<Refusal | null> =>
      service
        ? service.covers(provider, decimal(units(appProducts[provider][queue]) * 100n), authorize)
        : Promise.resolve(null),

    async collect(provider: AppProvider, queue: Queue, questions: readonly Question[]) {
      if (!client || !relay) return unclear
      const { operation, part } = relay
      try {
        const reply = await client.part({ action: 'fetch', operation, part })
        if (reply.state === 'refused' && (reply.reason === 'unknown' || reply.reason === 'closed'))
          return unclear
        return relayReceipt(reply, provider, queue, questions)
      } catch {
        // A failed lookup cannot rule out a previous purchase.
        return unclear
      }
    },

    // Opening reserves funds. Only the subsequent send can buy a part.
    async submit(
      provider: AppProvider,
      queue: Queue,
      questions: readonly Question[],
      authorize?: () => Promise<boolean>,
    ): Promise<AppSubmission> {
      const { body } = asJson(
        questions.map((question) => ({
          keyword: encodePhrase(question.text),
          location_code: locationCodes[question.market],
          language_code: question.language,
          priority: priorities[queue],
          tag: question.answer,
          // People ask the app without this switch. It would measure something else.
          ...(provider === 'chatgpt_app' && { force_web_search: false }),
        })),
      )
      if (service && !relay) {
        try {
          return readReceipt(await service.submit(provider, body), provider, queue, questions)
        } catch (error) {
          return error instanceof ProviderResponse && [401, 402, 403, 429].includes(error.status)
            ? { state: 'refused', http: error.status }
            : unclear
        }
      }
      if (!client || !relay) return unclear
      const { operation, part, usd, maximumCents, priceVersion } = relay
      try {
        const opened = await client.open({
          operation,
          product: 'visibility_app',
          supplier: 'dataforseo',
          usd,
          maximumCents,
          priceVersion,
        })
        if (opened.state !== 'open') return relayRefusal(opened.reason)
        if (!(await authorize?.())) return { state: 'refused', http: 403 }
      } catch {
        return retry
      }
      try {
        const reply = await client.part(
          {
            action: 'send',
            operation,
            part,
            path: appProducts[provider].path + '/task_post',
            body: JSON.parse(body),
          },
          () => Promise.resolve(false),
        )
        return relayReceipt(reply, provider, queue, questions)
      } catch {
        return unclear
      }
    },

    async read(
      provider: AppProvider,
      queue: Queue,
      question: visibilityApp.OrderedQuestion,
      authorize: () => Promise<boolean>,
    ): Promise<AppReading> {
      try {
        if (client && relay && (await authorize())) {
          const { operation, part } = relay
          const reply = await client.part({ action: 'read', operation, part, task: question.providerId })
          return reply.state === 'answered'
            ? readAnswer(reply.answer, provider, queue, question)
            : pending
        }
        if (!service || relay) return pending
        const raw = await service.read(provider, question.providerId, authorize)
        return readAnswer(raw, provider, queue, question)
      } catch {
        return pending
      }
    },

    // Finished answers that nobody fetched yet, by our own tag. Orders of others are ignored.
    async find(provider: AppProvider, answers: readonly string[], authorize: () => Promise<boolean>) {
      try {
        if (!service || relay) return []
        const body = envelope
          .extend({ tasks: z.tuple([z.object({ result: z.array(z.unknown()).nullish() })]) })
          .parse(invoiceJson(await service.finished(provider, authorize)))
        const ids = new Map<string, string | null>()
        for (const row of body.tasks[0].result ?? []) {
          const found = listed.safeParse(row).data
          if (!found || !answers.includes(found.tag)) continue
          // Two orders under one tag prove nothing.
          ids.set(found.tag, ids.has(found.tag) && ids.get(found.tag) !== found.id ? null : found.id)
        }
        return [...ids].flatMap(([answer, id]) => (id ? [{ answer, id }] : []))
      } catch {
        return []
      }
    },
  }
}
