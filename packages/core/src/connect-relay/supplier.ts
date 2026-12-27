import { openRouterChat } from '../providers/agent-models.ts'
import type { AgentLine } from './agents.ts'
import type { TextLine } from './texts.ts'
import { z } from 'zod'
import type { CreditTariff } from '@crawlfoundry/contracts/supplier-contract'
import { ExportRequest, exportPath, exportReceipt } from '../ranking-sale.ts'
import { seRankingHttp, seRankingPost } from '../providers/seranking.ts'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { digest } from '../digest.ts'
import { decimal, units } from '../amount.ts'
import { findReceipts } from '../providers/dataforseo-lookup.ts'
import { free, invoiceJson, taskId } from '../providers/dataforseo-protocol.ts'
import { apiRoot, products, resultRoot, type PurchasePath } from '../providers/dataforseo-products.ts'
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
  | { state: 'failed'; costUsd: string; receipts: Receipt[] }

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
// The relay sells this path for AI answers only (catalogue.ts). The result pages of research share
// it and are never bought through a link.
const listed = Object.values(products).filter((p) => p !== products.liveSerp)
const productAt = (path: string) => listed.find((p) => p.path === path)
// The fixed fee inside each amount. A search has none, its pages are the price.
function withBase(path: string, lines: Omit<Receipt, 'base'>[]): Receipt[] {
  const known = productAt(path)
  const base = known ? (known.rowUsd === null ? '0' : known.baseUsd) : null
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

// The receipt of a submitted search holds everything its lost reply said.
function submitted(
  rows: { id: string; tag: string; costUsd: string; metadata: Record<string, unknown> }[],
) {
  const total = decimal(rows.reduce((sum, row) => sum + units(row.costUsd), 0n))
  const tasks = rows.map(
    ({ id, costUsd, metadata }) =>
      `{"id":${JSON.stringify(id)},"status_code":20100,"cost":${costUsd},"result_count":0,"data":${JSON.stringify(metadata)},"result":null}`,
  )
  return `{"status_code":20000,"cost":${total},"tasks_count":${rows.length},"tasks_error":0,"tasks":[${tasks.join(',')}]}`
}

const Rates = z.object({
  priority_normal: z.array(z.object({ cost_type: z.string(), cost: amount })).min(1),
})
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
// The supplier still charges what the catalogue says.
function pricedAs(price: Prices, path: string) {
  const known = productAt(path)
  const same = (value: unknown, expected: Record<string, string>) => {
    const list = Rates.safeParse(value).data?.priority_normal
    return (
      !!list &&
      list.length === Object.keys(expected).length &&
      list.every(
        (r) => expected[r.cost_type] !== undefined && units(r.cost) === units(expected[r.cost_type]!),
      )
    )
  }
  const serp = price.serp as
    { task_post?: unknown; task_get?: { advanced?: unknown }; live?: { advanced?: unknown } } | undefined
  if (!known) return same(serp?.live?.advanced, { per_request: '0.002' })
  if (known.rowUsd === null)
    return (
      same(serp?.task_post, { per_request: known.baseUsd }) &&
      same(serp?.task_get?.advanced, { per_request: '0' })
    )
  const entry = price[known.metadata.api]?.[known.metadata.function] as { live?: unknown } | undefined
  return same(entry?.live, { per_request: known.baseUsd, per_result: known.rowUsd })
}

const accountMs = 300_000
const supplierMs = 120_000

// `override` replaces the network in tests. Nothing else reaches a supplier.
export function supplierAccount(config: RelayConfig, override?: Transport) {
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
  const connect = (supplier: Supplier, authorize?: () => Promise<boolean>): Transport => {
    const http = override
      ? async (request: Parameters<Transport>[0]) => {
          if (authorize && !(await authorize())) throw new Error('Not authorized')
          return override(request)
        }
      : providerHttp(undefined, supplierMs, false, authorize)
    return (request) => http({ ...request, headers: { ...request.headers, ...headers[supplier] } })
  }

  // The supplier answers six account questions a minute. All customers share
  // one answer for five minutes, reduced by what was sent since.
  let account: { until: number; left: bigint; price: Prices } | undefined
  let asking: Promise<void> | undefined
  async function refresh(signal?: AbortSignal) {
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
      await (asking ??= refresh(signal).finally(() => {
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
      { apiKey: config.openrouter.apiKey, price: task.price },
      async (input) => (raw = await transport(input)),
    )
    const result = await chat.chat(task.request, ready)
    if (!raw)
      return !result.ok && result.confirmedUnbilled
        ? { state: 'failed', costUsd: '0', receipts: [] }
        : null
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
      raw = await connect(part.supplier, authorize)({ method: 'POST', url, ...asJson(own) })
    } catch (error) {
      const rejected =
        error instanceof ProviderResponse &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
      return !sent || rejected ? { state: 'failed', costUsd: '0', receipts: [] } : null
    }
    const invoice = readInvoice(part.supplier, raw, ours)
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
    if (part.supplier !== 'dataforseo' || !productAt(part.path)) return null
    const path = part.path as PurchasePath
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
    if (path === products.serp.path) return { state: 'answered', ...found, answer: submitted(rows) }
    // A live reply exists only once. We pay for it, the customer does not.
    return { state: 'failed', ...found }
  }
  const read = (task: string, signal?: AbortSignal) =>
    connect('dataforseo')({ method: 'GET', url: resultRoot + task, signal })
  return { covers, send, lookup, read }
}
export type SupplierAccount = ReturnType<typeof supplierAccount>
