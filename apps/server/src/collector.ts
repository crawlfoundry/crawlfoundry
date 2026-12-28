import { timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { Fault, proof, type WebsiteSources } from '@crawlfoundry/core'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { Interaction, SourceId } from '@crawlfoundry/contracts/sources'
import { providerHttp, type ProviderOptions } from '@crawlfoundry/core/providers'
import { trackingScript } from './tracker.ts'
import { input, respond } from './transport.ts'

const receipt = z
  .object({
    cache: z.string().min(1).max(2048),
    sessionId: z.string().min(1),
    visitId: z.string().min(1),
  })
  .or(z.object({ beep: z.literal('boop') }))
const sent = z.strictObject({ cache: z.string().max(2048).optional() })
const token = z.string().regex(/^[a-f0-9]{64}$/)
const page = PagePath.max(500)
const reference = z
  .string()
  .max(280)
  .refine((raw) => {
    const url = URL.parse(raw)
    return (
      !!url &&
      url.origin === raw &&
      /^https?:$/.test(url.protocol) &&
      WebsiteDomain.safeParse(url.hostname).success
    )
  })
const base = z.strictObject({ website: SourceId, hostname: WebsiteDomain, url: page, proof: token })
const ms = z.number().min(0).max(60000).optional()
const message = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('event'),
    payload: base.extend({
      language: z
        .string()
        .regex(/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i)
        .optional(),
      referrer: reference.optional(),
    }),
  }),
  z.strictObject({
    type: z.literal('performance'),
    payload: base.extend({
      lcp: ms,
      fcp: ms,
      inp: ms,
      cls: z.number().min(0).max(100).optional(),
      ttfb: ms,
    }),
  }),
])
const aggregate = z.strictObject({
  id: SourceId,
  host: WebsiteDomain,
  path: page,
  proof: token,
  events: z
    .array(
      Interaction.refine((e) => {
        if (e.count > 25) return false
        if (e.event === 'click')
          return page.safeParse(e.target).success || reference.safeParse(e.target).success
        if (['cell', 'dead', 'rage'].includes(e.event)) return /^(?:[0-9]|[1-3][0-9])$/.test(e.target)
        return e.event !== 'view' && !e.target && e.count === 1
      }),
    )
    .min(1)
    .max(48),
})
async function payload(c: Context) {
  if (
    c.req.header('content-type')?.split(';')[0] !== 'application/json' ||
    c.req.header('Authorization')
  )
    throw new Fault('invalid_request')
  try {
    return await c.req.json<unknown>()
  } catch {
    throw new Fault('invalid_request')
  }
}
export function collector(
  options: ProviderOptions,
  sources: Pick<WebsiteSources, 'accepts' | 'collect'>,
  key: Buffer,
  local: boolean,
  cloud = false,
) {
  const app = new Hono()
  const managed = options.tracking
  if (!managed) return app
  const send = options.trackingSend ?? providerHttp(managed.address, 6000, false)
  const script = (c: Context, code: string) => {
    c.header('Content-Type', 'application/javascript; charset=utf-8')
    c.header('Cross-Origin-Resource-Policy', 'cross-origin')
    c.header('Access-Control-Allow-Origin', '*')
    return c.body(code, 200)
  }
  let version: Promise<string> | undefined
  app.get('/script', (c) => script(c, trackingScript))
  if (cloud) app.get('/managed/script', (c) => script(c, trackingScript))
  app.get('/umami.js', async (c) => {
    version ??= send({ url: managed.address + '/script.js' }).catch(() => {
      version = undefined
      throw new Fault('unavailable')
    })
    return script(c, await version)
  })
  const counts = new Map<string, number>()
  let until = 0
  function verify(c: Context, id: string, host: string, code: string) {
    const origin = URL.parse(c.req.header('Origin') ?? '')
    if (
      !origin ||
      origin.hostname !== host ||
      !timingSafeEqual(Buffer.from(proof(key, id, host)), Buffer.from(code))
    )
      throw new Fault('forbidden')
    if (Date.now() > until) {
      counts.clear()
      until = Date.now() + 60000
    }
    const spent = counts.get(id) ?? 0
    if (spent >= 6000 || (!spent && counts.size >= 10000))
      throw new Fault('rate_limited', {
        retryAfter: Math.max(1, Math.ceil((until - Date.now()) / 1000)),
      })
    counts.set(id, spent + 1)
  }
  app.use('*', async (c, next) => {
    if (
      c.req.path !== '/api/website-analytics/api/send' &&
      c.req.path !== '/api/website-analytics/behavior'
    )
      throw new Fault('not_found')
    const raw = c.req.header('Origin')
    const from = raw ? URL.parse(raw) : null
    if (
      !from ||
      from.origin !== raw ||
      (!local && from.protocol !== 'https:') ||
      !/^https?:$/.test(from.protocol) ||
      !WebsiteDomain.safeParse(from.hostname).success
    )
      throw new Fault('forbidden')
    c.header('Access-Control-Allow-Origin', raw)
    c.header('Vary', 'Origin')
    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'POST, OPTIONS')
      c.header(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Umami-Cache, X-Umami-Website-Id, X-Umami-Hostname',
      )
      c.header('Access-Control-Max-Age', '600')
      return c.body(null, 204)
    }
    return next()
  })
  app.use(
    '*',
    bodyLimit({
      maxSize: 8192,
      onError: () => {
        throw new Fault('too_large')
      },
    }),
  )
  app.post('/behavior', async (c) => {
    const data = input(aggregate, await payload(c))
    verify(c, data.id, data.host, data.proof)
    if (!(await sources.collect(data.id, data.host, data.path, data.events)))
      throw new Fault('forbidden')
    return c.body(null, 204)
  })
  app.post('/api/send', async (c) => {
    const data = input(message, await payload(c))
    const { proof: code, ...values } = data.payload
    const { website, hostname, url } = values
    verify(c, website, hostname, code)
    if (
      c.req.header('x-umami-website-id') !== website ||
      c.req.header('x-umami-hostname') !== hostname ||
      !(await sources.accepts(website, hostname))
    )
      throw new Fault('forbidden')
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': (c.req.header('user-agent') ?? '').slice(0, 512),
    }
    const cache = c.req.header('x-umami-cache')
    if (cache && cache.length <= 2048) headers['x-umami-cache'] = cache
    const ip = c.req.header('x-crawl-visitor')
    if (options.proxyVisitor && ip && isIP(ip)) headers['x-forwarded-for'] = ip
    const raw = await send({
      url: managed.address + '/api/send',
      headers,
      body: JSON.stringify({ type: data.type, payload: values }),
    }).catch(() => {
      throw new Fault('unavailable')
    })
    const result = receipt.safeParse(JSON.parse(raw))
    if (!result.success) throw new Fault('unavailable')
    if ('beep' in result.data) return respond(c, sent, {}, 200)
    if (
      data.type === 'event' &&
      !(await sources.collect(website, hostname, url, [{ event: 'view', target: '', count: 1 }]))
    )
      throw new Fault('forbidden')
    return respond(c, sent, { cache: result.data.cache }, 200)
  })
  return app
}
