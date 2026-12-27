import { Hono, type Context, type Next } from 'hono'
import { Fault, type PurchaseService } from '@crawlfoundry/core'
import type { Database } from '@crawlfoundry/database'
import type { Services } from './services.ts'
import { openCaller } from './execute.ts'
import { execute, wrong } from '@crawlfoundry/core/capabilities/execute'
import { openApi } from '@crawlfoundry/core/capabilities/openapi'
import {
  bases,
  readsQuery,
  type Capability,
  type Registry,
} from '@crawlfoundry/core/capabilities/registry'
import {
  fromQuery,
  fromText,
  jsonSchema,
  type JsonSchema,
} from '@crawlfoundry/core/capabilities/schemas'

async function body(c: Context, query: URLSearchParams) {
  if (query.size) throw new Fault('invalid_request')
  const text = await c.req.text()
  if (!text.trim()) return {}
  if (c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
    throw new Fault('invalid_request')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Fault('invalid_request')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Fault('invalid_request')
  return raw as Record<string, unknown>
}
async function given(c: Context, capability: Capability, schema: JsonSchema, query: URLSearchParams) {
  const raw = readsQuery(capability) ? fromQuery(schema, query) : await body(c, query)
  const params: Record<string, unknown> = {}
  for (const name of capability.rest.params) {
    if (Object.hasOwn(raw, name)) throw wrong(name, 'duplicate')
    params[name] = fromText(schema.properties?.[name] ?? {}, c.req.param(name) ?? '')
  }
  return { ...raw, ...params }
}

// The REST side of the register. Only connections pass. A browser session and a key
// of one website fall through to their own routes, which share some of these paths.
export function capabilityRoutes(
  services: Services,
  bound: { db: Database; purchases: PurchaseService },
  origin: string,
  registry: Registry,
) {
  const app = new Hono()
  const documents = { de: openApi(registry, 'de', origin), en: openApi(registry, 'en', origin) }
  app.get('/api/v1/openapi.json', (c) => {
    const lang = c.req.query('lang') ?? 'en'
    if (lang !== 'de' && lang !== 'en') throw wrong('lang', 'invalid_value')
    return c.body(documents[lang], 200, { 'Content-Type': 'application/json' })
  })
  // Fixed words before {names}: '{' sorts behind every letter.
  const ordered = [...registry.capabilities].sort((a, b) => (a.rest.path < b.rest.path ? -1 : 1))
  for (const capability of ordered) {
    const { reach, rest } = capability
    const schema = jsonSchema(capability.input.api, 'input')
    const path = (bases[reach] + rest.path).replaceAll(/\{(\w+)\}/g, ':$1')
    app.on(rest.method, path, async (c: Context, next: Next) => {
      if (!c.req.header('Authorization')) {
        if (reach === 'site') throw new Fault('unauthorized')
        return next()
      }
      const query = new URL(c.req.url).searchParams
      let site: string | undefined = c.req.param('siteId')
      const wanted = site ?? query.get('site') ?? undefined
      const caller = await openCaller(bound, await services.actor(c.req.raw), origin, wanted)
      if (!caller) {
        if (reach === 'site') throw new Fault('forbidden')
        return next()
      }
      if (caller.connection.selection && reach !== 'site' && capability.id !== 'sites.list') {
        if (query.getAll('site').length > 1) throw wrong('site', 'duplicate')
        site = query.get('site') ?? undefined
        query.delete('site')
      }
      const target = { site, organization: c.req.param('organizationId') }
      return c.json(
        await execute(caller, capability, target, await given(c, capability, schema, query)),
        rest.status,
      )
    })
  }
  return app
}
