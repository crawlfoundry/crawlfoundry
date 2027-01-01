import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import {
  fanout,
  quoteAllModels,
  eraseTrash,
  world,
  listing,
  type Live,
  interrupted,
  confirmedReceipt,
  openReceipt,
} from './keyword-discovery-fixture.ts'

await test('only a matching free lookup can bill an incomplete Labs response, never deliver its rows', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  let list = ''
  const id = randomUUID()
  let calls = 0
  await using w = await world(t, {
    dataforseo: (request, reply) => {
      if (request.url.endsWith('/id_list')) return Promise.resolve(list)
      const live = JSON.parse(reply()) as Live
      const [task] = live.tasks
      list = listing(task, id)
      if (++calls === 1) delete task.id
      else delete task.result // The listing belongs to a different task ID.
      return Promise.resolve(JSON.stringify(live))
    },
  })
  await w.start()
  for (const recovered of [true, false]) {
    const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
    assert.ok(quote.purchased > 0)
    const { id: order } = await w.confirm(owner, a, 1, quote)
    await w.drain()
    const result = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === order)
    assert.equal(result?.state, recovered ? 'failed' : 'unresolved')
    assert.equal(result?.chargedCents, recovered ? 2 : 0)
    assert.equal(result?.heldCents, recovered ? 0 : quote.maximumCents)
    assert.equal((await w.discovery.get(owner, a, 1)).measured, 0)
    if (!recovered) {
      const row = await t.admin.query('SELECT review_at FROM data.discovery_send WHERE task_id=$1', [
        order,
      ])
      assert.deepEqual(row.rows, [{ review_at: null }])
    }
    const sends = await t.admin.query('SELECT state,receipt FROM data.discovery_send WHERE task_id=$1', [
      order,
    ])
    assert.deepEqual(
      sends.rows,
      recovered
        ? [
            {
              state: 'answered',
              receipt: {
                provider: 'dataforseo',
                hash: createHash('sha256').update(id).digest('hex'),
                usd: '0.0125',
              },
            },
          ]
        : [{ state: 'sent', receipt: null }],
    )
  }
  assert.equal(w.posts(), 4)
  assert.equal(w.supplier.filter((r) => r.url.endsWith('/live')).length, 2)
  const lookups = w.supplier.filter((r) => r.url.endsWith('/id_list'))
  assert.equal(lookups.length, 2)
  assert.ok(lookups.every((r) => r.method === 'POST' && !r.body?.includes('Kaffee')))
})

await test('a foreign payload and foreign listing stop subsequent purchases within the same order', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  let list = ''
  await using w = await world(t, {
    dataforseo: (request, reply) => {
      if (request.url.endsWith('/id_list')) return Promise.resolve(list)
      const live = JSON.parse(reply()) as Live
      const [task] = live.tasks
      task.data.limit = 99
      list = listing(task, task.id!)
      return Promise.resolve(JSON.stringify(live))
    },
  })
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, {
    kind: 'related',
    modes: ['related', 'ideas', 'suggestions'],
    limit: 10,
  })
  const { id } = await w.confirm(owner, a, 1, quote)
  await w.drain()
  const done = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === id)
  assert.equal(done?.state, 'unresolved')
  assert.equal(done?.chargedCents, 0)
  assert.ok((done?.heldCents ?? 0) > 0)
  assert.equal(w.posts(), 2)
  assert.equal(w.supplier.filter((r) => r.url.endsWith('/live')).length, 1)
  assert.equal(w.supplier.filter((r) => r.url.endsWith('/id_list')).length, 1)
  assert.equal((await w.discovery.get(owner, a, 1)).measured, 0)
})

for (const takeover of [false, true]) {
  await test(`an unknown AI charge stops only its own order ${takeover ? 'after takeover' : 'immediately'}`, async () => {
    await using t = await setup()
    const { a, owner } = t.fixture
    let order = ''
    await using w = await world(t, {
      ai: async (_, reply) => {
        if (w.ai.length === 2) {
          if (takeover) await w.expire(order)
          throw new Error('dropped response')
        }
        return reply()
      },
    })
    await w.start()
    const { models, quote } = await quoteAllModels(w, t.fixture, ['Welche Maschine?', 'Wie entkalken?'])
    assert.equal(quote.purchased, 4)
    order = (await w.confirm(owner, a, 1, quote)).id
    await w.drain()
    assert.equal(w.ai.length, 2)
    const [result] = (await w.discovery.orders(owner, a, 1)).orders
    assert.equal(result?.state, 'unresolved')
    assert.equal(result?.chargedCents, 2)
    assert.equal(result?.heldCents, models[1]?.maximumCents)
    const charges = await t.admin.query(
      "SELECT cost_cents FROM app.provider_usage WHERE kind='openrouter' ORDER BY cost_cents",
    )
    assert.deepEqual(charges.rows, [{ cost_cents: 2 }, { cost_cents: null }])
    const matrix = await w.discovery.fanout(owner, a, 1)
    assert.ok(matrix.queries.some((row) => row.query === 'kaffeemaschine vergleich 2026'))
    const candidates = await w.discovery.candidates(owner, a, 1, { tab: 'fanout' })
    assert.ok(candidates.rows.some((row) => row.phrase === 'kaffeemaschine vergleich 2026'))
    const next = await w.discovery.quote(owner, a, 1, { ...fanout, prompts: ['Welcher Filter?'] })
    await w.confirm(owner, a, 1, next)
    await w.drain()
    assert.equal(w.ai.length, 3)
    assert.equal((await w.discovery.orders(owner, a, 1)).orders[0]?.state, 'completed')
  })
}

await test('a delivered AI answer without searches does not block the next paid cell', async () => {
  await using t = await setup()
  await using w = await world(t, {
    ai: (_, reply) => {
      if (w.ai.length > 1) return Promise.resolve(reply())
      const empty = {
        id: 'resp_empty',
        model: fanout.models[0]!.model,
        status: 'completed',
        output: [],
        usage: { cost: 0.001, is_byok: false },
      }
      return Promise.resolve(JSON.stringify(empty))
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, {
    ...fanout,
    prompts: ['Welche Maschine?', 'Wie entkalken?'],
  })
  await w.confirm(owner, a, 1, quote)
  await w.drain()
  assert.equal(w.ai.length, 2)
  const [result] = (await w.discovery.orders(owner, a, 1)).orders
  assert.equal(result?.state, 'completed')
  assert.equal(result?.chargedCents, 2)
  assert.equal(result?.heldCents, 0)
  const matrix = await w.discovery.fanout(owner, a, 1)
  assert.deepEqual(matrix.cells.map((c) => c.state).sort(), ['no_search', 'ok'])
})

await test('a late AI bill settles once without replacing a delivered cell after takeover', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  let order = ''
  await using w = await world(t, {
    ai: async (_, reply) => {
      if (w.ai.length === 2) await w.expire(order)
      return reply()
    },
  })
  await w.start()
  const { quote } = await quoteAllModels(w, t.fixture)
  order = (await w.confirm(owner, a, 1, quote)).id
  await w.drain()
  assert.equal(w.ai.length, 2)
  const [result] = (await w.discovery.orders(owner, a, 1)).orders
  assert.equal(result?.state, 'partial')
  assert.equal(result?.heldCents, 0)
  assert.equal(result?.chargedCents, 2)
  const sends = await t.admin.query(
    "SELECT state,receipt->>'usd' AS usd FROM data.discovery_send WHERE task_id=$1 ORDER BY step",
    [order],
  )
  assert.deepEqual(sends.rows, [
    { state: 'answered', usd: '0.0121' },
    { state: 'answered', usd: '0.0003' },
  ])
  const matrix = await w.discovery.fanout(owner, a, 1)
  assert.deepEqual(
    matrix.cells.map((c) => c.state),
    ['ok'],
  )
})

await test('the worker can record only a priced AI cell with no pending dispatch', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, {
    ...fanout,
    prompts: ['Welche Maschine?', 'Wie entkalken?'],
  })
  const { id } = await w.confirm(owner, a, 1, quote)
  const lease = randomUUID()
  assert.equal(await w.worker.process((tx) => store.claim(tx, lease, id)), null)
  const claim = await t.app.entry((tx) => store.claim(tx, lease, id, false, true))
  assert.ok(claim && claim !== 'skipped')
  const price = quote.lines[0]!.unitPrice
  const permit = (step: number, part = 0, maximum = price) =>
    t.app.entry((tx) => store.intent(tx, id, lease, step, part, maximum))
  assert.equal(await permit(0, 0, '0.01'), 'revoked')
  assert.equal(await permit(0, 1), 'revoked')
  assert.equal(await permit(2), 'revoked')
  assert.deepEqual((await Promise.all([permit(0), permit(1)])).sort(), ['ok', 'sent'])
  assert.equal(w.ai.length, 0)
})

await test('a failed settlement rolls back the receipt and only a fresh review can confirm an explicit zero', async () => {
  await using t = await setup()
  await using w = await interrupted(t)
  const { job, item } = w
  const amount = listing({ ...item, cost: 0 }, item.id!)
  const previous = await w.current()
  await t.admin.query(`CREATE FUNCTION app.stop_review() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN RAISE EXCEPTION 'synthetic meter failure'; END $$;
   CREATE TRIGGER stop_review BEFORE UPDATE OF cost_cents ON app.provider_usage
   FOR EACH ROW EXECUTE FUNCTION app.stop_review()`)
  await assert.rejects(w.review(job, undefined, amount))
  await t.admin.query('DROP TRIGGER stop_review ON app.provider_usage')
  assert.deepEqual(await w.current(), previous)
  const pending = await t.admin.query(
    'SELECT state,receipt,cost_eur FROM data.discovery_send WHERE task_id=$1',
    [job.id],
  )
  assert.deepEqual(pending.rows, [{ state: 'sent', receipt: null, cost_eur: null }])
  assert.equal(await w.review(), null)
  await t.admin.query('UPDATE data.discovery_send SET review_at=1 WHERE task_id=$1', [job.id])
  assert.deepEqual(await w.review(job, undefined, amount), confirmedReceipt)
  const closed = await w.current()
  assert.deepEqual([closed?.chargedCents, closed?.heldCents], [0, 0])
  const zero = await t.admin.query(
    `SELECT u.cost_cents,s.receipt->>'usd' AS usd FROM app.provider_usage u JOIN data.discovery_send s ON s.task_id=u.id WHERE u.id=$1`,
    [job.id],
  )
  assert.deepEqual(zero.rows, [{ cost_cents: 0, usd: '0' }])
  assert.equal(w.posts(), 2)
  assert.equal(w.reads.length, 2)
})

await test('deleting the research during a review never authorizes writing into its invoice archive', async () => {
  await using t = await setup()
  await using w = await interrupted(t)
  await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [w.job.id])
  assert.equal((await w.runner.sweep()).released, 1)
  const remove = async () => {
    await w.discovery.remove(t.fixture.owner, t.fixture.a, 1)
    await eraseTrash(t, w.worker)
  }
  assert.deepEqual(await w.review(w.job, remove), openReceipt)
  const archived = await t.admin.query(
    'SELECT receipt,cost_eur FROM billing.discovery_archive_line WHERE task_id=$1',
    [w.job.id],
  )
  assert.deepEqual(archived.rows, [{ receipt: null, cost_eur: null }])
  assert.equal(await w.review(), null)
  assert.equal(w.reads.length, 1)
})
