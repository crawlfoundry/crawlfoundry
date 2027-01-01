import { validQuestions } from './question-delivery.ts'
import { toolPaths } from './dataforseo-lookup.ts'
import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { digest } from '../digest.ts'
import type { AiToolRequest } from './dataforseo-ai-tools.ts'
import { free, invoiceJson, taskId, unbilledFault } from './dataforseo-protocol.ts'
import { apiRoot, organicLiveMs, products } from './dataforseo-products.ts'
import { listedStatus } from './dataforseo-lookup.ts'
import type { MarketSupplier } from './market-supplier.ts'
import { asJson, providerHttp, transportFor, type Transport } from './provider-http.ts'

// One paid request of an AI tool. A live answer cannot be fetched again, so whatever is
// unclear stays unclear until its receipt shows up.
// Not confirmed with a real request yet: the receipt list of ai_optimization and
// content_analysis, and code 40102 for "no result". Check both before the first sale.
export type AiReply =
  // Sent, but no answer that proves anything.
  | { state: 'unclear' }
  // The supplier failed and stated a cost of zero.
  | { state: 'unbilled' }
  // value is null when the supplier states that there is nothing.
  | { state: 'answered'; usd: string; task: string; value: unknown }
  | { state: 'rejected'; usd: string; task: string }

const task = z.object({
  id: taskId,
  path: z.array(z.string()),
  cost: DecimalAmount,
  status_code: z.int(),
  data: z.looseObject({ tag: z.string() }),
  result: z.array(z.unknown()).nullish(),
})
const envelope = z.object({ status_code: z.literal(20000), tasks: z.tuple([task]) })
const answerMs = 60_000

function authorization(config: MarketSupplier) {
  const { login, password } = config.dataforseo!
  return 'Basic ' + Buffer.from(login + ':' + password).toString('base64')
}
const connect = (config: MarketSupplier, authorize: () => Promise<boolean>, send?: Transport) => {
  return (path: string, body: unknown) => {
    const timeout = path === products.liveSerp.path ? organicLiveMs : answerMs
    const transport = send
      ? transportFor(authorize)(send)
      : providerHttp(undefined, timeout, true, authorize)
    const { headers, ...rest } = asJson(body)
    return transport({
      url: apiRoot + path,
      method: 'POST',
      ...rest,
      headers: { ...headers, authorization: authorization(config) },
    })
  }
}

// `authorize` records the request right before it leaves and may still refuse.
export async function askAi(
  config: MarketSupplier,
  request: AiToolRequest,
  tag: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
  linked = false,
): Promise<AiReply> {
  const { path, body } = request
  try {
    // The digest distinguishes tool prices from older visibility requests.
    const mark = linked ? digest(tag) : tag
    const tasks = [{ ...body[0], tag: mark }]
    if (linked && !send) throw new Error('Missing relay transport')
    const raw = linked
      ? await transportFor(authorize)(send)({ url: apiRoot + path, method: 'POST', ...asJson(tasks) })
      : await connect(config, authorize, send)(path, tasks)
    if (unbilledFault(raw)) return { state: 'unbilled' }
    const [item] = envelope.parse(invoiceJson(raw)).tasks
    if (item.data.tag !== mark || item.path.join('/') !== 'v3/' + path) return { state: 'unclear' }
    if ([20100, 40601, 40602].includes(item.status_code)) return { state: 'unclear' }
    const proof = { usd: item.cost, task: item.id }
    if (
      path === products.liveSerp.path &&
      item.data.resolve_goto_urls !== undefined &&
      item.data.resolve_goto_urls !== true
    )
      return { state: 'rejected', ...proof }
    if (path === toolPaths.storedAnswers && !validQuestions(tasks, raw))
      return { state: 'rejected', ...proof }
    if (item.status_code === 40102) return { state: 'answered', ...proof, value: null }
    if (item.status_code !== 20000) return { state: 'rejected', ...proof }
    return { state: 'answered', ...proof, value: item.result?.[0] ?? null }
  } catch {
    return { state: 'unclear' }
  }
}

const row = z.object({
  id: taskId,
  status: listedStatus,
  cost: DecimalAmount,
  metadata: z.record(z.string(), z.unknown()),
})
const list = z.object({
  ...free,
  tasks: z.tuple([z.object({ ...free, result: z.array(z.unknown()).max(999).nullable() })]),
})
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
// Free. It proves what a lost answer cost, never what it said.
export async function findAiReceipt(
  config: MarketSupplier,
  path: string,
  tag: string,
  sentAt: number,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<{ usd: string; task: string } | null> {
  try {
    const raw = await connect(
      config,
      authorize,
      send,
    )(path.split('/')[0]! + '/id_list', [
      {
        datetime_from: utc(sentAt - 120_000),
        datetime_to: utc(Math.min(Date.now(), sentAt + 600_000)),
        limit: 1000,
        include_metadata: true,
      },
    ])
    const found = (list.parse(invoiceJson(raw)).tasks[0].result ?? []).flatMap((entry) => {
      const { data } = row.safeParse(entry)
      return data?.metadata.tag === tag ? [data] : []
    })
    const [line] = found
    return found.length === 1 && line && ['20000', '40102'].includes(line.status)
      ? { usd: line.cost, task: line.id }
      : null
  } catch {
    return null
  }
}
