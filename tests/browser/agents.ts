import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from '@modelcontextprotocol/client'
import { Client as Database } from 'pg'
import type { BrowserContext, Page } from 'playwright'
import {
  Connection,
  ConnectionList,
  CreatedConnection,
  presetRights,
  type ChangeConnection,
  type CreateConnection,
} from '@crawlfoundry/contracts/agent/connections'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { accessibility, verifyLayout } from './checks.ts'
import type { product } from './product.ts'

const sizes = [1440, 1024, 390] as const
export const folder = '.agent-work/staging/browser/'
// Layout and accessibility at every width, with a picture for people.
export async function looks(page: Page, name: string, within?: string) {
  for (const width of sizes) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, name + ' ' + width)
    await page.screenshot({ path: `${folder}agents-${name}-${width}.png`, fullPage: true })
  }
  await accessibility(page, within)
  await page.setViewportSize({ width: 1440, height: 940 })
}

// A window shows everything at once, on no screen it scrolls.
export async function fits(page: Page, what: string) {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    const hidden = await page
      .locator('dialog[open]')
      .last()
      .evaluate((box) =>
        [box, ...box.querySelectorAll('*')]
          .filter(
            (e) =>
              e.scrollHeight - e.clientHeight > 1 && /auto|scroll/.test(getComputedStyle(e).overflowY),
          )
          .map((e) => `${e.className} hides ${String(e.scrollHeight - e.clientHeight)}`),
      )
    assert.deepEqual(hidden, [], `${what} at ${String(width)}x${String(height)}`)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}

// Place and size of the named parts now. Every later call has to find the same, so no
// choice makes the view jump.
export async function still(page: Page, parts: readonly string[]) {
  const places = async () => {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)))
    return Object.fromEntries(
      await Promise.all(
        parts.map(async (part) => [
          part,
          await page
            .locator(part)
            .first()
            .evaluate((element) => {
              const { left, top, width, height } = element.getBoundingClientRect()
              return [left, top + scrollY, width, height].map(Math.round)
            }),
        ]),
      ),
    ) as Record<string, number[]>
  }
  const first = await places()
  return {
    first,
    check: async (when: string) => assert.deepEqual(await places(), first, when),
  }
}

// A program with the client library of the protocol. It registers itself, opens the
// browser for the sign-in and picks up its answer at its own address.
export function program(
  origin: string,
  name: string,
  redirectUrl: string,
  path = '/mcp',
  scope?: string,
) {
  const serverUrl = new URL(path, origin)
  const state = randomUUID()
  let registration: StoredOAuthClientInformation | undefined
  let tokens: StoredOAuthTokens | undefined
  let discovery: OAuthDiscoveryState | undefined
  let authorization: URL | undefined
  let verifier = ''
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: name,
      redirect_uris: [redirectUrl],
      token_endpoint_auth_method: 'none',
      ...(scope && { scope }),
    },
    clientInformation: () => registration,
    saveClientInformation: (value) => void (registration = value),
    tokens: () => tokens,
    saveTokens: (value) => void (tokens = value),
    discoveryState: () => discovery,
    saveDiscoveryState: (value) => void (discovery = value),
    state: () => state,
    saveCodeVerifier: (value) => void (verifier = value),
    codeVerifier: () => verifier,
    redirectToAuthorization: (url) => void (authorization = url),
  }
  const start = async () => {
    assert.equal(await auth(provider, { serverUrl, ...(scope && { scope }) }), 'REDIRECT')
    assert.ok(authorization)
    return authorization.href
  }
  return {
    start,
    // Opens the sign-in and collects where the browser goes afterwards.
    async open(context: BrowserContext) {
      const back = new URL(redirectUrl)
      let answer: URL | undefined
      await context.route(
        (url) => url.origin === back.origin,
        async (route) => {
          answer = new URL(route.request().url())
          await route.fulfill({ contentType: 'text/html', body: '<title>Program</title>Back' })
        },
      )
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      await page.goto(await start())
      return {
        page,
        async answered() {
          await page.waitForURL((url) => url.origin === back.origin)
          assert.ok(answer)
          assert.equal(answer.searchParams.get('state'), state)
          return answer.searchParams
        },
      }
    },
    async connect(code: string | null) {
      assert.ok(code)
      assert.equal(await auth(provider, { serverUrl, authorizationCode: code }), 'AUTHORIZED')
      const client = new Client({ name, version: '1.0' })
      await client.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }))
      return client
    },
  }
}

type Product = Awaited<ReturnType<typeof product>>
// An agency with nine websites: two clients with several, one with two and a website of its own.
export async function manySites({ site }: Pick<Product, 'site'>) {
  const { a, b, org, customerA, customerB } = site.fixture
  const db = new Database({ connectionString: site.urls.migrate })
  await db.connect()
  const cafe = randomUUID()
  const own = randomUUID()
  await db.query(
    `UPDATE app.customer SET name=CASE id WHEN $1::uuid THEN 'Gartenbau Lindner' ELSE 'Radhaus Nord' END
     WHERE id=ANY(ARRAY[$1,$2]::uuid[])`,
    [customerA, customerB],
  )
  await db.query(
    `INSERT INTO app.customer(id,organization_id,name) VALUES($1,$3,'Café Morgenrot'),($2,$3,NULL)`,
    [cafe, own, org],
  )
  const ids: Record<string, string> = { 'garten.example': a, 'radhaus.example': b }
  const add = async (customer: string, domain: string) => {
    ids[domain] = randomUUID()
    await db.query(
      'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)',
      [ids[domain], org, customer, domain],
    )
  }
  for (const domain of ['gartenshop.example', 'pflanzen.example', 'teichbau.example'])
    await add(customerA, domain)
  await add(customerB, 'radverleih.example')
  for (const domain of ['cafe-morgenrot.example', 'roesterei.example']) await add(cafe, domain)
  await add(own, 'studio-nord.example')
  return {
    db,
    add,
    customers: { garden: customerA, bikes: customerB, cafe, own },
    site: (domain: string) => {
      const id = ids[domain]
      assert.ok(id, domain)
      return id as typeof a
    },
    [Symbol.asyncDispose]: () => db.end(),
  }
}

// Connections of the owner without the way through the page.
export async function connections({ site, page }: Pick<Product, 'site' | 'page'>) {
  const { origin, fixture } = site
  const { identity } = Dashboard.parse(
    await (await page.request.get(origin + '/api/v1/dashboard')).json(),
  )
  const path = `${origin}/api/v1/organizations/${fixture.org}/connections`
  const headers = { origin, 'X-Crawl-Session': identity.session }
  const send = async (rest: string, data: object): Promise<unknown> => {
    const answer = await page.request.post(path + rest, { headers, data })
    assert.ok(answer.ok(), await answer.text())
    return answer.json()
  }
  return {
    create: async (input: Pick<CreateConnection, 'label'> & Partial<CreateConnection>) =>
      CreatedConnection.parse(
        await send('', {
          ...{ kind: 'api', rights: presetRights('view'), lifetimeDays: null },
          requestId: randomUUID(),
          ...input,
        }),
      ),
    change: async (id: string, input: ChangeConnection) =>
      Connection.parse(await send(`/${id}/change`, input)),
    list: async () =>
      ConnectionList.parse(await (await page.request.get(path, { headers })).json()).connections,
  }
}
