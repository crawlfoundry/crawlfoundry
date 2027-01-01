import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { cancelOrder } from '@crawlfoundry/core'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { setup, type TestSystem } from '../setup.ts'
import {
  daily,
  eraseTrash,
  organizationLimit,
  quoteAllModels,
  world,
} from './keyword-discovery-fixture.ts'

function statement(t: TestSystem) {
  const { org, a } = t.fixture
  const scope = {
    organization: org,
    workspace: a,
    fromMs: Date.now() - 60000,
    untilMs: Date.now() + 3600000,
  }
  const cmd = { action: 'check-invoice', email: 'owner@demo.example', ...scope } as const
  const read = (override: Partial<typeof cmd> = {}) =>
    maintain(t.urls.migrate, t.epoch, { ...cmd, ...override })
  async function check(
    items: { provider: 'dataforseo' | 'openrouter'; externalId: string; amountUsd: string }[],
    totalUsd: string,
  ) {
    return compareInvoice(Invoice.parse({ ...scope, currency: 'USD', totalUsd, items }), await read())
  }
  function metrics(raw: string, amountUsd = '0.0125') {
    const {
      tasks: [item],
    } = JSON.parse(raw) as { tasks: [{ id: string; cost: number }] }
    assert.equal(String(item.cost), amountUsd)
    return check([{ provider: 'dataforseo', externalId: item.id, amountUsd }], amountUsd)
  }
  return { read, check, metrics }
}

for (const trim of [false, true]) {
  await test(`Discovery invoice outlives ${trim ? 'the 101st run' : 'manual removal'} without retaining research`, async () => {
    await using t = await setup()
    const { owner, a, b, foreignOrg } = t.fixture
    const bill = statement(t)
    let raw = ''
    await using w = await world(t, {
      dataforseo: (_, reply) => {
        raw = reply()
        return Promise.resolve(raw)
      },
    })
    await w.start()
    await organizationLimit(t, 100000)
    const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' }))
    await w.drain()
    const before = await bill.metrics(raw)
    assert.equal(before.matched, true)
    assert.equal(before.orders.length, 1)
    if (trim) {
      // 99 more runs without orders, then the one that replaces the first.
      await t.admin.query(
        `INSERT INTO data.discovery_run SELECT (jsonb_populate_record(r,
           jsonb_build_object('id',gen_random_uuid(),'number',n,'created_at',r.created_at+n,
           'updated_at',r.updated_at+n))).*
         FROM data.discovery_run r CROSS JOIN generate_series(2,100) n WHERE r.workspace_id=$1`,
        [a],
      )
      await w.discovery.create(owner, a, {
        seeds: ['tee'],
        market: 'DE',
        language: 'de',
        groups: ['base'],
      })
      assert.equal((await w.discovery.list(owner, a)).total, 100)
    } else {
      await w.discovery.remove(owner, a, 1)
      assert.deepEqual(await bill.metrics(raw), before)
      await eraseTrash(t, w.worker)
    }
    assert.equal(
      (await t.admin.query('SELECT FROM data.discovery_task WHERE id=$1', [order.id])).rowCount,
      0,
    )
    assert.deepEqual(await bill.metrics(raw), before)
    assert.equal(daily(await w.discovery.budget(owner, a))?.usedCents, 2)
    const archived = await t.admin.query<{ sender_hash: Buffer | null }>(
      `SELECT h.*,l.* FROM billing.discovery_archive h
       JOIN billing.discovery_archive_line l ON l.task_id=h.id WHERE h.id=$1`,
      [order.id],
    )
    assert.equal(archived.rowCount, 1)
    assert.equal(archived.rows[0]?.sender_hash, null)
    assert.doesNotMatch(
      JSON.stringify(archived.rows),
      /kaffeemaschine|prompt|"sender"|actor|plan|keywords/i,
    )
    assert.ok(!JSON.stringify(archived.rows).includes(owner.subject))
    const foreign = await bill.read({ workspace: b })
    assert.ok(!JSON.stringify(foreign).includes(before.orders[0]!.ref))
    await assert.rejects(bill.read({ organization: foreignOrg }))
    const access = await t.admin
      .query(`SELECT FROM pg_roles r CROSS JOIN unnest(ARRAY['billing.discovery_archive',
      'billing.discovery_archive_line','billing.discovery_proofs','billing.discovery_lines','billing.discovery_invoices','billing.discovery_live']) obj
      WHERE r.rolname IN ('cf_app','cf_worker','cf_agent') AND has_table_privilege(r.oid,obj,'SELECT,INSERT,UPDATE,DELETE')`)
    assert.equal(access.rowCount, 0)
    assert.equal(w.posts(), 1)
  })
}

for (const end of ['takeover', 'cancelled', 'expired', 'released'] as const) {
  await test(`a late Discovery bill settles once after ${end}, without delivering rows or reopening a released budget`, async () => {
    await using t = await setup()
    const { owner, a } = t.fixture
    const bill = statement(t)
    const delayed = Promise.withResolvers<string>()
    const started = Promise.withResolvers<string>()
    await using w = await world(t, {
      dataforseo: (_, reply) => {
        started.resolve(reply())
        return delayed.promise
      },
    })
    await w.start()
    await organizationLimit(t, 100000)
    const { id } = await w.confirm(
      owner,
      a,
      1,
      await w.discovery.quote(owner, a, 1, { kind: 'metrics' }),
    )
    const first = w.runner.step(id)
    const raw = await Promise.race([started.promise, first.then(() => assert.fail('never dispatched'))])
    const send = async () =>
      (
        await t.admin.query<{
          sender: string
          state: string
          receipt: { provider: 'dataforseo'; hash: string; usd: string }
        }>('SELECT sender,state,receipt FROM data.discovery_send WHERE task_id=$1', [id])
      ).rows[0]!
    try {
      if (end === 'cancelled') await cancelOrder(t.app, owner, a, 'discovery', id)
      else {
        await w.expire(id)
        assert.equal(await w.runner.step(id), true)
        const [open] = (await w.discovery.orders(owner, a, 1)).orders
        assert.equal(open?.state, 'unresolved')
        if (end === 'expired' || end === 'released')
          await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [id])
        if (end === 'released') assert.equal((await w.runner.sweep()).released, 1)
      }
      const { sender } = await send()
      const wrong = { provider: 'dataforseo' as const, hash: 'a'.repeat(64), usd: '0.0125' }
      assert.equal(
        await w.worker.process((tx) => store.answer(tx, id, randomUUID(), 0, 0, '0.01125', wrong)),
        false,
      )
      assert.equal(await w.worker.process((tx) => store.answer(tx, id, sender, 0, 0, '0.01125')), false)
      assert.equal(
        await w.worker.process((tx) => store.answer(tx, id, sender, 0, 0, '0.01124', wrong)),
        false,
      )
      assert.equal(
        await w.worker.process((tx) =>
          store.answer(tx, id, sender, 0, 0, '0.01125', { ...wrong, usd: null }),
        ),
        false,
      )
      assert.equal(
        await w.worker.process((tx) =>
          store.answer(tx, id, sender, 0, 0, '0.9', { ...wrong, usd: '1' }),
        ),
        false,
      )
      assert.equal(
        await w.worker.process((tx) =>
          store.answer(tx, id, sender, 0, 0, '0.01125', { ...wrong, provider: 'openai' }),
        ),
        false,
      )
      assert.equal((await send()).state, 'sent')
    } finally {
      delayed.resolve(raw)
      await first
    }
    const { sender, state, receipt } = await send()
    assert.equal(state, 'answered')
    assert.equal(
      await w.worker.process((tx) => store.answer(tx, id, sender, 0, 0, '0.01125', receipt)),
      false,
    )
    await w.drain()
    const [closed] = (await w.discovery.orders(owner, a, 1)).orders
    const expected = end === 'takeover' ? 2 : 0
    assert.deepEqual(
      [closed?.state, closed?.chargedCents, closed?.heldCents],
      [end === 'cancelled' ? 'cancelled' : 'failed', expected, 0],
    )
    assert.equal(daily(await w.discovery.budget(owner, a))?.usedCents, expected)
    assert.equal((await w.discovery.get(owner, a, 1)).measured, 0)
    const result = await bill.metrics(raw)
    assert.deepEqual(result.findings, [])
    assert.equal(result.orders[0]?.operatorCents, 2)
    assert.equal(result.orders[0]?.walletCapturedCents, 0)
    await w.discovery.remove(owner, a, 1)
    assert.deepEqual(await bill.metrics(raw), result)
    await eraseTrash(t, w.worker)
    assert.deepEqual(await bill.metrics(raw), result)
    assert.equal(w.posts(), 1)
  })
}

await test('an AI invoice after takeover keeps only the delivered cell and the two independent receipts', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const bill = statement(t)
  let order = ''
  let taken = false
  await using w = await world(t, {
    ai: async (_, reply) => {
      if (w.ai.length === 2) {
        await w.expire(order)
        taken = await w.runner.step(order)
        await t.admin.query(
          `UPDATE app.provider_setting SET settings=jsonb_set(settings,'{eurPerUsd}','"0.95"'),version=version+1 WHERE kind='openrouter'`,
        )
      }
      return reply()
    },
  })
  await w.start()
  const { quote } = await quoteAllModels(w, t.fixture)
  order = (await w.confirm(owner, a, 1, quote)).id
  await w.drain()
  assert.equal(taken, true)
  const rates = await t.admin.query<{ eur_per_usd: string }>(
    'SELECT eur_per_usd FROM data.discovery_send WHERE task_id=$1',
    [order],
  )
  assert.deepEqual(
    rates.rows.map((x) => x.eur_per_usd),
    ['0.92', '0.92'],
  )
  const [closed] = (await w.discovery.orders(owner, a, 1)).orders
  assert.deepEqual([closed?.state, closed?.chargedCents, closed?.heldCents], ['partial', 2, 0])
  assert.deepEqual(
    (await w.discovery.fanout(owner, a, 1)).cells.map((c) => c.state),
    ['ok'],
  )
  const check = () =>
    bill.check(
      [
        { provider: 'openrouter', externalId: 'resp_2', amountUsd: '0.0121' },
        { provider: 'openrouter', externalId: 'gen-1', amountUsd: '0.0003' },
      ],
      '0.0124',
    )
  const result = await check()
  assert.deepEqual(result.findings, [])
  await w.discovery.remove(owner, a, 1)
  assert.deepEqual(await check(), result)
  await eraseTrash(t, w.worker)
  assert.deepEqual(await check(), result)
  assert.equal(w.ai.length, 2)
})

for (const legacy of [false, true])
  await test(`a missing ${legacy ? 'paid legacy' : 'interrupted'} Discovery receipt remains visible after deletion`, async () => {
    await using t = await setup()
    const { owner, a, b, foreignOrg } = t.fixture
    const bill = statement(t)
    await using w = await world(
      t,
      legacy ? {} : { dataforseo: () => Promise.reject(new Error('dropped')) },
    )
    await w.start()
    const { id } = await w.confirm(
      owner,
      a,
      1,
      await w.discovery.quote(owner, a, 1, { kind: 'metrics' }),
    )
    await w.drain()
    if (legacy) {
      // Older accepted rows may have a local EUR cost but no original supplier ID.
      await t.admin.query('UPDATE data.discovery_send SET receipt=NULL WHERE task_id=$1', [id])
    } else {
      await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [id])
      assert.equal((await w.runner.sweep()).released, 1)
    }
    await t.admin.query('UPDATE data.discovery_task SET finished_at=finished_at-7200000 WHERE id=$1', [
      id,
    ])
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const board = operatorBoardService(t.app)
    const pending = async () => {
      const team = await board.organization(owner, t.fixture.org)
      const figures = await board.figures(owner, { from: 0, until: 1 })
      assert.deepEqual(
        team.runs.filter((r) => r.id === id).map((r) => r.state),
        ['unresolved'],
      )
      assert.equal(figures.products.find((p) => p.product === 'discovery')?.openCount, 1)
    }
    await pending()
    const before = await bill.check([], '0')
    assert.deepEqual(
      before.findings.map((f) => f.issue),
      ['pending', 'unknown'],
    )
    assert.equal(before.orders[0]?.internalUsd, null)
    assert.equal(before.orders[0]?.operatorCents, null)
    assert.deepEqual(before.orders[0]?.discoveryUnverified, {
      withCost: legacy ? 1 : 0,
      zeroCost: 0,
      unknownCost: legacy ? 0 : 1,
      knownEur: legacy ? '0.01125' : null,
    })
    await assert.rejects(bill.read({ organization: foreignOrg }))
    assert.ok(!JSON.stringify(await bill.read({ workspace: b })).includes(before.orders[0].ref))
    await w.discovery.remove(owner, a, 1)
    assert.deepEqual(await bill.check([], '0'), before)
    await eraseTrash(t, w.worker)
    assert.deepEqual(await bill.check([], '0'), before)
    await pending()
    const status = await maintain(t.urls.migrate, t.epoch, { action: 'status' })
    assert.ok('discoveryAlerts' in status)
    assert.deepEqual(
      status.discoveryAlerts?.map((row) => [row.reference, row.chargedCents, row.open]),
      [[id, legacy ? 2 : 0, 1]],
    )
    assert.equal(w.supplier.filter((req) => req.url.endsWith('/live')).length, 1)
  })

await test('deleting a cancelled run before its response keeps only proof of the original expense', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const bill = statement(t)
  let id = '',
    raw = '',
    sender = ''
  await using w = await world(t, {
    dataforseo: async (_, reply) => {
      raw = reply().replaceAll('"cost":0.0125', '"cost":0.01')
      sender = (
        await t.admin.query<{ sender: string }>(
          'SELECT sender FROM data.discovery_send WHERE task_id=$1',
          [id],
        )
      ).rows[0]!.sender
      await cancelOrder(t.app, owner, a, 'discovery', id)
      await w.discovery.remove(owner, a, 1)
      await eraseTrash(t, w.worker)
      return raw
    },
  })
  await w.start()
  await organizationLimit(t, 100000)
  id = (await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' }))).id
  await w.drain()
  assert.equal((await w.discovery.list(owner, a)).runs.length, 0)
  assert.equal(w.posts(), 1)
  assert.equal(daily(await w.discovery.budget(owner, a))?.usedCents, 0)
  const result = await bill.metrics(raw, '0.01')
  assert.deepEqual(result.findings, [])
  assert.equal(result.orders[0]?.operatorCents, 1)
  const meter = await t.admin.query('SELECT cost_cents FROM app.provider_usage WHERE id=$1', [id])
  assert.deepEqual(meter.rows, [{ cost_cents: 1 }])
  const final = (
    await t.admin.query<{
      sender_hash: Buffer | null
      receipt: ProviderReceipt
      operator_only: boolean
      maximum_eur: string | null
    }>(
      `SELECT sender_hash,receipt,operator_only,maximum_eur
      FROM billing.discovery_archive_line WHERE task_id=$1`,
      [id],
    )
  ).rows[0]!
  assert.deepEqual([final.sender_hash, final.maximum_eur, final.operator_only], [null, null, true])
  assert.equal(
    await w.worker.process((tx) => store.answer(tx, id, sender, 0, 0, '0.009', final.receipt)),
    false,
  )
  assert.deepEqual(await bill.metrics(raw, '0.01'), result)
})
