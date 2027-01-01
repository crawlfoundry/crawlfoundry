import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SearchDays, VisitorDays } from '@crawlfoundry/contracts/reader'
import { Issued } from '@crawlfoundry/contracts/settings'
import { connect, modern } from '../client.ts'
import { ok } from '../features.ts'
import { measurementFixture } from '../measurement-reader.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('a key with measurements from before keeps its exact scope until it is revoked', async () => {
  const fixture = measurementFixture()
  await using p = await product(fixture.providers)
  const { site, page, dialog, click, accept, screens } = p
  const { owner, googleSearch, monitoring } = await fixture.prepare(site)
  await page.goto(page.url())
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  // The page no longer issues these keys, the ones already issued stay.
  const key = Issued.parse(
    await ok(
      await owner.call('settings/readers', {
        requestId: randomUUID(),
        client: 'daily-reader',
        domain: 'garten.example',
        kind: 'mcp',
        scope: 'audit:read',
        measurements: { googleSearch, monitoring, visibility: true },
        confirmed: true,
      }),
    ),
  )
  assert.deepEqual(key.measurements, ['googleSearch', 'monitoring', 'visibility'])
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).first().click()
  await page.getByRole('link', { name: 'Zugriff', exact: true }).click()
  await page.getByText('Ältere Zugänge', { exact: true }).waitFor()
  const scope = page.getByText(/Audits und Arbeitspakete · Tageswerte aus der Search Console/)
  await scope.waitFor()
  assert.doesNotMatch(await scope.innerText(), /Inhaltsprüfungen/)
  await screens('measurement-access-de')
  const client = await connect(site, modern, { token: key.token, identity: { client: key.client } })
  try {
    const args = { workspaceId: site.fixture.a, span: 7 }
    const request = { name: 'search_days', arguments: args }
    const search = await client.callTool(request)
    assert.equal(SearchDays.parse(search.structuredContent).totals?.clicks, 19)
    const visits = await client.callTool({ name: 'visitor_days', arguments: args })
    assert.equal(VisitorDays.parse(visits.structuredContent).expectedDays, 7)
    await assert.rejects(client.callTool({ name: 'content_summary', arguments: args }))
    await page.setViewportSize({ width: 1440, height: 940 })
    await switchLanguage(page, 'EN')
    await switchTheme(page, 'dark')
    await page.reload()
    await page.getByText('Earlier access', { exact: true }).waitFor()
    await page.getByText(/Audits and work packages · .*Daily Search Console totals/).waitFor()
    await screens('measurement-access-en')
    await page.setViewportSize({ width: 375, height: 900 })
    await click('Revoke · daily-reader')
    await dialog.getByText(/Daily visitor and page view totals/).waitFor()
    await accept('Revoke')
    await page.getByText('daily-reader is revoked', { exact: true }).waitFor()
    await assert.rejects(client.callTool(request))
  } finally {
    await client.close()
  }
  p.clean()
})
