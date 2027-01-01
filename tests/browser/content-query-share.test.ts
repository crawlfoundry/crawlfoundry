import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import { registerSite } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { googleFixture } from '../google.ts'
import { readPages } from './content-site.ts'
import { googled } from './guide.ts'
import { product } from './product.ts'

await test('compare Google landing pages and plan the loss of the other URL using its exact pair', async () => {
  const { providers, url: other, calls } = googleFixture()
  const send = providers.externalSend
  assert.ok(send)
  const domain = 'rosenhof.example'
  const url = 'https://rosenhof.example/garten/'
  const alternate = 'https://rosenhof.example/kontakt/'
  const externalSend: Transport = async (input) => {
    const result = (await send(input)).replaceAll(other, url).replaceAll('garten.example', domain)
    if (!input.url.endsWith('/searchAnalytics/query') || !input.body) return result
    const request = z
      .object({ dimensions: z.array(z.string()), endDate: z.string(), type: z.string() })
      .parse(JSON.parse(input.body))
    const dimensions = request.dimensions.join(',')
    if (request.type !== 'web' || !['page', 'query,page'].includes(dimensions)) return result
    const previous = request.endDate < '2026-11-15'
    // The other page lost clicks as a whole as well, not only for this search.
    if (dimensions === 'page') {
      const row = {
        ...{ keys: [alternate], clicks: previous ? 8 : 3, impressions: previous ? 40 : 30 },
        position: 5,
      }
      const { rows, ...rest } = z.looseObject({ rows: z.array(z.unknown()) }).parse(JSON.parse(result))
      return JSON.stringify({ ...rest, rows: [...rows, row] })
    }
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
  const { site, page, click, visible } = p
  const { a, org, owner } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    ...{ domain, organizationId: org, confirmed: true },
  })
  const html = '<html lang="de"><title>Garten</title><h1>Garten</h1><p>Rosen im Garten.</p></html>'
  const files = ['/', '/garten/', '/kontakt/'].map((path) => ({ path, html }))
  await readPages(site, workspaceId, files)
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + workspaceId)
  await googled(page)
  await visible('rosen pflegen')
  await page.goto(site.origin + '/#/content?site=' + workspaceId)
  const row = page.getByRole('table', { name: 'Chancen', exact: true }).getByRole('row')
  await row
    .filter({ has: page.getByText('/garten/', { exact: true }) })
    .getByRole('button')
    .first()
    .click()
  await click('Seite öffnen')
  await page.locator('main .tabs').getByText('Suchanfragen', { exact: true }).click()
  const count = calls.length
  await page
    .getByRole('table', { name: 'Suchanfrage und Seite', exact: true })
    .getByText('rosen pflegen', { exact: true })
    .click()
  // Both pages by their share of the same search, now and in the period before.
  const chosen = page.getByRole('region', { name: 'Ausgewählte Suchanfrage', exact: true })
  await chosen.getByText('/garten/ erscheint am häufigsten.', { exact: true }).waitFor()
  await chosen.getByText('Davor war es /kontakt/.').waitFor()
  const [own, shared] = await chosen.getByRole('listitem').all()
  assert.ok(own && shared)
  assert.match(await own.innerText(), /70\s*%[^]*70 Impressionen, 5 Klicks[^]*Davor 20\s*%/)
  assert.match(await shared.innerText(), /30\s*%[^]*30 Impressionen, 3 Klicks[^]*Davor 80\s*%/)
  await p.screens('content-pair-shares')
  const receipt = page.waitForResponse((response) => response.url().endsWith('/work-packages/search'))
  const detail = page.waitForRequest((request) => /\/tasks\/[0-9a-f-]+$/.test(request.url()))
  await shared.getByRole('button', { name: 'Suchchance einplanen' }).click()
  const response = await receipt
  const work = SearchWorkPackage.parse(await response.json())
  assert.equal(work.before.state, 'retained')
  assert.equal(work.before.snapshot.url, alternate)
  assert.equal(work.before.snapshot.query, 'rosen pflegen')
  assert.equal(work.before.snapshot.values.clicks, 3)
  assert.equal(work.before.snapshot.previous?.values.clicks, 8)
  assert.doesNotMatch(response.request().postData() ?? '', /kontakt|rosen/)
  // The first package has a readable address. Its detail request identifies the exact task.
  await page.waitForURL(/\/actions\/packages\/1$/)
  assert.equal(
    (await detail).url(),
    site.origin + '/api/v1/workspaces/' + workspaceId + '/tasks/' + work.packageId,
  )
  await visible('Klickverlust prüfen')
  assert.equal(calls.length, count)
  p.clean()
})
