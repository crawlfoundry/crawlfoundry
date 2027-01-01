import { createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { connectTestCloud, Fault } from '@crawlfoundry/core'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { Database } from '@crawlfoundry/database'
import { createApp, type ServerOptions } from '@crawlfoundry/server/app'
import { exampleRates } from '../keyword-orders.ts'
import type { TestSystem } from '../setup.ts'
import { analyticsFixture } from '../tracking.ts'
import { cookies, type Session, sessionHeader, stamps } from './route-access-fixture.ts'
import type { Person } from './route-access-fixture.ts'
import type { Send } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// A route key names the website and the organization in short, as the table writes them.
const shorten = (path: string) =>
  path
    .replace(/^\/api\/v1\/workspaces\/:workspaceId(?=\/)/, 'site')
    .replace(/^\/api\/v1\/organizations\/:organizationId(?=\/|$)/, 'team')
const expand = (path: string, site: string, team: string) =>
  path
    .replace(/^site(?=\/)/, '/api/v1/workspaces/' + site)
    .replace(/^team(?=\/|$)/, '/api/v1/organizations/' + team)

// Every outside service is reachable and answers that it is unavailable, so a request
// that gets past the access check ends there and nothing leaves the test.
const refuse = () => {
  throw new Fault('unavailable')
}
const outside = new Proxy({}, { get: () => refuse }) as never

const github: NonNullable<ServerOptions['github']> = {
  checks: true,
  grants: outside,
  // The connection starts, every step after the access check meets the closed service.
  connect: {
    service: () => Promise.resolve('ready'),
    destination: () => null,
    // A silent service proves nothing about earlier connections.
    missing: () => Promise.resolve([]),
    lost: () => Promise.resolve(false),
    begin: refuse,
    install: refuse,
    release: refuse,
    guest: {
      read: () => undefined,
      enter: () => 'guest',
      expects: () => false,
      begin: refuse,
      installed: refuse,
      redeem: refuse,
      choose: refuse,
      finish: refuse,
    },
    installed: refuse,
    register: refuse,
    registered: refuse,
    redeem: refuse,
  },
  reader: outside,
  integration: {
    approvalKey: createSecretKey(randomBytes(32)),
    forge: outside,
    checkSite: refuse,
    previewOrigin: refuse,
    grantInstallation: refuse,
  },
}

export async function accessServer(
  t: TestSystem,
  db: Database,
  sessions: Record<Exclude<Person, 'guest'>, Session>,
  profile: 'full' | 'connect' | 'cloud',
  webRoot?: string,
) {
  const { a, org, customerA } = t.fixture
  const cloud = profile === 'cloud'
  const origin = cloud ? 'https://cloud.example' : 'http://127.0.0.1:3100'
  const host = new URL(origin).host
  const demo = () => Promise.resolve([])
  const server = await createApp({
    ...(webRoot && { webRoot }),
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true },
    db: cloud ? { ...db, serviceMode: 'cloud' } : db,
    origin,
    ...(!cloud && { demo }),
    auth: cookies(sessions),
    ...(profile !== 'full'
      ? cloud
        ? { providers: { ...analyticsFixture().providers, external: false } }
        : { connectTest: connectTestCloud(() => Promise.reject(new Fault('unavailable'))) }
      : {
          github,
          computer: { package: 'oci://registry.example/computer:1.0.0', subscription: false },
          simulateMarketSeries: true,
          simulatePayments: true,
          providers: {
            ...analyticsFixture().providers,
            external: true,
            externalSend: ({ url }) => {
              if (url === 'https://openrouter.ai/api/v1/key')
                return Promise.resolve('{"data":{"limit":5}}')
              if (url === 'https://openrouter.ai/api/v1/models')
                return Promise.resolve('{"data":[{"id":"anthropic/claude-haiku-5.5"}]}')
              if (url.startsWith('https://suggestqueries.google.com/'))
                return Promise.resolve('["crawl foundry",[]]')
              return refuse()
            },
            google: {
              clientId: 'access.apps.googleusercontent.com',
              clientSecret: 'local-synthetic-secret',
              testing: true,
            },
            suggestionsEnabled: true,
            suggestionDirect: 'google-web',
            keywordRates: exampleRates(),
            marketSupplier: MarketSupplier.parse({
              organizationId: org,
              workspaceId: a,
              customerId: customerA,
              grantId: randomUUID(),
              origin: 'https://supplier.example',
              bearer: randomUUID(),
              keepCopy: true,
              simulated: true,
              eurPerUsd: '0.92',
              priceVersion: 1,
              validUntil: Date.now() + 366 * 86_400_000,
              dailyBudgetCents: 1000,
              domainSnapshot: { maximumCents: 17, rows: 2000 },
              marketLinks: { maximumCents: 9, rows: 2000 },
            }),
          },
        }),
  })
  const seen = new Map<string, { site: string | undefined; org: string | undefined }>()
  const stampOf = async (who: Session, site = a) => {
    const known = seen.get(who.subject + site) ?? (await stamps(t.app, who, site, org))
    seen.set(who.subject + site, known)
    return known
  }
  // Validators and handlers register the same route more than once. Middleware covers
  // every path below its own.
  const routes = [
    ...new Set(
      server.app.routes
        .filter((r) => !(r.method === 'ALL' && r.path.endsWith('*')))
        .map((r) => r.method + ' ' + shorten(r.path)),
    ),
  ]
  const request = (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
    site = a,
  ) =>
    server.app.request(
      new Request(origin + expand(path, site, org), {
        method,
        headers: {
          host,
          ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      }),
    )

  const send: Send = async (who, method, path, body, headers = {}) => {
    seen.clear()
    const named = /^\/api\/v1\/workspaces\/([^/]+)/.exec(path)?.[1] as WorkspaceId | undefined
    const view = who && (await stampOf(who, named))
    const answer = await request(
      method,
      path,
      {
        ...(who && {
          origin,
          cookie: 'probe=' + who.sessionId,
          'x-crawl-session': sessionHeader(who),
          'x-crawl-access': (path.startsWith('team') ? view?.org : view?.site) ?? '',
        }),
        ...headers,
      },
      body,
    )
    return { status: answer.status, text: await answer.text(), location: answer.headers.get('location') }
  }

  // Asks one route as one person, with the headers a page would send. Whoever has no
  // access of their own sends the stamp of the owner, so a refusal never comes from a
  // missing header.
  async function ask(who: Person, key: string, asked: RouteRequest = {}) {
    const [method = '', route = ''] = key.split(' ')
    const session = who === 'guest' ? undefined : sessions[who]
    const site = asked.site ?? a
    const own = await stampOf(session ?? sessions.owner, site)
    const owner = await stampOf(sessions.owner, site)
    const kind = /^(?:team|\/api\/v1\/operator)/.test(route) ? 'org' : 'site'
    const path = route.replace(/:(\w+)|\*/g, (_, name: string = '*') => {
      const value = asked.at?.[name]
      if (value === undefined) throw new Error(`${key} needs a value for ${name}`)
      return encodeURIComponent(value)
    })
    const answer = await request(
      method === 'ALL' ? 'GET' : method,
      path + (asked.query ?? ''),
      {
        origin,
        ...(session && { cookie: 'probe=' + session.sessionId }),
        ...(!asked.bare && {
          'x-crawl-session': sessionHeader(session ?? sessions.owner),
          'x-crawl-access': own[kind] ?? owner[kind] ?? '',
        }),
        ...asked.headers,
      },
      asked.body,
      site,
    )
    if (answer.headers.get('content-type')?.startsWith('text/event-stream')) {
      await answer.body?.cancel()
      return { status: answer.status, error: '' }
    }
    const text = await answer.text()
    return { status: answer.status, error: /"error":"(\w+)"/.exec(text)?.[1] ?? '' }
  }
  return { routes, send, ask, close: () => server.close() }
}
