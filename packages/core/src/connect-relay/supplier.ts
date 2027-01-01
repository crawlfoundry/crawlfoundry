import { validQuestions } from '../providers/question-delivery.ts'
import { isDeepStrictEqual } from 'node:util'
import { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import { discoveryOrder, read as readDiscovery } from '../providers/dataforseo-discovery.ts'
import { googleQuestionFields } from '../providers/dataforseo-questions.ts'
import { openRouterChat, type PriceRefresh } from '../providers/agent-models.ts'
import type { AgentLine } from './agents.ts'
import type { TextLine } from './texts.ts'
import { z } from 'zod'
import type { CreditTariff } from '@crawlfoundry/contracts/supplier-contract'
import { ExportRequest, exportPath, exportReceipt } from '../ranking-sale.ts'
import { seRankingHttp, seRankingPost } from '../providers/seranking.ts'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { digest } from '../digest.ts'
import { decimal, units } from '../amount.ts'
import { aiUnitUsd } from '../ai-check-plan.ts'
import { findReceipts, toolPaths } from '../providers/dataforseo-lookup.ts'
import { questionMarkets } from '../providers/dataforseo-questions.ts'
import { free, invoiceJson, taskId } from '../providers/dataforseo-protocol.ts'
import {
  apiRoot,
  organicLiveMs,
  appPosts,
  locationCodes,
  mapsResultRoot,
  products,
  resultRoot,
  reviewsResultRoot,
} from '../providers/dataforseo-products.ts'
import { toolAt } from './catalogue.ts'
import { asJson, providerHttp, ProviderResponse, type Transport } from '../providers/provider-http.ts'
import { receiptJson, usageJson } from '../providers/receipt-json.ts'
import { externalId, usdText } from '../providers/receipt.ts'
import type { RelayConfig } from './config.ts'
import type { connectLinks } from '@crawlfoundry/database'

type Part = connectLinks.Part
type Receipt = connectLinks.Receipt
type Supplier = Part['supplier']
const chatUrl = 'https://openrouter.ai/api/v1/chat/completions'
export type Outcome =
  | {
      state: 'answered'
      costUsd: string
      credits?: number
      receipts: Receipt[]
      answer: string
      tokens?: { inputTokens: number; outputTokens: number }
    }
  | { state: 'failed'; costUsd: string; receipts: Receipt[]; reason?: 'model_price' }

// The supplier sees our own tags. Those of an installation could repeat, and a
// receipt must belong to exactly one part.
export const relayTags = (saleId: string, n: number, tags: readonly string[]) =>
  tags.map((_, i) => digest(JSON.stringify(['connect-part/v1', saleId, n, i])))
// The reply travels as text, so every amount keeps the digits of the supplier.
export function ownTags(raw: string, part: Pick<Part, 'saleId' | 'n' | 'tags'>) {
  const ours = relayTags(part.saleId, part.n, part.tags)
  return ours.reduce((text, tag, i) => text.replaceAll(`"${tag}"`, `"${part.tags[i]!}"`), raw)
}

const amount = z.unknown().transform(usdText).pipe(DecimalAmount)
const Invoice = z.object({
  status_code: z.int(),
  cost: amount,
  tasks: z
    .array(
      z.object({ id: taskId.nullish(), cost: amount, data: z.object({ tag: z.string() }).nullish() }),
    )
    .nullish(),
})
const Usage = z.object({
  id: externalId.nullable().catch(null),
  usage: z.object({ cost: amount }),
})
const listed = Object.values(products)
const productAt = (path: string) => listed.find((p) => p.path === path)
const queued = new Map<string, string>([
  ...appPosts.map((app): [string, string] => [app.post, apiRoot + app.path + '/task_get/advanced/']),
  [products.serp.path, resultRoot],
  [products.maps.path, mapsResultRoot],
  [products.businessReviews.path, reviewsResultRoot],
])
// The fixed fee inside each amount. A search has none, its pages are the price.
function withBase(path: string, lines: Omit<Receipt, 'base'>[]): Receipt[] {
  const known = productAt(path)
  const tool = toolAt(path)
  const base =
    tool === 'storedAnswers'
      ? aiUnitUsd(tool).baseUsd
      : known
        ? known.rowUsd === null
          ? '0'
          : known.baseUsd
        : null
  return lines.map((line) => ({ ...line, base }))
}

// null: the reply does not say what we paid. Then only a receipt decides.
export function readInvoice(supplier: Supplier, raw: string, tags: readonly string[]) {
  try {
    if (supplier === 'openrouter') {
      const { id, usage } = Usage.parse(usageJson(raw))
      return { costUsd: usage.cost, receipts: [{ id, usd: usage.cost }] }
    }
    const { status_code, cost, tasks } = Invoice.parse(invoiceJson(raw))
    const lines = tasks ?? []
    const total = lines.reduce((sum, line) => sum + units(line.cost), 0n)
    if (units(cost) !== total) return null
    if (
      total > 0n &&
      (status_code !== 20000 ||
        lines.length !== tags.length ||
        new Set(lines.map((l) => l.data?.tag)).size !== tags.length ||
        lines.some((l) => !tags.includes(l.data?.tag ?? '')))
    )
      return null
    // A charged task without an ID stays visible as an open receipt.
    const receipts = lines
      .filter((line) => line.id || units(line.cost))
      .map((line) => ({ id: line.id ?? null, usd: line.cost }))
    return { costUsd: cost, receipts }
  } catch {
    return null
  }
}

// Only our exact question requests opt into the stricter delivery check.
function unreadableQuestions(body: unknown, raw: string) {
  const input = z
    .tuple([
      z.object({
        keyword: z.string(),
        tag: z.string(),
        limit: z.int(),
        location_code: z.int(),
        language_code: DiscoveryLanguage,
        filters: z.unknown(),
        order_by: z.unknown(),
      }),
    ])
    .safeParse(body).data?.[0]
  if (!input) return false
  const fields = googleQuestionFields(input.language_code)
  if (!isDeepStrictEqual(input.order_by, fields.order_by)) return false
  const questions = isDeepStrictEqual(input.filters, fields.filters)
    ? 'volume'
    : isDeepStrictEqual(input.filters, fields.filters[0])
      ? 'pattern'
      : null
  if (!questions) return false
  const market = (Object.keys(locationCodes) as (keyof typeof locationCodes)[]).find(
    (country) => locationCodes[country] === input.location_code,
  )
  if (!market) return true
  const order = discoveryOrder(
    {
      product: 'keywordSuggestions',
      keyword: input.keyword,
      limit: input.limit,
      questions,
    },
    { market },
    input.language_code,
    input.tag,
  )
  return !readDiscovery(raw, order).ok
}

// The receipt of a submitted search holds everything its lost reply said.
function submitted(
  path: string,
  rows: { id: string; status: string; costUsd: string; metadata: Record<string, unknown> }[],
) {
  const total = decimal(rows.reduce((sum, row) => sum + units(row.costUsd), 0n))
  const route = JSON.stringify(['v3', ...path.split('/')])
  const errors = rows.filter((row) => row.status === '40501').length
  const tasks = rows.map(({ id, status, costUsd, metadata }) => {
    const code = status === '40501' ? 40501 : 20100
    return `{"id":${JSON.stringify(id)},"path":${route},"status_code":${code},"status_message":"","cost":${costUsd},"result_count":0,"data":${JSON.stringify(metadata)},"result":null}`
  })
  return `{"status_code":20000,"cost":${total},"tasks_count":${rows.length},"tasks_error":${errors},"tasks":[${tasks.join(',')}]}`
}

const Rates = z.array(z.object({ cost_type: z.string(), cost: amount })).min(1)
const Account = z.object({
  ...free,
  tasks: z.tuple([
    z.object({
      ...free,
      result: z.tuple([
        z.object({
          money: z.object({ balance: DecimalAmount }),
          price: z.record(z.string(), z.record(z.string(), z.unknown())),
        }),
      ]),
    }),
  ]),
})
type Prices = z.output<typeof Account>['tasks'][0]['result'][0]['price']
// Only the named price components may occur, each exactly once.
function pricedAs(price: Prices, path: string) {
  const same = (
    route: string,
    base: string,
    row?: string,
    priority = 'priority_normal',
    metered = false,
  ) => {
    let node: unknown = price
    for (const key of [...route.split('/'), priority]) {
      if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) return false
      node = (node as Record<string, unknown>)[key]
    }
    const list = Rates.safeParse(node).data
    const has = (type: string, usd: string) =>
      list?.some(
        (r) =>
          r.cost_type === type &&
          (metered && type === 'per_request'
            ? units(r.cost) <= units(usd)
            : units(r.cost) === units(usd)),
      )
    return (
      list?.length === (row ? 2 : 1) && !!has('per_request', base) && (!row || !!has('per_result', row))
    )
  }
  const app = appPosts.find((entry) => entry.post === path)
  if (app)
    return (
      same(path, app.standard) &&
      same(path, app.priority, undefined, 'priority_high') &&
      same(app.path + '/task_get/advanced', '0')
    )
  const tool = toolAt(path)
  if (tool) {
    const { baseUsd, rowUsd } = aiUnitUsd(tool)
    const metered = tool === 'claude' || tool === 'perplexity' || tool === 'brandJudgement'
    return same(path, baseUsd, tool === 'storedAnswers' ? rowUsd : undefined, undefined, metered)
  }
  if (path === products.liveSerp.path || path === toolPaths.aiMode)
    return same('serp/live/advanced', products.liveSerp.baseUsd)
  const known = productAt(path)
  if (!known) return false
  const { baseUsd, rowUsd, metadata } = known
  switch (metadata.api) {
    case 'serp':
      return same('serp/task_post', baseUsd) && same('serp/task_get/advanced', '0')
    case 'keywords_data':
      return same(path, baseUsd)
    case 'business_data':
      if (path === products.businessProfile.path) return same(path, baseUsd)
      return (
        same(path, baseUsd, undefined, 'priority_high') &&
        same('business_data/google/reviews/task_get', '0')
      )
    case 'backlinks':
    case 'dataforseo_labs':
      return rowUsd !== null && same(metadata.api + '/' + metadata.function + '/live', baseUsd, rowUsd)
  }
}

const accountMs = 300_000
const supplierMs = 120_000

// `override` replaces the network in tests. Nothing else reaches a supplier.
export function supplierAccount(config: RelayConfig, override?: Transport, refresh?: PriceRefresh) {
  const headers = {
    seranking: {},
    dataforseo: {
      authorization:
        'Basic ' +
        Buffer.from(config.dataforseo.login + ':' + config.dataforseo.password).toString('base64'),
    },
    openrouter: {
      authorization: `Bearer ${config.openrouter?.apiKey ?? ''}`,
      'x-title': 'Crawl Foundry',
    },
  }
  const connect = (
    supplier: Supplier,
    authorize?: () => Promise<boolean>,
    ms = supplierMs,
  ): Transport => {
    const http = override
      ? async (request: Parameters<Transport>[0]) => {
          if (authorize && !(await authorize())) throw new Error('Not authorized')
          return override(request)
        }
      : providerHttp(undefined, ms, false, authorize)
    return (request) => http({ ...request, headers: { ...request.headers, ...headers[supplier] } })
  }

  // The supplier answers six account questions a minute. All customers share
  // one answer for five minutes, reduced by what was sent since.
  let account: { until: number; left: bigint; price: Prices } | undefined
  let asking: Promise<void> | undefined
  async function readAccount(signal?: AbortSignal) {
    const raw = await connect('dataforseo')({
      method: 'GET',
      url: apiRoot + 'appendix/user_data',
      signal,
    })
    const { money, price } = Account.parse(
      receiptJson(raw, (key, value, source) =>
        (key === 'cost' || key === 'balance') && typeof value === 'number' ? source : value,
      ),
    ).tasks[0].result[0]
    account = { until: Date.now() + accountMs, left: units(money.balance), price }
  }
  async function covers(supplier: Supplier, path: string, maximumUsd: string, signal?: AbortSignal) {
    // A chat request carries its own price cap.
    if (supplier === 'seranking') return !!config.seranking
    if (supplier === 'openrouter') return !!config.openrouter
    if (!account || account.until < Date.now())
      await (asking ??= readAccount(signal).finally(() => {
        asking = undefined
      }))
    if (!account || !pricedAs(account.price, path) || account.left < units(maximumUsd)) return false
    account.left -= units(maximumUsd)
    return true
  }

  async function sendText(
    task: TextLine | AgentLine,
    ready: () => Promise<boolean>,
  ): Promise<Outcome | null> {
    if (!config.openrouter) return null
    let raw: string | undefined
    const transport = override ?? providerHttp(undefined, 100_000, false, ready)
    const chat = openRouterChat(
      { apiKey: config.openrouter.apiKey, price: task.price, refresh },
      async (input) => (raw = await transport(input)),
    )
    const result = await chat.chat(task.request, ready)
    if (!raw) {
      if (result.ok || !result.confirmedUnbilled) return null
      return {
        state: 'failed',
        costUsd: '0',
        receipts: [],
        ...(result.reason === 'model_price' && { reason: result.reason }),
      }
    }
    const invoice = readInvoice('openrouter', raw, [])
    if (!invoice) return null
    const proof = { costUsd: invoice.costUsd, receipts: withBase('text', invoice.receipts) }
    const answer = invoice.receipts.every((row) => row.id) ? task.accept(result) : null
    return answer === null
      ? { state: 'failed', ...proof }
      : {
          state: 'answered',
          ...proof,
          answer: JSON.stringify(answer),
          ...(typeof answer === 'object' &&
            'inputTokens' in answer && {
              tokens: { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens },
            }),
        }
  }

  // Resolves with null when nobody can tell whether the supplier charged us.
  async function send(
    part: Omit<Part, 'sentAt' | 'maximumUsd'>,
    body: unknown,
    ready: () => Promise<boolean>,
    rate?: CreditTariff,
    text?: TextLine | AgentLine,
  ): Promise<Outcome | null> {
    if (text && part.supplier === 'openrouter') return sendText(text, ready)
    if (part.path.startsWith('text/')) return null
    if (part.supplier === 'seranking') {
      const request = ExportRequest.safeParse(body).data
      const failed = { state: 'failed' as const, costUsd: '0', receipts: [] }
      if (!rate || !request || part.path !== exportPath || !config.seranking) return failed
      let dispatched = false
      const authorize = async () => (dispatched = await ready())
      const send: Transport = override
        ? async (input) => {
            if (!(await authorize())) throw new Error('Sale closed')
            return override(input)
          }
        : seRankingHttp(supplierMs, undefined, authorize)
      const result = await seRankingPost(
        send,
        config.seranking.apiKey,
        exportPath + '?source=' + request.source,
        {
          keywords: request.keywords,
        },
      )
      if (!dispatched || (result.state === 'refused' && result.status !== 408)) return failed
      const receipt = result.state === 'answered' && exportReceipt(request, result.raw, rate)
      if (!receipt) return null
      return {
        state: 'answered',
        costUsd: '0',
        credits: receipt.credits,
        receipts: [{ id: receipt.proof, usd: '0', base: null, credits: receipt.credits }],
        answer: receipt.answer,
      }
    }
    const ours = relayTags(part.saleId, part.n, part.tags)
    let sent = false
    const authorize = async () => (sent = await ready())
    const own = Array.isArray(body) ? body.map((task: object, i) => ({ ...task, tag: ours[i] })) : body
    const url = part.supplier === 'openrouter' ? chatUrl : apiRoot + part.path
    let raw: string
    try {
      const ms = part.path === products.liveSerp.path ? organicLiveMs : supplierMs
      raw = await connect(part.supplier, authorize, ms)({ method: 'POST', url, ...asJson(own) })
    } catch (error) {
      const rejected =
        error instanceof ProviderResponse &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
      return !sent || rejected ? { state: 'failed', costUsd: '0', receipts: [] } : null
    }
    const invoice = readInvoice(part.supplier, raw, ours)
    if (
      invoice &&
      ((part.path === products.keywordSuggestions.path && unreadableQuestions(own, raw)) ||
        (part.path === toolPaths.storedAnswers && !validQuestions(own, raw)))
    )
      return {
        state: 'failed',
        costUsd: invoice.costUsd,
        receipts: withBase(part.path, invoice.receipts),
      }
    return (
      invoice && {
        state: 'answered',
        costUsd: invoice.costUsd,
        receipts: withBase(part.path, invoice.receipts),
        answer: raw,
      }
    )
  }

  // Free. Finds out what became of a request whose reply was lost.
  async function lookup(part: Part, signal?: AbortSignal): Promise<Outcome | null> {
    if (part.supplier !== 'dataforseo') return null
    const path =
      productAt(part.path)?.path ??
      appPosts.find((entry) => entry.post === part.path)?.post ??
      Object.values(toolPaths).find((p) => p === part.path)
    if (!path) return null
    const read = connect('dataforseo')
    const rows = await findReceipts(
      (request) => read({ ...request, signal }),
      path,
      relayTags(part.saleId, part.n, part.tags),
      part.sentAt,
    )
    if (!rows) return null
    const found = {
      costUsd: decimal(rows.reduce((sum, row) => sum + units(row.costUsd), 0n)),
      receipts: withBase(
        path,
        rows.map((row) => ({ id: row.id, usd: row.costUsd })),
      ),
    }
    if (queued.has(path)) {
      if (
        rows.some(
          (row) =>
            !(path === products.maps.path && row.status === '40501' && units(row.costUsd) === 0n) &&
            !['20100', '20000', '40601', '40602', '40102', '40106'].includes(row.status),
        )
      )
        return null
      return { state: 'answered', ...found, answer: submitted(path, rows) }
    }
    // A live reply exists only once. We pay for it, the customer does not.
    return { state: 'failed', ...found }
  }
  const read = (path: string, task: string, signal?: AbortSignal) => {
    const root = queued.get(path)
    if (!root || !taskId.safeParse(task).success) return null
    return connect('dataforseo')({ method: 'GET', url: root + task, signal })
  }
  return { covers, send, lookup, read, questionMarkets: questionMarkets(connect('dataforseo')) }
}
export type SupplierAccount = ReturnType<typeof supplierAccount>
