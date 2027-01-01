import assert from 'node:assert/strict'
import { Client } from 'pg'
import { product } from './product.ts'

type App = Awaited<ReturnType<typeof product>>

export function watch({ page, clean }: App) {
  const failures: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error')
      failures.push('Console error at line ' + message.location().lineNumber)
  })
  page.on('response', (response) => {
    if (response.status() >= 500)
      failures.push(String(response.status()) + ' ' + new URL(response.url()).pathname)
  })
  return () => {
    clean()
    assert.deepEqual(failures, [])
  }
}

export async function operatorJourney() {
  await using resources = new AsyncDisposableStack()
  const app = resources.use(await product(undefined, undefined, undefined, { open: false }))
  const { page, site } = app
  const check = watch(app)
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  const response = await page.request.get(site.origin + '/api/v1/capabilities')
  assert.equal(response.status(), 200)
  const headers = { 'X-Crawl-Release': response.headers()['x-crawl-release'] ?? '' }
  // This sample installation keeps no key for second factors.
  await page.route('**/api/v1/account/factor', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ headers, json: { enabled: false, required: false, codesLeft: null } })
      : route.fallback(),
  )
  const rail = page.getByRole('group', { name: 'Betreiber Ganze Installation' })
  const visit = (name: string) => rail.getByRole('link', { name, exact: true }).click()
  const scope = resources.move()
  return {
    ...app,
    check,
    headers,
    visit,
    main: page.getByRole('main'),
    [Symbol.asyncDispose]: () => scope.disposeAsync(),
  }
}
