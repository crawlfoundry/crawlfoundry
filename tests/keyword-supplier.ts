import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Transport, ProviderRequest } from '@crawlfoundry/core/providers'

const Body = z
  .array(
    z.looseObject({
      tag: z.string(),
      keyword: z.string().optional(),
      keywords: z.array(z.string()).optional(),
    }),
  )
  .min(1)
type Task = z.infer<typeof Body>[number]
export const clock = (ms = 0) =>
  new Date(Date.now() + ms).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
const fields = { language_code: 'de', location_code: 2276 }
const market = z.object({ language_code: z.string(), location_code: z.int() })
export const posted = ({ body }: ProviderRequest) => Body.parse(JSON.parse(body ?? '[]'))
export function envelope(tasks: { cost: number; status_code: number }[], total?: number) {
  return JSON.stringify({
    status_code: 20000,
    cost: total ?? tasks.reduce((n, t) => n + t.cost, 0),
    tasks_count: tasks.length,
    tasks_error: tasks.filter((t) => ![20000, 20100].includes(t.status_code)).length,
    tasks,
    debug: 'raw-secret',
  })
}

export function metrics(
  request: ProviderRequest,
  opts: { omit?: number; at?: string; cost?: number; incomplete?: boolean; demo?: true } = {},
) {
  const [body] = posted(request)
  if (!body?.keywords) throw new Error('Expected keyword overview')
  const region = opts.demo ? market.parse(body) : fields
  const items = body.keywords.flatMap((keyword, index) =>
    index === opts.omit
      ? []
      : [
          {
            ...region,
            keyword: opts.demo ? decodeURIComponent(keyword) : keyword,
            se_type: 'google',
            keyword_info: {
              search_volume: 40 + index,
              competition: 0.73,
              cpc: 1.75,
              last_updated_time: opts.at ?? clock(),
              monthly_searches: [{ year: 2025, month: 7, search_volume: 20 }],
            },
            ...(opts.incomplete ? {} : { keyword_properties: { keyword_difficulty: 22 } }),
            search_intent_info: { main_intent: 'informational' },
          },
        ],
  )
  const row = {
    id: randomUUID(),
    path: new URL(request.url).pathname.split('/').slice(1),
    cost: opts.cost ?? 0.02,
    status_code: 20000,
    result_count: 1,
    data: { api: 'dataforseo_labs', function: 'keyword_overview', se_type: 'google', ...body },
    result: [{ ...region, se_type: 'google', items_count: items.length, items: items.reverse() }],
  }
  return envelope([row])
}
export function rankings(
  offset = 0,
  {
    demo = false,
    extra = [],
    types,
  }: {
    demo?: boolean
    extra?: Record<string, unknown>[]
    types?: string[]
  } = {},
) {
  const orders = new Map<string, Task>()
  const calls: string[] = []
  const send: Transport = (request) => {
    if (!demo) calls.push(request.method ?? '')
    if (request.method === 'POST') {
      const tasks = posted(request)
      return Promise.resolve(
        envelope(
          tasks.map((body) => {
            const id = randomUUID()
            if (demo && orders.size >= 1000) {
              const oldest = orders.keys().next()
              if (!oldest.done) orders.delete(oldest.value)
            }
            orders.set(id, body)
            return {
              id,
              cost: 0.01,
              status_code: 20100,
              result_count: 0,
              result: null,
              data: { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', ...body },
            }
          }),
          demo ? tasks.length / 100 : undefined,
        ),
      )
    }
    const id = request.url.split('/').at(-1) ?? ''
    const body = orders.get(id)
    if (!body) throw new Error('Unexpected status check')
    const depth = z.int().parse(body.depth)
    const items = Array.from({ length: depth }, (_, i) => ({
      type: 'organic',
      rank_group: i + 1,
      rank_absolute: i + 1 + Math.max(1, extra.length),
      url:
        i === 2
          ? 'https://shop.garten.example/shop?query=raw-secret'
          : 'https://other.example/' + String(i + 1),
      description: 'raw-secret',
    }))
    const row = {
      id,
      cost: 0.01,
      status_code: 20000,
      result_count: 1,
      data: { api: 'serp', function: 'task_get', se: 'google', se_type: 'organic', ...body },
      result: [
        {
          type: 'organic',
          keyword: demo && body.keyword ? decodeURIComponent(body.keyword) : body.keyword,
          ...(demo ? market.parse(body) : fields),
          device: body.device,
          datetime: clock(offset),
          spell: null,
          ...(types && { item_types: types }),
          items_count: extra.length + items.length,
          items: [...extra, ...items],
        },
      ],
    }
    return Promise.resolve(envelope([row]))
  }
  return { simulate: send, calls }
}

// The disposable worker calls this function directly. It never follows the
// request URL or opens a network connection to a data supplier.
export function demoTransport(): Transport {
  const search = rankings(0, { demo: true })
  return (request) =>
    request.method === 'POST' && posted(request)[0]?.keywords
      ? Promise.resolve(metrics(request, { demo: true }))
      : search.simulate(request)
}
