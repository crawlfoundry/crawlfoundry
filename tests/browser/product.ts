import assert from 'node:assert/strict'
import type { ProviderOptions, AutocompleteConfig } from '@crawlfoundry/core/providers'
import { chromium, type Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Permission } from '@crawlfoundry/contracts/organization'
import { local } from '../../tools/local.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { serveBundle } from './bundle.ts'

export async function product(
  providers?: ProviderOptions,
  consent?: (params: URLSearchParams) => string,
  autocomplete?: AutocompleteConfig,
  demo: Pick<
    NonNullable<Parameters<typeof local>[0]>,
    | 'simulatePayments'
    | 'marketLibrary'
    | 'marketGateway'
    | 'marketPurchases'
    | 'simulateKeywords'
    | 'supportAddress'
  > = {},
) {
  const handles = new AsyncDisposableStack()
  try {
    const site = handles.use(
      await local({
        web: true,
        worker: !!autocomplete || !!demo.simulateKeywords,
        ...demo,
        ...(autocomplete ? { autocomplete } : {}),
        ...(providers ? { providers } : {}),
      }),
    )
    // Even an extra route handler calling continue() must not send a simulated
    // consent code or a fake test account to an external identity provider.
    const browser = await chromium.launch({
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    })
    handles.defer(() => browser.close())
    const context = await browser.newContext({
      viewport: { width: 1440, height: 940 },
      serviceWorkers: 'block',
    })
    await context.route(
      (url) => url.origin !== site.origin && !['blob:', 'data:'].includes(url.protocol),
      (route) => route.abort('blockedbyclient'),
    )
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
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (consent && url.origin + url.pathname === auth) return
      if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== site.origin)
        errors.push('Unexpected request')
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    const dialog = page.getByRole('dialog')
    const accept = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const visible = (text: string) => page.getByText(text, { exact: true }).first().waitFor()
    await page.goto(site.origin)
    await click('Demo öffnen')
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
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
    if (width === 1440 || width === 375)
      await page.screenshot({
        path: '.agent-work/staging/browser/' + name + '-' + width + '.png',
        fullPage: true,
      })
  }
  await accessibility(page)
  await page.setViewportSize({ width: 1440, height: 940 })
}
