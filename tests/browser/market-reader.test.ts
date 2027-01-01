import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketCatalogue } from '@crawlfoundry/contracts/reader'
import { Issued } from '@crawlfoundry/contracts/settings'
import { connect, modern } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('a key with imported evidence from before stays valid until it is revoked on mobile', async () => {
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
  // The page no longer issues these keys, the ones already issued stay.
  const issued = Issued.parse(
    await ok(
      await owner.call('settings/readers', {
        requestId: randomUUID(),
        client: 'market-reader',
        domain: 'garten.example',
        kind: 'mcp',
        scope: 'audit:read market:read',
        confirmed: true,
      }),
    ),
  )
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).first().click()
  await page.getByRole('link', { name: 'Zugriff', exact: true }).click()
  await visible('Ältere Zugänge')
  await page.getByText(/^Audits.*importierte Rankings und Backlinks/).waitFor()
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'Earlier access DE')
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
    await switchLanguage(page, 'EN')
    await switchTheme(page, 'dark')
    await page.reload()
    await visible('Earlier access')
    await visible('Audits, work packages, imported rankings and backlinks')
    await screens('market-reader-en')
    await page.setViewportSize({ width: 375, height: 900 })
    await click('Revoke · market-reader')
    await dialog.getByText('Audits, work packages, imported rankings and backlinks').waitFor()
    await accept('Revoke')
    await page.getByText('market-reader is revoked', { exact: true }).waitFor()
    await assert.rejects(client.callTool(request))
  } finally {
    await client.close()
  }
  p.clean()
})
