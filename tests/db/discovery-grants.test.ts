import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { storeDocument } from '@crawlfoundry/core'
import { answerLab, keywordDiscovery as store } from '@crawlfoundry/database'
import { workspaceCommand } from '../../packages/core/src/access.ts'
import { setup } from '../setup.ts'
import { labPrice } from './answer-lab-fixture.ts'
import { code, fanout, overview, world } from './keyword-discovery-fixture.ts'

const related = { kind: 'related', modes: ['related', 'suggestions'], limit: 10 }
const competitor = { kind: 'competitor', domain: 'other.example', limit: 30 }
const charges = `SELECT t.state,t.charged_cents,u.cost_cents,
    (SELECT count(*)::int FROM data.discovery_send s WHERE s.task_id=t.id) sends
  FROM data.discovery_task t LEFT JOIN app.provider_usage u ON u.id=t.id WHERE t.id=$1`

await test('Discovery quotes bind domain permissions, profile revision and operator hold even with stale caches', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 30 })
  const { a, owner } = t.fixture
  await w.start()
  const price = await w.discovery.price(owner, a, 1, { kind: 'competitor', limit: 30 })
  assert.ok(price.maximumCents > 0)
  for (const gapOnly of [false, true]) {
    const blocked = { ...competitor, limit: 31, gapOnly }
    assert.equal(await code(() => w.discovery.quote(owner, a, 1, blocked)), 'not_configured')
    assert.equal(
      await code(() => w.discovery.price(owner, a, 1, { kind: 'competitor', limit: 31, gapOnly })),
      'not_configured',
    )
  }
  const offer = await w.discovery.quote(owner, a, 1, competitor)
  assert.ok(!JSON.stringify(offer).includes('grantId'))
  const spendBefore = await w.discovery.budget(owner, a)
  await t.admin.query("UPDATE app.provider_setting SET version=version+1 WHERE kind='dataforseo'")
  assert.equal(await code(() => w.confirm(owner, a, 1, offer)), 'conflict')
  assert.deepEqual(await w.discovery.budget(owner, a), spendBefore)
  assert.deepEqual((await t.admin.query(charges, [offer.id])).rows, [
    { state: 'quoted', charged_cents: null, cost_cents: null, sends: 0 },
  ])
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, related)), 'not_configured')
  assert.equal(w.supplier.length, 0)
})

await test('a grant replaced during the account check cannot send using cached credentials', async () => {
  await using t = await setup()
  await using w = await world(t, {
    accountCheck: async () => {
      await t.admin.query(
        "UPDATE app.provider_setting SET grant_id=gen_random_uuid() WHERE kind='dataforseo'",
      )
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const offer = await w.discovery.quote(owner, a, 1, related)
  const order = await w.confirm(owner, a, 1, offer)
  await w.drain()
  assert.equal(w.supplier.length, 1)
  assert.equal(w.posts(), 0)
  assert.deepEqual((await t.admin.query(charges, [order.id])).rows, [
    { state: 'failed', charged_cents: 0, cost_cents: 0, sends: 0 },
  ])
})

await test('removing the profile during delivery preserves the first answer and stops the second purchase', async () => {
  await using t = await setup()
  await using w = await world(t, {
    dataforseo: async (request) => {
      await t.admin.query("DELETE FROM app.provider_setting WHERE kind='dataforseo'")
      return overview(request, ['Bohnenkaffee mit Milch'])
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, related))
  await w.drain()
  assert.equal(w.posts(), 1)
  assert.deepEqual((await t.admin.query(charges, [order.id])).rows, [
    { state: 'partial', charged_cents: 2, cost_cents: 2, sends: 1 },
  ])
  const results = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  assert.ok(results.rows.some((row) => row.phrase === 'Bohnenkaffee mit Milch'))
})

await test('an open Discovery acceptance blocks only its own task, including rollback, takeover and the old SQL signature', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, owner } = t.fixture
  await w.start(a)
  await w.start(b)
  const first = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, related))
  const other = await w.confirm(owner, b, 1, await w.discovery.quote(owner, b, 1, { kind: 'metrics' }))
  const lease = randomUUID()
  const claim = await w.worker.process((tx) => store.claim(tx, lease, first.id))
  assert.ok(claim && claim !== 'skipped')
  const plan = z
    .object({
      binding: z.record(z.string(), z.unknown()),
      requests: z.array(z.record(z.string(), z.unknown())),
      maximumUsd: z.array(z.string()),
    })
    .parse(claim.plan)
  const permit = (step: number, maximum = plan.maximumUsd[step]!, request = plan.requests[step]!) =>
    w.worker.process((tx) =>
      store.labsPermission(tx, first.id, lease, step, plan.binding, request, maximum, true),
    )
  // Only the AI server can call the old signature, and never for a market task.
  await assert.rejects(
    w.worker.process((tx) => store.intent(tx, first.id, lease, 0, 0, '0.01')),
    {
      code: 'forbidden',
    },
  )
  assert.equal(await t.app.entry((tx) => store.intent(tx, first.id, lease, 0, 0, '0.01')), 'revoked')
  assert.equal(
    await w.worker.process((tx) =>
      store.labsPermission(tx, other.id, lease, 0, plan.binding, plan.requests[0]!, '0.01', true),
    ),
    'lost',
  )
  assert.equal(await permit(0, '0.001'), 'revoked')
  assert.equal(await permit(0, undefined, plan.requests[1]), 'revoked')
  await assert.rejects(
    w.worker.process(async (tx) => {
      assert.equal(
        await store.labsPermission(
          tx,
          first.id,
          lease,
          0,
          plan.binding,
          plan.requests[0]!,
          plan.maximumUsd[0]!,
          true,
        ),
        'ok',
      )
      throw new Error('forced rollback')
    }),
    /forced rollback/,
  )
  assert.deepEqual((await Promise.all([permit(0), permit(0)])).sort(), ['ok', 'sent'])
  assert.equal(await permit(1), 'sent')
  await w.expire(first.id)
  await w.drain()
  assert.equal(w.posts(), 1)
  assert.deepEqual((await t.admin.query(charges, [first.id])).rows, [
    { state: 'unresolved', charged_cents: 0, cost_cents: 2, sends: 1 },
  ])
  assert.deepEqual((await t.admin.query(charges, [other.id])).rows, [
    { state: 'completed', charged_cents: 2, cost_cents: 2, sends: 1 },
  ])
})

await test('saved searches stay with the answering website and Google questions are related searches', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a, b, other } = t.fixture
  const text = 'Welche Kaffeemaschine ist leise?'
  const question = await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: text,
    body: { kind: 'prompt', text, market: 'DE', language: 'de', brand: 'Foundry', tracked: true },
  })
  for (const [provider, phrase] of [
    ['openai', 'flüsterleiser vollautomat'],
    ['google_ai_mode', 'wie laut sind siebträger'],
  ] as const) {
    const id = randomUUID()
    const at = Date.now()
    await t.admin.query(
      `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,maximum_cents,started_at)
       VALUES ($1,$2,$3,gen_random_uuid(),$4,repeat('a',64),$5,repeat('b',64),$5,0,$6)`,
      [id, a, question.id, owner.subject, provider, at],
    )
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES ($1,$2,'answer',$3,$4,repeat('a',64),$5,$5)`,
      [
        a,
        id,
        provider,
        {
          kind: 'answer',
          prompt: question.id,
          model: provider,
          observedAt: at,
          response: 'Antwort',
          citations: [],
          sources: [],
          followUps: [phrase],
        },
        at,
      ],
    )
  }
  await w.start()
  await w.start(b)
  const found = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  assert.deepEqual(found.rows.find((r) => r.phrase === 'flüsterleiser vollautomat')?.provenance, [
    {
      source: 'fanout',
      seed: 'Kaffeemaschine',
      provider: 'openai',
      model: 'openai',
      prompt: text,
    },
  ])
  assert.deepEqual(found.rows.find((r) => r.phrase === 'wie laut sind siebträger')?.sources, [
    'serp_related',
  ])
  assert.equal((await w.discovery.candidates(owner, b, 1, { tab: 'fanout' })).total, 0)
  const proof = randomUUID()
  const retained = await t.admin.query(
    `SELECT data.discovery_origins(
    (SELECT jsonb_agg(jsonb_build_object('source','fanout','answer',gen_random_uuid())) FROM generate_series(1,12))
      || jsonb_build_array(jsonb_build_object('source','fanout_stated','order',$1::uuid)))
    @> jsonb_build_array(jsonb_build_object('order',$1::uuid)) AS retained`,
    [proof],
  )
  assert.deepEqual(retained.rows, [{ retained: true }])
  const google = 'wie laut sind siebträger'
  const before = await w.discovery.exportFile(owner, a, 1, { exact: google })
  assert.equal(before.omitted, 1)
  assert.ok(!before.text.includes(google))
  await w.discovery.extend(owner, a, 1, { seeds: [google] })
  const independent = await w.discovery.exportFile(owner, a, 1, { exact: google })
  assert.equal(independent.omitted, 0)
  assert.ok(independent.text.includes(google))
  await t.admin.query(
    "DELETE FROM data.document WHERE workspace_id=$1 AND kind='answer' AND title='openai'",
    [a],
  )
  const hidden = 'flüsterleiser vollautomat'
  assert.equal((await w.discovery.candidates(owner, a, 1, { exact: hidden })).total, 0)
  await w.discovery.extend(owner, a, 1, { seeds: [hidden] })
  const again = await w.discovery.candidates(owner, a, 1, { exact: hidden })
  assert.deepEqual(again.rows[0]?.sources, ['seed'])
  assert.equal(w.ai.length, 0)
  assert.notEqual(await code(() => w.discovery.models(other, a)), 'ok')
  assert.notEqual(await code(() => w.discovery.quote(other, a, 1, fanout)), 'ok')
})

await test('AI admission needs a matching delivery and a replay creates no second job', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a, org } = t.fixture
  await w.start()
  const { id, maximumCents, priceVersion } = await w.discovery.quote(owner, a, 1, fanout)
  const key = randomUUID()
  let admitted = false
  await assert.rejects(
    workspaceCommand(t.app, owner, a, async (tx, scope) => {
      assert.equal(await store.admit(tx, scope, id, key, maximumCents, priceVersion), 'ok')
      admitted = true
      // Deliberately omit enqueue. The deferred check must reject the commit.
    }),
    { code: 'forbidden' },
  )
  assert.equal(admitted, true)
  const confirm = () =>
    w.discovery.confirm(owner, a, 1, key, { id, maximumCents, priceVersion, confirmed: true })
  assert.equal((await confirm()).state, 'queued')
  assert.equal((await confirm()).state, 'queued')
  const jobs = await t.admin.query(
    "SELECT data FROM pgboss.job WHERE name='keyword-discovery-v1' AND id=$1",
    [id],
  )
  assert.deepEqual(jobs.rows, [{ data: { v: 1, id, workspaceId: a, organizationId: org } }])
  await w.drain()
  assert.equal(w.ai.length, 1)
})

await test('the web server cannot take a market order and a changed AI account stops dispatch', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.start()
  const buy = async (input: object) =>
    w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, input))
  const market = await buy(related)
  assert.equal(await t.app.entry((tx) => store.claim(tx, randomUUID(), market.id, false, true)), null)
  const order = await buy(fanout)
  assert.equal(await w.worker.process((tx) => store.claim(tx, randomUUID(), order.id)), null)
  await assert.rejects(
    workspaceCommand(t.app, owner, a, (tx) => store.claim(tx, randomUUID(), order.id, false, true)),
    { code: 'forbidden' },
  )
  await t.admin.query("UPDATE app.provider_setting SET version=version+1 WHERE kind='openrouter'")
  assert.equal(await w.runner.step(order.id), true)
  assert.equal(w.ai.length, 0)
  assert.partialDeepStrictEqual((await t.admin.query(charges, [order.id])).rows, [{ sends: 0 }])
})

await test('lab purchases refuse relay and cloud plans and never open a reservation', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  for (const channel of ['cloud', 'connect'] as const) {
    await assert.rejects(
      workspaceCommand(t.app, owner, a, (tx, s) =>
        answerLab.preview(tx, s, randomUUID(), {
          id: randomUUID(),
          revision: 1,
          purpose: 'answers',
          count: 5,
          digest: 'x',
          model: 'model',
          priceHash: 'price',
          price: labPrice('model'),
          channel,
          maximumCents: 50,
          rate: '1',
          expiresAt: Date.now() + 60000,
        }),
      ),
      { code: 'conflict' },
    )
  }
  assert.equal(
    (await t.admin.query("SELECT FROM jobs.company_brief WHERE source='answer_lab'")).rowCount,
    0,
  )
  assert.equal((await t.admin.query('SELECT FROM jobs.answer_lab_part')).rowCount, 0)
})
