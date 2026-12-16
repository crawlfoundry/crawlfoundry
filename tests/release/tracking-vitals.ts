import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { dashboardStart, TrafficReport, VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { adapters, providerHttp, type ProviderRequest } from '@crawlfoundry/core/providers'
import { startTracking } from '../../tools/monitoring.ts'

const directory = process.argv[2]
if (!directory) throw new Error('Provide the path to a built standalone Umami checkout')
await using service = await startTracking(directory)
const { tracking } = service
assert.equal(new URL(tracking.address).hostname, '127.0.0.1')
const send = providerHttp(tracking.address)
const now = Date.now()
const input = {
  identity: {
    actor: 'reader',
    customer: randomUUID(),
    org: OrganizationId.parse(randomUUID()),
    site: WorkspaceId.parse(randomUUID()),
    domain: 'field-garden.example',
  },
  target: randomUUID(),
  login: { provider: 'tracking' as const },
}
const summaries: ProviderRequest[] = []
const api = adapters({
  tracking,
  now: () => now,
  trackingSend: (request) => {
    if (new URL(request.url).pathname.endsWith('/performance/stats')) summaries.push(request)
    return send(request)
  },
})
const read = async () => TrafficReport.parse(await api.read(input)).vitals
const record = (
  daysAgo: number,
  url: string,
  device: string,
  values: Partial<Record<VitalMetric, number>>,
) =>
  send({
    url: tracking.address + '/api/send',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'performance',
      payload: {
        website: input.target,
        hostname: input.identity.domain,
        timestamp: Math.floor((now - daysAgo * 86400000) / 1000),
        userAgent: 'fixture ' + device,
        device,
        url,
        ...values,
      },
    }),
  })

assert.equal(await read(), null)
await record(3, '/first', 'desktop', { lcp: 1400, fcp: 1200, ttfb: 200, cls: 0 })
const single = await read()
assert.ok(single?.details)
assert.equal(single.cls, 0)
assert.equal(single.details.cls.count, 1)
assert.equal(single.inp, null)
assert.equal(single.details.inp.count, 0)

await record(2, '/next', 'mobile', { lcp: 2200, fcp: 1400, ttfb: 300, inp: 80 })
await record(2, '/next', 'mobile', { fcp: 1600, ttfb: 400, inp: 200 })
await record(1, '/first', 'custom', { ttfb: 500 })
await record(33, '/first', 'mobile', { fcp: 40000, ttfb: 20000, lcp: 50000, inp: 1000, cls: 0.71 })
const report = await read()
assert.ok(report?.details)
assert.equal(report.count, 4)
assert.deepEqual(
  VitalMetric.options.map((key) => report[key]),
  [2000, 170, 0, 1500, 425],
)
assert.deepEqual(
  VitalMetric.options.map((key) => report.details?.[key].count),
  [2, 2, 1, 3, 4],
)
const monthStart = dashboardStart(now, 30)
assert.equal(report.details.ttfb.daily?.length, 1 + Math.floor((now - monthStart) / 86400000))
assert.equal(report.details.ttfb.daily?.[0]?.date, new Date(monthStart).toISOString().slice(0, 10))
assert.deepEqual(
  report.details.ttfb.daily?.slice(-5).map((day) => day.p75),
  [null, 200, 375, 500, null],
)
assert.deepEqual(report.details.ttfb.devices, [
  { device: 'mobile', count: 2, p75: 375 },
  { device: 'desktop', count: 1, p75: 200 },
])
assert.doesNotMatch(JSON.stringify(report), /custom|\/first|\/next/)

// This release ignores the metric parameter on /stats. Reproduce the upstream
// behavior with the exact request and interval that produced the snapshot.
const request = summaries.at(-1)
assert.ok(request)
const raw = await send({ ...request, url: request.url + '&metric=ttfb' })
assert.equal(z.object({ count: z.int() }).parse(JSON.parse(raw)).count, 2)

const page = await api.vitals(input, now, '/next')
assert.ok(page?.details)
assert.equal(page.ttfb, 375)
assert.equal(page.lcp, 2200)
assert.equal(page.cls, null)
assert.deepEqual(page.details.ttfb.devices, [{ device: 'mobile', count: 2, p75: 375 }])
assert.deepEqual(
  page.details.ttfb.daily?.slice(-4).map((day) => day.p75),
  [null, 375, null, null],
)
assert.equal(await api.vitals(input, now, '/nex'), null)
assert.equal(await api.vitals(input, now - 2 * 86400000 - 60000, '/next'), null)
console.log('Umami 3.5.1 field metrics, samples, daily gaps, devices and exact page filters passed.')
