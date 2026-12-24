// How an order for local search volume ends when nothing arrives.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ProviderError } from '../../packages/core/src/fault.ts'
import { accountPace } from '../../packages/core/src/providers/dataforseo-client.ts'
import { buyLocalVolume, findLocalVolume } from '../../packages/core/src/providers/local-volume.ts'
import { volumeHint } from '../../apps/web/src/local-volume-hint.ts'
import { productionSupplier } from '../../packages/core/src/market-supplier-secret.ts'
import type { Transport } from '../../packages/core/src/providers/provider-http.ts'

const site = '00000000-0000-4000-8000-000000000001'
const config = productionSupplier.parse({
  organizationId: site,
  workspaceId: site,
  customerId: site,
  grantId: site,
  keepCopy: true,
  provider: 'dataforseo',
  login: 'test@example.org',
  password: 'simulated-simulated',
  validUntil: Date.now() + 3_600_000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  keywords: true,
})
const request = {
  id: '7a7f0c0e-6f0b-4b7e-9d0c-5d1f5a1c2b3d',
  locationCode: 1004234,
  language: 'de',
  phrases: [{ key: 'zahnarzt', phrase: 'zahnarzt' }],
}
const buy = (send: Transport, stop = new AbortController().signal) =>
  buyLocalVolume(
    config,
    request,
    '0.09',
    { stop, leave: () => !stop.aborted },
    { dispatch: () => Promise.resolve(true), reached: () => Promise.resolve() },
    send,
  )
const never: Transport = () => new Promise<string>(() => undefined)

await test('a supplier that never answers is an outage, a stop or our own pace is none', async (t) => {
  const sleep = accountPace.sleep
  t.after(() => (accountPace.sleep = sleep))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const settled = () => new Promise<void>((done) => setImmediate(done))
  const hanging = buy(never)
  await settled()
  t.mock.timers.tick(45_000)
  assert.deepEqual(await hanging, { state: 'unsent', outage: true })

  // A first answer, then our own pause. The next call began too late to tell anything.
  accountPace.sleep = (ms) => new Promise((done) => setTimeout(done, ms * 4))
  let calls = 0
  const paused = buy(() =>
    ++calls === 1
      ? Promise.resolve('{"status_code":50000,"cost":0,"tasks":[]}')
      : new Promise(() => undefined),
  )
  await settled()
  t.mock.timers.tick(40_000)
  await settled()
  assert.equal(calls, 2)
  t.mock.timers.tick(5_000)
  assert.deepEqual(await paused, { state: 'unsent', outage: false })
  accountPace.sleep = sleep

  // The real connection gives up after 10 seconds, so the check ends between two tries.
  accountPace.sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  let tries = 0
  const timedOut = buy(() => {
    tries++
    return new Promise((_, fail) => setTimeout(() => fail(new ProviderError('unavailable')), 10_000))
  })
  for (let second = 0; second < 45; second++) {
    await settled()
    t.mock.timers.tick(1_000)
  }
  assert.equal(tries, 2)
  assert.deepEqual(await timedOut, { state: 'unsent', outage: true })
  accountPace.sleep = sleep

  const stop = new AbortController()
  const stopped = buy(never, stop.signal)
  await settled()
  stop.abort()
  assert.deepEqual(await stopped, { state: 'unsent', outage: false })

  // The supplier only said that we ask too fast. The pause outlasts the check.
  accountPace.sleep = () => new Promise(() => undefined)
  const limited = buy(() => Promise.resolve('{"status_code":40202,"cost":0,"tasks":[]}'))
  await settled()
  t.mock.timers.tick(45_000)
  assert.deepEqual(await limited, { state: 'unsent', outage: false })
})

await test('the details claim a charge only with an amount and a search only while it runs', () => {
  const none = {
    ...{ kept: false, lost: false, searching: false, chargedCents: null, actualUsd: null },
    ...{ externalUsd: null, finishedAt: null },
  }
  const lost = { ...none, lost: true }
  assert.equal(volumeHint({ ...lost, chargedCents: 9, actualUsd: '0.09' }, 'failed'), 'odVolumeLost')
  assert.equal(volumeHint({ ...lost, chargedCents: 0 }, 'failed'), 'odVolumeLostFree')
  assert.equal(volumeHint({ ...lost, chargedCents: 0, actualUsd: '0' }, 'failed'), 'odVolumeLostFree')
  assert.equal(volumeHint({ ...lost, kept: true, chargedCents: 9 }, 'failed'), 'odVolumeKept')
  assert.equal(volumeHint({ ...none, searching: true }, 'unresolved'), 'odVolumeOpen')
  // Settled without a receipt: the balance is free, the own account keeps counting.
  const late = { ...none, searching: true, finishedAt: 1 }
  assert.equal(volumeHint(late, 'unresolved'), 'odVolumeSearch')
  assert.equal(volumeHint({ ...late, externalUsd: '0.09' }, 'unresolved'), 'odVolumeOpen')
  assert.equal(volumeHint(none, 'unresolved'), 'odVolumeUnknown')
  assert.equal(volumeHint(none, 'completed'), null)
})

await test('only a processed task is a receipt, a refused try never is', async () => {
  const sentAt = Date.now() - 200_000
  const stamp = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ')
  const line = (id: string, status: string, cost: number, at: number) => ({
    ...{ id, url: 'v3/keywords_data/google_ads/search_volume/live', status, cost },
    datetime_posted: stamp(at) + ' +00:00',
    metadata: {
      ...{ api: 'keywords_data', function: 'search_volume', se: 'google_ads' },
      ...{ location_code: 1004234, language_code: 'de', tag: request.id, keywords: ['zahnarzt'] },
    },
  })
  const early = line('12241459-1535-0216-0000-3a2b1c0d9e81', '40202', 0, sentAt - 180_000)
  const real = line('12241459-1535-0216-0000-3a2b1c0d9e82', '20000', 0.09, sentAt)
  const find = (...rows: (typeof early)[]) =>
    findLocalVolume(
      config,
      { id: request.id, locationCode: 1004234, language: 'de', ordered: 1, sentAt },
      new AbortController().signal,
      // Like the supplier, the list starts where the request asks for.
      ({ body }) => {
        const [asked] = JSON.parse(body ?? '[]') as { datetime_from: string }[]
        const result = rows.filter((row) => row.datetime_posted >= asked!.datetime_from)
        const task = { status_code: 20000, cost: 0, path: ['v3', 'keywords_data', 'id_list'] }
        return Promise.resolve(
          JSON.stringify({
            ...{ status_code: 20000, cost: 0, tasks_count: 1, tasks_error: 0 },
            tasks: [{ ...task, result_count: result.length, result }],
          }),
        )
      },
    )
  assert.equal(await find(early), null)
  // Even inside the window a refused try proves nothing about the lost one.
  assert.equal(await find({ ...early, datetime_posted: real.datetime_posted }), null)
  assert.deepEqual(await find(early, real), { taskId: real.id, externalUsd: '0.09' })
})
