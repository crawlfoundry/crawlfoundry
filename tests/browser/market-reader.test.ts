import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketCatalogue } from '@crawlfoundry/contracts/reader'
import { Issued } from '@crawlfoundry/contracts/settings'
import { connect, modern } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('an owner grants imported evidence to a named client and revokes it on mobile', async () => {
  await using p = await product()
  const { site, page, dialog, click, accept, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const id = randomUUID()
  await ok(
    await owner.call('documents/save', {
      id,
      title: 'Private file',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'marketLinks',
        source: 'Example index',
        domain: 'shop.example',
        date: '2025-01-02',
        market: { market: 'DE', engine: 'google', device: 'mobile', language: 'de', location: null },
        origin: 'snapshot',
        partial: false,
        total: 0,
        links: [],
      },
    }),
  )
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).first().click()
  await page.getByRole('link', { name: 'Zugriff', exact: true }).click()
  await page.getByText('Agenten und API', { exact: true }).first().waitFor()
  await click('Leseschlüssel erstellen')
  const optIn = dialog.getByRole('checkbox', {
    name: 'Auch importierte Rankings und Backlinks freigeben',
  })
  assert.equal(await optIn.isChecked(), false)
  await page.getByLabel('Client-Name').fill('market-reader')
  await optIn.press('Space')
  await page.getByText(/aller untersuchten Domains/).waitFor()
  await dialog.getByText('garten.example', { exact: true }).waitFor()
  await dialog.getByText(/^Audits.*importierte Rankings und Backlinks/).waitFor()
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'Market consent DE')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/readers'),
  )
  await accept('Leseschlüssel erstellen')
  const issued = Issued.parse(await (await created).json())
  assert.equal(issued.scope, 'audit:read market:read')
  await dialog.getByText(/Dein einmalig sichtbarer Schlüssel/).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await click('Leseschlüssel erstellen')
  assert.equal(await optIn.isChecked(), false)
  await accept('Abbrechen')
  const grant = { token: issued.token, identity: { client: issued.client } }
  const client = await connect(site, modern, grant)
  try {
    const request = {
      name: 'market_snapshots',
      arguments: { workspaceId: site.fixture.a, kind: 'marketLinks' },
    }
    const result = await client.callTool(request)
    assert.equal(MarketCatalogue.parse(result.structuredContent).items[0]?.id, id)
    await page.setViewportSize({ width: 1440, height: 940 })
    await click('Sprache wechseln · EN')
    await click('Dark theme')
    await page.reload()
    await page.getByText('Agents and API', { exact: true }).first().waitFor()
    await visible('Audits, work packages, imported rankings and backlinks')
    await screens('market-reader-en')
    await page.setViewportSize({ width: 375, height: 900 })
    await click('Revoke · market-reader')
    await dialog.getByText('Audits, work packages, imported rankings and backlinks').waitFor()
    await accept('Revoke')
    await page.getByText('Access revoked', { exact: true }).waitFor()
    await assert.rejects(client.callTool(request))
  } finally {
    await client.close()
  }
  p.clean()
})
