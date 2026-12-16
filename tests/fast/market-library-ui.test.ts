import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketOffers, MarketSelection } from '@crawlfoundry/contracts/market-library'
import { validOffers } from '../../apps/web/src/market-library-data.ts'

await test('published offers require the selected workspace, exact market, dates and coverage', () => {
  const workspaceId = randomUUID()
  const domain = 'shop.example'
  const market = { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: 'Berlin' }
  const input = MarketSelection.parse({
    domain,
    market,
    kind: 'domainSnapshot',
    from: '2026-03-01',
    to: '2026-03-31',
    page: 1,
  })
  const info = {
    domain,
    market,
    date: input.from,
    delivery: 'library',
    source: 'Archiv',
    origin: 'history',
    depth: 20,
    partial: true,
    total: 81,
  }
  const page = (change: Record<string, unknown> = {}) =>
    MarketOffers.parse({
      workspaceId,
      enabled: true,
      total: 1,
      items: [
        {
          token: 'a'.repeat(64),
          info: { ...info, ...change },
          maximumCents: 0,
          count: 4,
          documentId: null,
        },
      ],
    })
  assert.ok(validOffers(page(), input, workspaceId))
  assert.ok(validOffers(page({ date: input.to }), input, workspaceId))
  assert.ok(!validOffers(page(), input, randomUUID()))
  assert.ok(!validOffers(page(), { ...input, kind: 'marketLinks' }, workspaceId))
  assert.ok(validOffers(page({ depth: undefined }), { ...input, kind: 'marketLinks' }, workspaceId))
  const same = page()
  assert.ok(
    !validOffers({ ...same, items: same.items.concat(same.items), total: 2 }, input, workspaceId),
  )
  for (const change of [
    { domain: 'other.example' },
    { date: '2026-02-28' },
    { date: '2026-04-01' },
    { delivery: undefined },
    { partial: false },
    { total: 2 },
    { depth: undefined },
    { market: { ...market, location: null } },
    { market: { ...market, language: 'en' } },
    { market: { ...market, market: 'AT' } },
    { market: { ...market, device: 'desktop' } },
  ])
    assert.ok(!validOffers(page(change), input, workspaceId))
})
