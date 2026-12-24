import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SearchDays, VisitorDays } from '@crawlfoundry/contracts/reader'
import { Issued } from '@crawlfoundry/contracts/settings'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { connect, modern } from '../client.ts'
import { ok } from '../features.ts'
import { measurementFixture } from '../measurement-reader.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('optional site measurements remain explicit through consent, access and revocation', async () => {
  const fixture = measurementFixture()
  await using p = await product(fixture.providers)
  const { site, page, dialog, click, accept, screens } = p
  const { owner, trafficSource } = await fixture.prepare(site)
  await page.goto(page.url())
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).first().click()
  await page.getByRole('link', { name: 'Zugriff', exact: true }).click()
  await page.getByText('Agenten und API', { exact: true }).first().waitFor()
  await click('Leseschlüssel erstellen')
  const choose = (name: string) => page.getByRole('checkbox', { name, exact: true })
  const traffic = 'Tageswerte zu Besuchern und Aufrufen'
  const labels = [
    'Tageswerte aus der Search Console',
    traffic,
    'Anzahl der Fragen, Antworten und Antworten mit Website-Zitat',
    'Anzahl der Inhaltsprüfungen und geprüften Seiten',
  ]
  for (const name of labels) assert.equal(await choose(name).isChecked(), false)
  await choose(traffic).press('Space')
  assert.ok(await choose(traffic).isChecked())
  await ok(await owner.call('sources/disconnect', { id: trafficSource.id, feature: 'monitoring' }))
  await choose(traffic).waitFor({ state: 'hidden' })
  const replacement = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(replacement.ok && replacement.state.source?.id !== trafficSource.id)
  assert.equal(await choose(traffic).isChecked(), false)
  await page.getByLabel('Client-Name').fill('daily-reader')
  for (const name of labels.slice(0, 3)) await choose(name).press('Space')
  await page.getByText(/bis zu 16 Monate/).waitFor()
  await screens('measurement-access-de')
  await dialog.getByText(/Audits und Arbeitspakete · Tageswerte aus der Search Console/).waitFor()
  assert.doesNotMatch(await dialog.locator('dl').innerText(), /Inhaltsprüfungen/)
  assert.doesNotMatch(await dialog.innerText(), /Private search/)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'Measurement approval DE')
  const result = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/readers'),
  )
  await accept('Leseschlüssel erstellen')
  const key = Issued.parse(await (await result).json())
  assert.deepEqual(key.measurements, ['googleSearch', 'monitoring', 'visibility'])
  await dialog.getByText(/Dein einmalig sichtbarer Schlüssel/).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await click('Leseschlüssel erstellen')
  for (const name of labels) assert.equal(await choose(name).isChecked(), false)
  await accept('Abbrechen')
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
    await click('Sprache wechseln · EN')
    await click('Dark theme')
    await page.reload()
    await page.getByText('Agents and API', { exact: true }).first().waitFor()
    await page.getByText(/Audits and work packages · .*Daily Search Console totals/).waitFor()
    await screens('measurement-access-en')
    await page.setViewportSize({ width: 375, height: 900 })
    await click('Revoke · daily-reader')
    await dialog.getByText(/Daily visitor and page view totals/).waitFor()
    await accept('Revoke')
    await page.getByText('Access revoked', { exact: true }).waitFor()
    await assert.rejects(client.callTool(request))
  } finally {
    await client.close()
  }
  p.clean()
})
