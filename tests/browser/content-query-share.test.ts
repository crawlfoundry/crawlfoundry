import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { Transport } from '@crawlfoundry/core/providers'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'

await test('compare Google landing pages and plan the loss of the other URL using its exact pair', async () => {
  const { providers, url, calls } = googleFixture()
  const send = providers.externalSend
  assert.ok(send)
  const alternate = 'https://garten.example/schnitt'
  const externalSend: Transport = async (input) => {
    const result = await send(input)
    if (!input.url.endsWith('/searchAnalytics/query') || !input.body) return result
    const request = z
      .object({ dimensions: z.array(z.string()), endDate: z.string(), type: z.string() })
      .parse(JSON.parse(input.body))
    if (request.type !== 'web' || request.dimensions.join(',') !== 'query,page') return result
    const previous = request.endDate < '2026-11-15'
    return JSON.stringify({
      responseAggregationType: 'byPage',
      rows: [
        { keys: ['rosen pflegen', url], clicks: 5, impressions: previous ? 10 : 70, position: 2 },
        {
          keys: ['rosen pflegen', alternate],
          clicks: previous ? 8 : 3,
          impressions: previous ? 40 : 30,
          position: 5,
        },
      ],
    })
  }
  await using p = await product({ ...providers, externalSend }, () => 'fixture-gsc')
  const { site, page, click, accept, dialog, visible } = p
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await click('Search Console verbinden')
  await dialog.getByLabel('Name für diesen Zugang').fill('Suchbeleg')
  await accept('Mit Google verbinden')
  await accept('Properties abrufen')
  await accept('Property verbinden')
  await dialog.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  await page.goto(site.origin + '/#/content?ansicht=leistung&site=' + site.fixture.a)
  await page.locator('.ct-landings').getByRole('button', { name: '/rosen', exact: true }).click()
  const count = calls.length
  await click('Seiten vergleichen · rosen pflegen')
  await dialog.getByText('Meiste Impressionen · /rosen', { exact: true }).waitFor()
  await dialog.getByText('Vorzeitraum · /schnitt', { exact: true }).waitFor()
  await dialog.getByText(/Unter diesen Seiten hat jetzt/).waitFor()
  await dialog.getByText(/30 \/ 100 · 30\s*%/).waitFor()
  await dialog.getByText(/40 \/ 50 · 80\s*%/).waitFor()
  await p.screens('content-pair-shares')
  const receipt = page.waitForResponse((response) => response.url().endsWith('/work-packages/search'))
  const detail = page.waitForRequest((request) => /\/tasks\/[0-9a-f-]+$/.test(request.url()))
  await accept('Suchchance einplanen')
  const response = await receipt
  const work = SearchWorkPackage.parse(await response.json())
  assert.equal(work.before.state, 'retained')
  assert.equal(work.before.snapshot.url, alternate)
  assert.equal(work.before.snapshot.query, 'rosen pflegen')
  assert.equal(work.before.snapshot.values.clicks, 3)
  assert.equal(work.before.snapshot.previous?.values.clicks, 8)
  assert.doesNotMatch(response.request().postData() ?? '', /schnitt|rosen/)
  // The first package has a readable address. Its detail request identifies the exact task.
  await page.waitForURL(/\/actions\/packages\/1$/)
  assert.equal(
    (await detail).url(),
    site.origin + '/api/v1/workspaces/' + site.fixture.a + '/tasks/' + work.packageId,
  )
  await visible('Klickverlust prüfen')
  assert.equal(calls.length, count)
  p.clean()
})
