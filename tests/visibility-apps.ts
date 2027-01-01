import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { priceReply } from './dataforseo-rates.ts'

const Sent = z
  .array(
    z.object({
      keyword: z.string(),
      location_code: z.int(),
      language_code: z.string(),
      priority: z.int(),
      tag: z.uuid(),
      force_web_search: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(100)
type Sent = z.infer<typeof Sent>[number]
type Row = Record<string, unknown>

const per = (cost: number) => [{ cost, cost_type: 'per_request' }]
// The account with the two queues of both apps, as the documentation describes the general form.
export function appPrices(standard = 0.0012, priority = 0.0024, balance = 10, chatPriority = priority) {
  const scraper = (priority: number) => ({
    llm_scraper: {
      task_post: { priority_normal: per(standard), priority_high: per(priority) },
      task_get: { advanced: { priority_normal: per(0) } },
    },
  })
  const reply = z
    .object({
      tasks: z.tuple([
        z.looseObject({ result: z.tuple([z.looseObject({ price: z.looseObject({}) })]) }),
      ]),
    })
    .loose()
    .parse(JSON.parse(priceReply(balance)))
  reply.tasks[0].result[0].price.ai_optimization = {
    chat_gpt: scraper(chatPriority),
    gemini: scraper(priority),
  }
  return JSON.stringify(reply)
}

// The supplier of the app answers. Tests change single fields of its replies.
export function appService(relay = false) {
  const submitted = relay
    ? z
        .array(Sent.element.extend({ tag: z.string().regex(/^[a-f0-9]{64}$/) }))
        .min(1)
        .max(100)
    : Sent
  const orders = new Map<string, Sent & { engine: string; id: string }>()
  const sent: Sent[][] = []
  const reads: string[] = []
  const state = {
    prices: appPrices,
    // Changes one task of the receipt or of an answer.
    receipt: ((row) => row) as (row: Row, index: number) => Row,
    answer: (row: Row): Row => row,
    ready: true,
    // The order arrives, its reply does not.
    lost: false,
    refused: 0,
    // What the list of finished tasks names in addition.
    foreign: [] as Row[],
  }
  const data = (order: Sent & { engine: string }) => ({
    api: 'ai_optimization',
    function: 'llm_scraper',
    se: order.engine,
    ...order,
  })
  const envelope = (tasks: unknown[], cost: number, code = 20000) =>
    JSON.stringify({ status_code: code, cost, tasks_count: tasks.length, tasks })
  const send = (request: ProviderRequest): Promise<string> => {
    const { pathname } = new URL(request.url)
    if (pathname.endsWith('/appendix/user_data')) return Promise.resolve(state.prices())
    const engine = pathname.includes('/chat_gpt/') ? 'chat_gpt' : 'gemini'
    if (pathname.endsWith('/llm_scraper/task_post')) {
      const tasks = submitted.parse(JSON.parse(request.body ?? ''))
      sent.push(tasks)
      if (state.refused) return Promise.resolve(envelope([], 0, state.refused))
      const rows = tasks.map((task, i): Row => {
        const id = randomUUID()
        orders.set(id, { ...task, engine, id })
        const cost = task.priority === 2 ? 0.0024 : 0.0012
        return state.receipt(
          {
            id,
            status_code: 20100,
            cost,
            result_count: 0,
            result: null,
            data: data({ ...task, engine }),
          },
          i,
        )
      })
      if (state.lost) return Promise.reject(new Error('connection lost'))
      const cost = rows.reduce((sum, row) => sum + Math.round(Number(row.cost) * 10_000), 0) / 10_000
      return Promise.resolve(envelope(rows, cost))
    }
    if (pathname.endsWith('/tasks_ready')) {
      const own = [...orders.values()].map(({ id, tag }) => ({ id, tag }))
      return Promise.resolve(envelope([{ result: [...state.foreign, ...(state.ready ? own : [])] }], 0))
    }
    const order = orders.get(pathname.split('/').at(-1) ?? '')
    if (!order || !pathname.includes('/task_get/advanced/')) throw new Error('unexpected request')
    reads.push(order.id)
    if (!state.ready)
      return Promise.resolve(
        envelope([{ id: order.id, status_code: 40602, cost: 0, result: null, data: data(order) }], 0),
      )
    const result = {
      model: 'gpt-app',
      datetime: '2026-12-24 10:00:00 +00:00',
      markdown: 'GartenHaus baut Hochbeete.',
      sources: [{ url: 'https://garten.example/a' }],
      search_results: [{ url: 'https://garten.example/a' }, { url: 'https://dritte.de/c' }],
      fan_out_queries: ['hochbeet test'],
    }
    // The documentation contradicts itself about the amount here. It must not matter.
    const row = {
      id: order.id,
      status_code: 20000,
      cost: 0.004,
      result: [state.answer(result)],
      data: data(order),
    }
    return Promise.resolve(envelope([row], 0.004))
  }
  return { send, sent, reads, state }
}
