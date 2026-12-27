import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import { Client } from 'pg'
import { BacklinkConsent } from '@crawlfoundry/contracts/agent/market-data'
import { serveBundle } from './bundle.ts'
import { product } from './product.ts'

await test('a right withdrawn before the order buys nothing and takes the way to buy away', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site } = p
  const { editor, a } = site.fixture
  const grant = (level: 'edit' | 'read') =>
    p.grant(editor.subject, { role: 'member', scope: 'site', level, billing: false, targets: [a] })
  await grant('edit')
  const browser = p.context.browser()
  assert.ok(browser)
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    serviceWorkers: 'block',
  })
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  const orders = async () =>
    (await db.query("SELECT id FROM jobs.market_order WHERE state<>'quoted'")).rowCount
  try {
    await context.route(
      (target) => target.origin !== site.origin && !['blob:', 'data:'].includes(target.protocol),
      (route) => route.abort('blockedbyclient'),
    )
    await serveBundle(context, site.origin)
    const login = await context.request.post(site.origin + '/api/v1/login', {
      headers: { origin: site.origin },
      data: { email: 'editor@demo.example', password: site.password },
    })
    assert.equal(login.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const answers: number[] = []
    const consents: z.infer<typeof BacklinkConsent>[] = []
    await page.route('**/backlinks/buy', async (route) => {
      consents.push(BacklinkConsent.parse(route.request().postDataJSON()))
      await grant('read')
      const response = await route.fetch()
      answers.push(response.status())
      await route.fulfill({ response })
    })
    const before = await orders()
    await page.goto(site.origin + '/#/backlinks?site=' + a)
    const fetch = page.getByRole('button', { name: 'Daten holen' })
    await page.getByText(/^Wer verlinkt /).waitFor()
    await fetch.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
    await dialog.getByRole('button', { name: /^Holen · / }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('navigation', { name: 'Backlinks' }).waitFor()
    await fetch.waitFor({ state: 'detached' })
    assert.deepEqual(answers, [403])
    // Several lists in one order: either all of them are bought or none.
    assert.ok(consents[0] && consents[0].orders.length > 1)
    assert.equal(await orders(), before)
  } finally {
    await db.end()
    await context.close()
  }
  p.clean()
})
