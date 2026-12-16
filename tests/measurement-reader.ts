import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import type { ProviderOptions } from '@crawlfoundry/core/providers'
import type { Local } from '../tools/local.ts'
import { featureClient, ok } from './features.ts'
import { googleFixture } from './google.ts'
import { analyticsFixture } from './tracking.ts'

// Real connection and consent flows against the isolated fixture transports.
export function measurementFixture() {
  const search = googleFixture()
  search.state.daily = true
  const traffic = analyticsFixture()
  const providers: ProviderOptions = {
    ...traffic.providers,
    ...search.providers,
    now: () => Date.parse('2026-03-31T12:00:00Z'),
  }
  const calls = () => search.calls.length + traffic.calls.length
  async function prepare(t: Local) {
    const owner = await featureClient(t, 'owner')
    const request = OAuthStart.parse(
      await ok(
        await owner.call('google/begin', { provider: 'gsc', label: 'Private search', shared: false }),
      ),
    )
    const state = new URL(request.url).searchParams.get('state')
    assert.ok(state)
    const next = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
    const account = new URLSearchParams(next.headers.get('location')?.split('?')[1]).get('google')
    assert.ok(account)
    const add = async (input: unknown) =>
      ConnectResult.parse(
        await ok(await owner.call('sources/connect', { request: randomUUID(), input })),
      )
    const gsc = await add({ login: { provider: 'gsc', account }, target: search.property })
    const tracking = await add({ provider: 'tracking' })
    assert.ok(gsc.ok && gsc.state.source?.snapshot?.kind === 'search')
    assert.ok(tracking.ok && tracking.state.source?.snapshot?.kind === 'traffic')
    const site = (await owner.dashboard()).sites.find((s) => s.workspaceId === t.fixture.a)
    const googleSearch = site?.indicators?.search?.history?.key
    const monitoring = site?.indicators?.traffic?.history?.key
    assert.ok(googleSearch && monitoring)
    return {
      owner,
      googleSearch,
      monitoring,
      searchSource: gsc.state.source,
      trafficSource: tracking.state.source,
    }
  }
  return { providers, calls, prepare }
}
