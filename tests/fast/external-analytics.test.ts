import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { adapters } from '@crawlfoundry/core/providers'
import { analyticsServices } from '../analytics-services.ts'

const identity = {
  actor: 'reader',
  customer: randomUUID(),
  org: OrganizationId.parse(randomUUID()),
  site: WorkspaceId.parse(randomUUID()),
  domain: 'garten.example',
}

await test('external visitor reports cover each day of the month and an equally long comparison', async () => {
  const { providers, configurations } = analyticsServices()
  for (const [from, to, previousEnd, length] of [
    ['2026-02-01', '2026-02-28', '2026-01-31', 28],
    ['2024-02-01', '2024-02-29', '2024-01-31', 29],
    ['2026-03-01', '2026-03-31', '2026-02-28', 31],
  ] as const) {
    const api = adapters({ ...providers, now: () => Date.parse(to + 'T12:00:00Z') })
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

await test('Cloudflare never substitutes a shortened month when retention excludes part of it', async () => {
  const { providers, configurations } = analyticsServices()
  const { login, target } = configurations[2]
  const read = (unavailableFrom: string) =>
    adapters({
      ...providers,
      now: () => Date.parse('2026-03-31T12:00:00Z'),
      externalSend: (request) =>
        request.body?.includes('totals:') && request.body.includes(unavailableFrom)
          ? Promise.resolve(JSON.stringify({ errors: [{ message: 'retention limit' }] }))
          : providers.externalSend(request),
    }).read({ identity, login, target })
  const report = TrafficReport.parse(await read('2026-01-29'))
  assert.equal(report.previous, null)
  assert.equal(report.groups.page?.[0]?.before, null)
  await assert.rejects(read('2026-03-01'), { issue: 'unavailable' })
})
