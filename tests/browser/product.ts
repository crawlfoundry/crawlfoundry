import assert from 'node:assert/strict'
import type { ProviderOptions, AutocompleteConfig } from '@crawlfoundry/core/providers'
import type { Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Permission } from '@crawlfoundry/contracts/organization'
import { local } from '../../tools/local.ts'
import '../scrypt-cache.ts'
import { launch, pictures } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { serveBundle } from './bundle.ts'

// The tests of a process use one address after the other, see keptContext().
let port = 0
async function server(options: Parameters<typeof local>[0]) {
  const site = await local({ ...options, port }).catch((error: unknown) => {
    // Another test still has it.
    if (port && error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')
      return local(options)
    throw error
  })
  port ||= Number(new URL(site.origin).port)
  return site
}

export async function product(
  providers?: ProviderOptions,
  consent?: (params: URLSearchParams) => string,
  autocomplete?: AutocompleteConfig,
  demo: Pick<
    NonNullable<Parameters<typeof local>[0]>,
    | 'payments'
    | 'mail'
    | 'marketLibrary'
    | 'linkedSite'
    | 'marketGateway'
    | 'marketPurchases'
    | 'discovery'
    | 'simulateKeywords'
    | 'supportAddress'
    | 'models'
    | 'github'
  > & {
    // A test that starts with page.goto() does not need the dashboard first.
    open?: false
    // Services the page itself leads to. The test answers for them.
    leaves?: string[]
  } = {},
) {
  const { open, leaves = [], ...options } = demo
  const handles = new AsyncDisposableStack()
  try {
    const site = handles.use(
      await server({
        web: true,
        worker: !!autocomplete || !!options.simulateKeywords,
        ...options,
        ...(autocomplete ? { autocomplete } : {}),
        ...(providers ? { providers } : {}),
      }),
    )
    // No name but the local one resolves, so nothing reaches an external identity provider,
    // not even a route handler calling continue(). A general route handler is left out on
    // purpose: it turns off the browser cache, and each page load then takes twice as long.
    const browser = await launch({
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    })
    handles.defer(() => browser.close())
    const context = await browser.keptContext(site.origin, {
      viewport: { width: 1440, height: 940 },
      serviceWorkers: 'block',
    })
    await serveBundle(context, site.origin)
    const auth = 'https://accounts.google.com/o/oauth2/v2/auth'
    // Synthetic consent never leaves the test browser. Only the local callback
    // receives the fake code and its own single-use state.
    if (consent)
      await context.route(auth + '?**', async (route) => {
        const args = new URL(route.request().url()).searchParams
        const redirect = args.get('redirect_uri')
        assert.equal(redirect, site.origin + '/api/v1/google/callback')
        const params = new URLSearchParams({ state: args.get('state') ?? '', code: consent(args) })
        await route.fulfill({ status: 303, headers: { location: redirect + '?' + params.toString() } })
      })
    const page = await context.newPage()
    const errors: string[] = []
    // Only a failing test waits this long. A loaded machine must not fail a passing one.
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (consent && url.origin + url.pathname === auth) return
      if (req.isNavigationRequest() && leaves.includes(url.origin)) return
      if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== site.origin)
        errors.push('Unexpected request')
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    const dialog = page.getByRole('dialog')
    const accept = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const visible = (text: string) => page.getByText(text, { exact: true }).first().waitFor()
    // The sign-in screen has its own tests. This is the request it sends.
    const signedIn = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: 'owner' },
    })
    assert.equal(signedIn.status(), 200)
    if (open !== false) {
      await page.goto(site.origin)
      await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    }
    return {
      page,
      context,
      site,
      click,
      dialog,
      accept,
      visible,
      async grant(userId: string, permission: Permission) {
        const {
          origin,
          fixture: { org },
        } = site
        const data = Dashboard.parse(await (await page.request.get(origin + '/api/v1/dashboard')).json())
        const current = data.directory?.organizations.find((row) => row.organizationId === org)
        assert.ok(current)
        const result = await page.request.post(origin + '/api/v1/organizations/' + org + '/change', {
          headers: {
            origin,
            'X-Crawl-Session': data.identity.session,
            'X-Crawl-Access': current.accessRevision,
          },
          data: { revision: current.revision, change: { action: 'permissions', userId, permission } },
        })
        assert.equal(result.status(), 200)
      },
      screens: (name: string) => screens(page, name),
      clean: () => assert.deepEqual(errors, []),
      [Symbol.asyncDispose]: () => handles.disposeAsync(),
    }
  } catch (e) {
    await handles.disposeAsync()
    throw e
  }
}

async function screens(page: Page, name: string) {
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, name + ' ' + width)
    if (pictures && (width === 1440 || width === 375))
      await page.screenshot({
        path: '.agent-work/staging/browser/' + name + '-' + width + '.png',
        fullPage: true,
      })
  }
  await accessibility(page)
  await page.setViewportSize({ width: 1440, height: 940 })
}
