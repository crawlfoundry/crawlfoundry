import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { askFanout, fanoutTarget } from '../../packages/core/src/keyword-discovery-fanout.ts'
import { setup } from '../setup.ts'
import { fanout, world } from './keyword-discovery-fixture.ts'

await test('rotation after intent blocks a stale account and uncertain BYOK spend remains held on the operator ledger', async () => {
  await using t = await setup()
  await using life = new AsyncDisposableStack()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const worker = await t.worker()
  life.defer(() => worker.close())
  const settings = providerSettingsService(t.app, key, providerHub(t.app, key), modelProbe)
  const hub = providerHub(worker, key)
  const meter = installationMeter(worker)
  const model = 'openai/gpt-6-luna'
  const question = {
    text: 'Welche Kaffeemaschine ist gut?',
    seed: 'kaffee',
    language: 'de' as const,
    market: 'DE' as const,
  }
  const save = (version: number) =>
    settings.save(owner, {
      kind: 'openrouter',
      version,
      settings: { models: [model], eurPerUsd: '0.92', monthlyLimitCents: 5000 },
      secret: 'sk-or-local-fixture-key-' + version,
    })
  assert.ok((await save(0)).ok)
  await hub.refresh()
  const first = fanoutTarget(hub.profile(), 'openrouter', model)!
  const a = randomUUID()
  const b = randomUUID()
  let rotated = false
  let sends = 0
  const send = () => {
    sends++
    return Promise.resolve(
      JSON.stringify({
        id: 'resp_byok',
        model,
        status: 'completed',
        output: [],
        usage: { is_byok: true, cost: 0.0001 },
      }),
    )
  }
  const stale = await askFanout(
    hub.profile(),
    meter,
    first,
    question,
    a,
    async () => {
      rotated = (await save(1)).ok
      return true
    },
    send,
  )
  assert.equal(rotated, true)
  assert.equal(sends, 0)
  assert.deepEqual(stale.parts, [{ part: 0, costEur: '0' }])
  await hub.refresh()
  const fresh = fanoutTarget(hub.profile(), 'openrouter', model)!
  assert.equal(fresh.maximumCents, first.maximumCents)
  assert.notEqual(fresh.tariff, first.tariff)
  const uncertain = await askFanout(
    hub.profile(),
    meter,
    fresh,
    question,
    b,
    () => Promise.resolve(true),
    send,
  )
  assert.equal(uncertain.state, 'failed')
  assert.equal(uncertain.parts[0]?.receipt?.usd, '0.0001')
  assert.equal(uncertain.parts[0]?.costEur, null)
  assert.equal(sends, 1)
  const rows = await t.admin.query(
    "SELECT id,maximum_cents,cost_cents FROM app.provider_usage WHERE id IN ($1,$2) ORDER BY visibility_binding->>'version'",
    [a, b],
  )
  assert.deepEqual(rows.rows, [
    { id: a, maximum_cents: first.maximumCents, cost_cents: 0 },
    { id: b, maximum_cents: fresh.maximumCents, cost_cents: null },
  ])
})

await test('an unbound legacy OpenRouter plan preserves older bills, holds missing receipts and sends nothing', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, {
    ...fanout,
    prompts: ['Welche Kaffeemaschine ist gut?', 'Wie entkalkt man eine Kaffeemaschine?'],
  })
  const { id } = await w.confirm(owner, a, 1, quote)
  await t.admin.query("UPDATE data.discovery_task SET plan=plan #- '{models,0,tariff}' WHERE id=$1", [
    id,
  ])
  const lease = randomUUID()
  const receipt = { provider: 'openrouter' as const, hash: 'd'.repeat(64), usd: '0.01' }
  await w.worker.process(async (tx) => {
    const task = await store.claim(tx, lease, id)
    assert.ok(task && task !== 'skipped')
    assert.equal(await store.intent(tx, id, lease, 0, 0, quote.lines[0]!.unitPrice), 'revoked')
  })
  // Only historical rows can have multiple parts or lack a bound tariff.
  await t.admin.query(
    `INSERT INTO data.discovery_send(task_id,step,part,sender,state,maximum_eur,sent_at)
     VALUES($1,0,0,$2,'sent',0.12,$3),($1,0,1,$2,'sent',0.02,$3)`,
    [id, lease, Date.now()],
  )
  assert.equal(
    await w.worker.process((tx) => store.answer(tx, id, lease, 0, 0, '0.0092', receipt)),
    true,
  )
  await w.expire(id)
  await w.drain()
  const [done] = (await w.discovery.orders(owner, a, 1)).orders
  assert.deepEqual([done?.state, done?.chargedCents, done?.heldCents], ['unresolved', 1, 2])
  const sends = await t.admin.query(
    'SELECT step,part,state,cost_eur::text AS cost,receipt FROM data.discovery_send WHERE task_id=$1 ORDER BY step,part',
    [id],
  )
  assert.deepEqual(sends.rows, [
    { step: 0, part: 0, state: 'answered', cost: '0.0092000000', receipt },
    { step: 0, part: 1, state: 'sent', cost: null, receipt: null },
  ])
  assert.equal(w.ai.length, 0)
})
