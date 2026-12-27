import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { adapters, ProviderResponse } from '@crawlfoundry/core/providers'
import { analyticsServices } from '../analytics-services.ts'

const identity = {
  actor: 'reader',
  customer: randomUUID(),
  org: OrganizationId.parse(randomUUID()),
  site: WorkspaceId.parse(randomUUID()),
  domain: 'garten.example',
}

await test('external visitor reports cover each of the 30 days and an equally long comparison', async () => {
  const { providers, configurations } = analyticsServices()
  for (const [from, to, previousEnd, length] of [
    ['2026-01-30', '2026-02-28', '2026-01-29', 30],
    ['2024-01-31', '2024-02-29', '2024-01-30', 30],
    ['2026-03-02', '2026-03-31', '2026-03-01', 30],
  ] as const) {
    // A report ends yesterday: read at noon of the day after its last day.
    const api = adapters({ ...providers, now: () => Date.parse(to + 'T12:00:00Z') + 86400000 })
    for (const { login, target } of configurations) {
      const { current, previous } = TrafficReport.parse(await api.read({ identity, login, target }))
      assert.deepEqual(current.period, { from, to }, login.provider)
      assert.equal(current.days.length, length)
      assert.equal(previous?.days.length, length)
      assert.equal(previous?.period.to, previousEnd)
      assert.equal(current.days.at(-1)?.views, current.values.views)
    }
  }
})

await test('live failures preserve the period, access and quota failures remain visible', async () => {
  const { providers, configurations } = analyticsServices()
  for (const { login, target } of configurations) {
    if (login.provider === 'matomo') continue
    const read = (status: number) =>
      adapters({
        ...providers,
        now: () => Date.parse('2026-04-01T12:00:00Z'),
        externalSend: (request) => {
          if (request.body?.includes('recent:') || request.body?.includes('T11:55:00Z'))
            throw new ProviderResponse(status)
          return providers.externalSend(request)
        },
      }).read({ identity, login, target })
    const saved = TrafficReport.parse(await read(503))
    assert.equal(saved.live, null)
    assert.equal(saved.current.days.length, 30)
    await assert.rejects(read(401), { issue: 'access' })
    await assert.rejects(read(429), { issue: 'quota' })
  }
})

await test('Cloudflare never substitutes a shortened window when retention excludes part of it', async () => {
  const { providers, configurations } = analyticsServices()
  const { login, target } = configurations[2]
  const read = (unavailableFrom: string) =>
    adapters({
      ...providers,
      now: () => Date.parse('2026-04-01T12:00:00Z'),
      externalSend: (request) =>
        request.body?.includes('totals:') && request.body.includes(unavailableFrom)
          ? Promise.resolve(JSON.stringify({ errors: [{ message: 'retention limit' }] }))
          : providers.externalSend(request),
    }).read({ identity, login, target })
  const report = TrafficReport.parse(await read('2026-01-31'))
  assert.equal(report.previous, null)
  assert.equal(report.groups.page?.[0]?.before, null)
  await assert.rejects(read('2026-03-02'), { issue: 'unavailable' })
})
