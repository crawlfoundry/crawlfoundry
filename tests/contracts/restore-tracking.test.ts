import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { ConnectResult, RecordedVitals, SourceState } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('only a manager can confirm the original embedded counter after a restore', async () => {
  const { providers, calls, websites } = analyticsFixture()
  const send = providers.trackingSend!
  let duringCheck: (() => Promise<void>) | undefined
  let duringLogin: (() => Promise<void>) | undefined
  providers.trackingSend = async (input) => {
    const result = await send(input)
    if (new URL(input.url).pathname.endsWith('/auth/login')) await duringLogin?.()
    if (new URL(input.url).pathname.includes('/websites/')) await duringCheck?.()
    return result
  }
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ providers, worker: false }))
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  const owner = await featureClient(t, 'owner')
  const { a, b } = t.fixture
  const path = 'sources/connect'
  const read = async () => SourceState.parse(await ok(await owner.call('sources/monitoring')))
  const first = ConnectResult.parse(
    await ok(
      await owner.call(path, {
        request: randomUUID(),
        input: { provider: 'tracking' },
      }),
    ),
  )
  assert.ok(first.ok && first.state.source?.snapshot && first.state.install)
  const { id, label, snapshot, fetchedAt } = first.state.source
  assert.equal(websites.get(id), label)
  const query = { id, fetchedAt }
  const vitals = async () =>
    RecordedVitals.parse(await ok(await owner.call('sources/saved-vitals', query)))
  await ok(await owner.call('sources/vitals', { ...query, page: '/see' }))
  const saved = await vitals()
  assert.equal(saved.pages[0]?.path, '/see')

  // Simulate the archived row with its previous epoch. Keep the website and its reports.
  await admin.query('UPDATE data.measurement_source SET epoch=$2 WHERE id=$1', [id, randomUUID()])
  calls.length = 0
  const restored = await read()
  assert.ok(restored.source?.restored && restored.canManage && !restored.install)
  await expectProblem(
    await owner.call(path, {
      request: randomUUID(),
      input: { provider: 'tracking' },
    }),
    409,
  )
  assert.equal(calls.length, 0)
  const request = { request: randomUUID(), input: { provider: 'tracking', restore: id } }
  const confirm = async () => ConnectResult.parse(await ok(await owner.call(path, request)))
  for (const profile of ['reader', 'editor']) {
    const client = await featureClient(t, profile)
    await expectProblem(await client.call(path, request, a), 403)
  }
  await expectProblem(await (await featureClient(t, 'other')).call(path, request, a), 404)
  await expectProblem(await owner.call(path, request, b), 409)
  await expectProblem(
    await owner.call(path, {
      ...request,
      input: { ...request.input, restore: randomUUID() },
    }),
    409,
  )
  await expectProblem(
    await owner.call(path, {
      ...request,
      input: {
        ...request.input,
        connect: { domain: label, location: 'Germany', origin: 'https://stats.example' },
      },
    }),
    400,
  )
  assert.equal(calls.length, 0)

  // A missing collector must never be recreated as an empty replacement.
  websites.delete(id)
  assert.equal((await confirm()).ok, false)
  assert.equal(websites.has(id), false)
  websites.set(id, 'another.example')
  assert.deepEqual(await confirm(), { ok: false, issue: 'mismatch' })
  assert.equal((await read()).install, null)
  websites.set(id, label)
  const toggle = async (enabled: boolean, version: number) => {
    await ok(
      await owner.call('settings/modules', {
        level: 'organization',
        feature: 'monitoring',
        enabled,
        version,
      }),
    )
  }
  duringCheck = () => toggle(false, 0)
  await expectProblem(await owner.call(path, request), 403)
  duringCheck = undefined
  await toggle(true, 1)
  assert.equal((await read()).source?.restored, true)

  // Another tab can finish while this one is still waiting for the login.
  let otherTab: ConnectResult | undefined
  duringLogin = async () => {
    duringLogin = undefined
    otherTab = await confirm()
  }
  const result = await confirm()
  assert.deepEqual(result, otherTab)
  assert.ok(result.ok && result.state.install && !result.state.source?.restored)
  assert.equal(result.state.source?.id, id)
  assert.deepEqual(result.state.source?.snapshot, snapshot)
  assert.deepEqual(await vitals(), saved)
  assert.ok(calls.includes('websites/' + id))
  assert.ok(calls.every((path) => path === 'auth/login' || path === 'websites/' + id))
  calls.length = 0
  assert.deepEqual(await confirm(), result)
  assert.equal(calls.length, 0)
})
