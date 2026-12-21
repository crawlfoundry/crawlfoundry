import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { SourceState, type SourceFeature } from '@crawlfoundry/contracts/sources'
import type { ReportData } from '@crawlfoundry/contracts/monitoring'
import { googleFixture, trafficFixture } from '../analytics-fixture.ts'

// The website's sources answer as connected, each with the fixed report of the
// fixture as its stored snapshot. Nothing is fetched from a provider and the
// overview shows real stored data instead of example data.
export async function connectedSources(page: Page, workspaceId: string, domain: string) {
  const at = Date.UTC(2026, 11, 14, 6)
  const state = (feature: SourceFeature, snapshot: ReportData) =>
    SourceState.parse({
      workspaceId,
      feature,
      canManage: false,
      canRefresh: false,
      providers: [],
      install: null,
      source: {
        id: randomUUID(),
        provider: feature === 'googleSearch' ? 'gsc' : 'ga4',
        target: feature === 'googleSearch' ? 'sc-domain:' + domain : 'properties/42',
        label: domain,
        restored: false,
        createdAt: at,
        attemptedAt: at,
        fetchedAt: at,
        receivedAt: null,
        loading: false,
        failure: null,
        snapshot,
      },
    })
  for (const [feature, snapshot] of [
    ['googleSearch', googleFixture],
    ['monitoring', trafficFixture],
  ] as const) {
    // One connection per feature: every read returns the same source.
    const json = state(feature, snapshot)
    await page.route('**/sources/' + feature, async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      await route.fulfill({ response, json })
    })
  }
}
