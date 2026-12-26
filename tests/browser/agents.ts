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
import type { BrowserContext, Page } from 'playwright'
import { accessibility, verifyLayout } from './checks.ts'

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
