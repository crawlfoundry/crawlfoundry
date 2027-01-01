// Sales over a lasting link. No network, no purchases.
import assert from 'node:assert/strict'
import { OperatorFigures } from '@crawlfoundry/contracts/operator-board'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  access,
  connectCloud,
  hash,
  key,
  refused,
  role,
  value,
  type Run,
} from './connect-link-fixture.ts'

await test('Sales: purchase limit of the operator, limits and settlement', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { admin, epoch, fixture } = cloud
  const app = await role(stack, cloud.urls.app, epoch)
  const me = await access(admin, fixture.org, fixture.owner.subject)

  const connect = async (name: string) => {
    const id = randomUUID(),
      installation = randomUUID()
    await app(undefined, 'billing.connect_pair_open($1)', [
      {
        id,
        installation,
        epoch: randomUUID(),
        ...key(name),
        challenge: hash('v-' + name),
        origin: `https://${name}.example`,
      },
    ])
    assert.equal(
      await app(fixture.owner, 'billing.connect_pair_decide($1,$2,$3,$4,true,$5,NULL,$6)', [
        ...me,
        id,
        100000,
        name,
      ]),
      'approved',
    )
    const { id: gid } = await app<{ id: string }>(undefined, 'billing.connect_pair_collect($1,$2,$3)', [
      id,
      hash('v-' + name),
      hash(name),
    ])
    return { gid, installation, key: hash(name) }
  }
  type Link = Awaited<ReturnType<typeof connect>>
  const buy = (run: Run, link: Link, price: number, supply: number, op = randomUUID(), body = 'x') =>
    run<{ state: string; saleId: string; reason?: string }>(
      undefined,
      'billing.connect_sale_open($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [
        link.gid,
        link.installation,
        link.key,
        op,
        hash(body),
        'organic',
        'dataforseo',
        hash('account'),
        { externalUsd: '1' },
        price,
        supply,
      ],
    )
  const close = (sale: string, outcome: string, charge: number, cost: number | null) =>
    app(undefined, 'billing.connect_sale_close($1,$2,$3,$4,0,false,$5)', [
      sale,
      outcome,
      charge,
      cost,
      { state: outcome },
    ])
  const limit = (cents: number) =>
    admin.query('SELECT billing.set_connect_supply_limit($1,$2)', [cents, 'test'])
  const used = async () =>
    Number(
      (await admin.query<{ n: string }>('SELECT billing.connect_supply_used(billing.now_ms()) AS n'))
        .rows[0]!.n,
    )
  const wallet = async () =>
    (
      await admin.query<{ balance: number; reserved: number }>(
        'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
        [fixture.org],
      )
    ).rows[0]!
  const count = async () =>
    (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM billing.connect_sale')).rows[0]!.n
  await admin.query(
    `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,50000,billing.now_ms()-1000,59500,9500,0,2,'tax-19','eur-1')`,
    [fixture.org, fixture.owner.subject],
  )
  const start = await wallet()
  const a = await connect('a'),
    b = await connect('b')

  const worker = await role(stack, cloud.urls.worker, epoch)
  const warn = <T = unknown>() =>
    worker<T[]>(
      undefined,
      `(SELECT coalesce(jsonb_agg(to_jsonb(w)-'month'-'operator'),'[]') FROM billing.connect_supply_warnings() w)`,
    )
  const left = async (link: Link) =>
    (
      await app<{ supplyCents: number }>(undefined, 'billing.connect_link_status($1,$2,$3,$4)', [
        link.gid,
        link.installation,
        link.key,
        '[]',
      ])
    ).supplyCents

  await suite.test(
    'the database checks both sides of the Connect text price before reserving',
    async () => {
      const offer = {
        supplier: 'openrouter',
        externalUsd: '1',
        eurPerUsd: '0.9',
        priceVersion: 2,
        maximumCents: 126,
      }
      const order = (price: number, supply: number, maximumCents = price) =>
        app(undefined, 'billing.connect_sale_open($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
          a.gid,
          a.installation,
          a.key,
          randomUUID(),
          hash('text'),
          'text',
          'openrouter',
          hash('account'),
          { ...offer, maximumCents },
          price,
          supply,
        ])
      for (const result of [await order(125, 90), await order(126, 89), await order(126, 90, 125)])
        assert.deepEqual(result, { state: 'refused', reason: 'price' })
      assert.deepEqual(await order(126, 90), { state: 'refused', reason: 'agreement' })
      assert.deepEqual(await wallet(), start)
    },
  )
  await suite.test('nothing is sold without a recorded amount', async () => {
    assert.equal(await left(a), 0)
    assert.deepEqual(await warn(), [{ percent: 0, used_cents: 0, limit_cents: 0 }])
    assert.deepEqual(await warn(), [], 'told once a month')
    assert.deepEqual(await buy(app, a, 14, 10), { state: 'refused', reason: 'supply' })
    // The amount of an earlier installation does not count either.
    await admin.query(
      "INSERT INTO billing.connect_supply_limit VALUES(gen_random_uuid(),100000,1,'earlier')",
    )
    assert.deepEqual(await buy(app, a, 14, 10), { state: 'refused', reason: 'supply' })
    assert.equal(await count(), 0, 'a refusal leaves nothing behind')
    assert.deepEqual(await wallet(), start)
  })
  await suite.test('only the operator sets the amount', async () => {
    await assert.rejects(
      app(fixture.owner, 'billing.set_connect_supply_limit(1000,$1)', ['me']),
      refused,
    )
    await assert.rejects(app(fixture.owner, '(SELECT cents FROM billing.connect_supply_limit)'), refused)
    await assert.rejects(app(fixture.owner, 'billing.operator_totals(0,1,true)'), refused)
    await assert.rejects(
      app(fixture.owner, '(SELECT count(*) FROM billing.operator_proof_gaps)'),
      refused,
    )
    await assert.rejects(
      app(fixture.owner, '(SELECT count(*) FROM jobs.operator_entries(0,true))'),
      refused,
    )
    await assert.rejects(
      admin.query('INSERT INTO billing.connect_supply_limit VALUES(gen_random_uuid(),0,1,$1)', ['zero']),
      { code: '23514' },
    )
  })
  await suite.test('two purchases at once and room for one', async () => {
    await limit(15)
    assert.equal(await left(a), 15)
    const other = await role(stack, cloud.urls.app, epoch)
    const replies = await Promise.all([buy(app, a, 14, 10), buy(other, b, 14, 10)])
    assert.deepEqual(
      replies.filter((r) => r.state !== 'open'),
      [{ state: 'refused', reason: 'supply' }],
    )
    assert.deepEqual([await count(), await left(a)], [1, 5])
    assert.deepEqual(await wallet(), { balance: start.balance, reserved: start.reserved + 14 })
    assert.equal(await close(replies.find((r) => r.state === 'open')!.saleId, 'failed', 0, 0), true)
    assert.deepEqual([await wallet(), await used(), await left(a)], [start, 0, 15])
    await admin.query('DELETE FROM billing.connect_sale')
  })
  await suite.test('concurrent purchases over two links hit the limit exactly', async () => {
    await limit(100)
    const runs = await Promise.all(Array.from({ length: 12 }, () => role(stack, cloud.urls.app, epoch)))
    const replies = await Promise.all(runs.map((run, i) => buy(run, i % 2 ? a : b, 14, 10)))
    assert.equal(replies.filter((r) => r.state === 'open').length, 10)
    assert.deepEqual(
      replies.filter((r) => r.state !== 'open'),
      Array(2).fill({ state: 'refused', reason: 'supply' }),
    )
    assert.equal(await used(), 100)
    assert.equal((await wallet()).reserved, start.reserved + 140)
  })
  await suite.test(
    'paid visibility failures within the ceiling count once per part across links of one payer',
    async () => {
      const now = Date.now()
      const allowed = async () => {
        const result = await admin.query<{ ok: boolean }>(
          "SELECT billing.connect_losses_ok($1,$2,'visibility') AS ok",
          [b.gid, now],
        )
        return result.rows[0]!.ok
      }
      await admin.query('BEGIN')
      try {
        const sale = await admin.query<{ id: string }>(
          `UPDATE billing.connect_sale SET product='visibility'
        WHERE id=(SELECT id FROM billing.connect_sale WHERE grant_id=$1 LIMIT 1) RETURNING id`,
          [a.gid],
        )
        const id = sale.rows[0]!.id
        const deliver = (n: number) =>
          admin.query(
            `INSERT INTO billing.connect_part
        (sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,closed_at,cost_usd)
        SELECT $1,i,repeat('a',64),'ai_optimization/llm_mentions/search_mentions/live','{}',
          0.35,'failed',$2,$2,CASE WHEN i=21 THEN 0 ELSE 0.2 END FROM generate_series(1,$3::int) i
        ON CONFLICT (sale_id,n) DO NOTHING`,
            [id, now, n],
          )
        await deliver(1)
        assert.equal(await allowed(), true)
        await deliver(19)
        await deliver(19)
        assert.equal(await allowed(), true)
        await deliver(21)
        assert.equal(await allowed(), false)
        const changeCost = (cost: number) =>
          admin.query('UPDATE billing.connect_part SET cost_usd=$2 WHERE sale_id=$1 AND n=20', [
            id,
            cost,
          ])
        await changeCost(0.351)
        assert.equal(await allowed(), true)
        await changeCost(0.35)
        assert.equal(await allowed(), false)
        await admin.query("UPDATE billing.connect_sale SET product='visibility_app' WHERE id=$1", [id])
        assert.equal(await allowed(), false, 'paid app failures also count across links')
        await admin.query('UPDATE billing.connect_part SET cost_usd=0.36 WHERE sale_id=$1 AND n=1', [id])
        assert.equal(await allowed(), true, 'an overrun counts only against its own link')
        await admin.query('UPDATE billing.connect_part SET cost_usd=0.2 WHERE sale_id=$1 AND n=1', [id])
        await admin.query("UPDATE billing.connect_sale SET product='visibility' WHERE id=$1", [id])
        await admin.query('UPDATE billing.connect_grant SET organization_id=$2 WHERE id=$1', [
          b.gid,
          fixture.foreignOrg,
        ])
        assert.equal(await allowed(), true)
      } finally {
        await admin.query('ROLLBACK')
      }
    },
  )
  await suite.test('the real cost counts after the receipt and the rest is released', async () => {
    const { rows } = await admin.query<{ id: string }>('SELECT id FROM billing.connect_sale ORDER BY id')
    assert.equal(await close(rows[0]!.id, 'completed', 6, 4), true)
    assert.equal(await close(rows[0]!.id, 'completed', 6, 4), false, 'delivered twice')
    await assert.rejects(close(rows[0]!.id, 'completed', 7, 4), { code: '23505' })
    assert.equal(await used(), 94)
    await admin.query('UPDATE app.installation SET operator_id=$1', [fixture.owner.subject])
    await admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [
      fixture.owner.subject,
    ])
    const figures = OperatorFigures.parse(
      await app(fixture.owner, 'billing.operator_month($1,$2)', [
        Date.now() - 86400000,
        Date.now() + 86400000,
      ]),
    )
    assert.partialDeepStrictEqual(
      figures.products.find((row) => row.channel === 'connect'),
      {
        product: 'organic',
        supplierCents: 4,
        openMaximumCents: 90,
        revenueCents: 6,
        marginCents: 2,
      },
    )
    assert.equal(await value(admin, "app.provider_spent('dataforseo',0)"), '0')
    assert.equal((await wallet()).balance, start.balance - 6)
    assert.deepEqual(
      await buy(app, a, 14, 7),
      { state: 'refused', reason: 'supply' },
      'one cent too much',
    )
    assert.equal((await buy(app, a, 14, 6)).state, 'open', 'exactly the limit')
    assert.equal(await close(rows[1]!.id, 'failed', 0, 0), true)
    assert.equal(await used(), 90)
  })
  await suite.test('an unresolved purchase counts in full until the late receipt', async () => {
    const { rows } = await admin.query<{ id: string }>(
      "SELECT id FROM billing.connect_sale WHERE state='sent' ORDER BY id LIMIT 1",
    )
    const before = await wallet(),
      spent = await used()
    const { exposure, maximum } = (
      await admin.query<{ exposure: number; maximum: number }>(
        'SELECT exposure,maximum FROM billing.connect_sale WHERE id=$1',
        [rows[0]!.id],
      )
    ).rows[0]!
    assert.equal(await close(rows[0]!.id, 'unresolved', 0, null), true)
    assert.equal(await used(), spent)
    assert.deepEqual(
      await wallet(),
      { balance: before.balance, reserved: before.reserved - maximum },
      'the customer gets the money back',
    )
    assert.equal(await close(rows[0]!.id, 'completed', maximum, 3), false)
    assert.equal(await used(), spent - exposure + 3)
    const late = OperatorFigures.parse(
      await app(fixture.owner, 'billing.operator_month($1,$2)', [
        Date.now() - 86400000,
        Date.now() + 86400000,
      ]),
    )
    assert.partialDeepStrictEqual(late.total, {
      revenueCents: 6,
      supplierCents: 7,
      lostCents: 3,
      marginCents: -1,
      openMaximumCents: spent - exposure - 4,
    })
    assert.equal((await wallet()).balance, before.balance, 'no later charge')
  })
  await suite.test('a lower limit stops new purchases and settles running ones', async () => {
    await limit(20)
    assert.deepEqual(await buy(app, a, 2, 1), { state: 'refused', reason: 'supply' })
    const { rows } = await admin.query<{ id: string }>(
      "SELECT id FROM billing.connect_sale WHERE state='sent' ORDER BY id LIMIT 1",
    )
    assert.equal(await app(undefined, 'billing.connect_sale_ready($1)', [rows[0]!.id]), true)
    assert.equal(await close(rows[0]!.id, 'completed', 2, 1), true)
  })
  await suite.test('the limit is free again in a new month', async () => {
    const late = await admin.query(
      "UPDATE billing.connect_sale SET sent_at=billing.month_start(billing.now_ms())-1 WHERE state<>'sent' RETURNING id",
    )
    assert.ok((late.rowCount ?? 0) > 0)
    const { rows } = await admin.query<{ n: number }>(
      "SELECT coalesce(sum(exposure),0)::int AS n FROM billing.connect_sale WHERE state='sent'",
    )
    assert.equal(await used(), rows[0]?.n)
  })
  await suite.test('the same request buys once and other refusals name their reason', async () => {
    await limit(1000000)
    const op = randomUUID(),
      first = await buy(app, a, 14, 10, op)
    assert.deepEqual(await buy(app, a, 14, 10, op), {
      state: 'repeat',
      saleId: first.saleId,
      sale: 'sent',
    })
    await assert.rejects(buy(app, a, 14, 10, op, 'other'), { code: '23505' })
    await assert.rejects(buy(app, { ...a, key: b.key }, 14, 10), refused)
    assert.deepEqual(await buy(app, a, 100000, 10), { state: 'refused', reason: 'limit' })
    const n = await count(),
      before = await wallet()
    assert.deepEqual(await buy(app, b, 60000, 10), { state: 'refused', reason: 'balance' })
    const month = (maximum: number) =>
      admin.query<{ prior: number }>(
        `UPDATE billing.budget b SET maximum=$2 FROM billing.budget p
         WHERE p.id=b.id AND b.kind='organization' AND b.subject=$1::text AND b.unit='cents' AND b.period='monthly'
         RETURNING p.maximum AS prior`,
        [fixture.org, maximum],
      )
    const { rows } = await month(1)
    assert.equal(rows.length, 1)
    assert.deepEqual(
      await buy(app, a, 14, 10),
      { state: 'refused', reason: 'limit' },
      'nobody is asked to add funds when the month is used up',
    )
    await month(rows[0]!.prior)
    assert.deepEqual([await count(), await wallet()], [n, before], 'a refusal leaves nothing behind')
    await admin.query(
      "INSERT INTO billing.purchase_channel VALUES('connect','dataforseo',$1,false,1,'test')",
      [epoch],
    )
    assert.deepEqual(await buy(app, a, 14, 10), { state: 'refused', reason: 'closed' })
    assert.equal(
      await app(undefined, 'billing.connect_sale_ready($1)', [first.saleId]),
      false,
      'also right before sending',
    )
    assert.equal(await close(first.saleId, 'failed', 0, 0), true, 'settled anyway')
  })
  await suite.test('stop all serializes with admission and leaves settlement available', async () => {
    const operator = await role(stack, cloud.urls.app, epoch)
    const stop = () => operator(fixture.owner, 'billing.operator_stop_all()')
    await admin.query(
      `SELECT billing.set_purchase_channel(c,s,s<>'seranking','test')
       FROM unnest(ARRAY['cloud','connect']) c CROSS JOIN unnest(ARRAY['dataforseo','seranking','openrouter']) s`,
    )
    const before = await wallet()
    const [sale, result] = await Promise.all([buy(app, a, 14, 10), stop()])
    assert.deepEqual(result, { closed: 4 })
    assert.deepEqual(await stop(), { closed: 0 })
    assert.deepEqual(await buy(app, a, 14, 10), { state: 'refused', reason: 'closed' })
    if (sale.state === 'open') {
      assert.equal(await app(undefined, 'billing.connect_sale_ready($1)', [sale.saleId]), false)
      assert.equal(await close(sale.saleId, 'failed', 0, 0), true)
    } else {
      assert.deepEqual(sale, { state: 'refused', reason: 'closed' })
    }
    assert.deepEqual(await wallet(), before)
    const events = await admin.query<{ event: string }>(
      "SELECT event FROM app.system_event WHERE actor=$1 AND event LIKE 'sales_stopped:%' ORDER BY event",
      [fixture.owner.subject],
    )
    assert.deepEqual(
      events.rows.map((r) => r.event),
      [
        'sales_stopped:cloud:dataforseo',
        'sales_stopped:cloud:openrouter',
        'sales_stopped:connect:dataforseo',
        'sales_stopped:connect:openrouter',
      ],
    )
    await admin.query(
      "DELETE FROM billing.purchase_channel WHERE channel='cloud' AND supplier='openrouter'",
    )
    assert.deepEqual(await stop(), { closed: 1 })
    assert.deepEqual(await stop(), { closed: 0 })
    const resultAfterStop = await admin.query<{ closed: boolean }>(
      "SELECT billing.channel_closed('cloud','openrouter') AS closed",
    )
    assert.equal(resultAfterStop.rows[0]?.closed, true)
  })
  await suite.test('one warning at 80 percent and one at the first refusal', async () => {
    await admin.query('DELETE FROM billing.purchase_channel')
    await assert.rejects(
      app(undefined, '(SELECT count(*) FROM billing.connect_supply_warnings())'),
      refused,
    )
    const spent = await used()
    await limit(Math.floor((spent + 10) * 1.25) + 1)
    assert.deepEqual(await warn(), [], 'just below')
    const top = Number(
      (
        await admin.query<{ cents: string }>(
          'SELECT cents FROM billing.connect_supply_limit WHERE epoch=$1',
          [epoch],
        )
      ).rows[0]!.cents,
    )
    assert.equal((await buy(app, a, 20, 11)).state, 'open')
    assert.deepEqual(await warn(), [{ percent: 80, used_cents: spent + 11, limit_cents: top }])
    assert.deepEqual(await warn(), [], 'not again')
    assert.deepEqual(await buy(app, a, top, top), { state: 'refused', reason: 'supply' })
    assert.deepEqual(await warn(), [{ percent: 100, used_cents: spent + 11, limit_cents: top }])
    assert.deepEqual(await warn(), [])
    await limit(top * 10)
    assert.deepEqual(await warn(), [], 'a higher limit makes room')
    await limit(top - 1)
    assert.equal((await warn<{ percent: number }>())[0]?.percent, 80, 'a new amount warns again')
  })
  await suite.test('nobody avoids the limit through the ledger', async () => {
    await admin.query('DELETE FROM billing.purchase_channel')
    await limit(1)
    const sale = randomUUID()
    await admin.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,touched_at,state,product,supplier,account_hash,offer)
      VALUES($1,$2,gen_random_uuid(),$3,14,10,billing.now_ms(),billing.now_ms(),'sent','organic','dataforseo',$3,'{}')`,
      [sale, a.gid, hash('account')],
    )
    const at = (
      await admin.query<{ at: string }>(
        'SELECT sent_at::text AS at FROM billing.connect_sale WHERE id=$1',
        [sale],
      )
    ).rows[0]?.at
    await admin.query('BEGIN')
    await admin.query(`SELECT set_config('cf.epoch',$1,true)`, [epoch])
    await assert.rejects(
      admin.query("SELECT billing.purchase_reserve($1,'connect',$2,$3,14,2,$4)", [
        fixture.org,
        sale,
        fixture.owner.subject,
        at,
      ]),
      refused,
    )
    await admin.query('ROLLBACK')
  })
  await suite.test(
    'closing a sale ignores damaged answers and keeps the original counters',
    async () => {
      await limit(1000000)
      await admin.query(
        `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
      VALUES($1,'connect','openrouter',$2,ARRAY['agent'],ARRAY['wallet','connect','app','export'],'agent-test',$3,1,billing.now_ms())`,
        [epoch, hash('account'), hash('proof')],
      )
      const op = randomUUID()
      const caller = [a.gid, a.installation, a.key, op]
      const offer = {
        supplier: 'openrouter',
        externalUsd: '0.1',
        eurPerUsd: '1',
        priceVersion: 2,
        maximumCents: 14,
        agentHash: hash('agent'),
      }
      await admin.query(
        `INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
         VALUES('openrouter','{"monthlyLimitCents":12}','simulated',1,1)`,
      )
      const spent = async () => Number(await value(admin, "app.provider_spent('openrouter',0)"))
      await admin.query(
        `INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
         VALUES(gen_random_uuid(),'openrouter',2,1)`,
      )
      const sale = await app<{ saleId: string }>(
        undefined,
        'billing.connect_sale_open($1,$2,$3,$4,$5,$6,$7,$8,$9,14,10)',
        [...caller, hash('order'), 'agent', 'openrouter', hash('account'), offer],
      )
      assert.ok(sale.saleId)
      assert.equal(await spent(), 12)
      assert.equal(await value(admin, 'billing.trial_ai_spent(billing.now_ms())'), '0')
      await assert.rejects(
        app(undefined, 'billing.reserve_trial_ai($1,$2,1,1)', [fixture.org, randomUUID()]),
        refused,
      )
      const held = await wallet()
      assert.deepEqual(
        await app(undefined, 'billing.connect_sale_open($1,$2,$3,$4,$5,$6,$7,$8,$9,14,10)', [
          a.gid,
          a.installation,
          a.key,
          randomUUID(),
          hash('other-agent'),
          'agent',
          'openrouter',
          hash('account'),
          offer,
        ]),
        { state: 'refused', reason: 'supply' },
      )
      assert.deepEqual(await wallet(), held)
      const alert = await app<{ openRouterRefused: boolean }>(
        fixture.owner,
        'app.operator_attention()',
        [],
      )
      assert.equal(alert.openRouterRefused, true)
      assert.equal(await spent(), 12)
      await app(undefined, "billing.connect_part_open($1,$2,$3,$4,1,$5,'agent/turn','{}',0.1)", [
        ...caller,
        hash('turn'),
      ])
      const keep = (n: number) =>
        app(undefined, "billing.connect_agent_part_close($1,1,0.01,'[]',$2,$3,5)", [
          sale.saleId,
          JSON.stringify({ text: 'Done' }),
          n,
        ])
      assert.equal(await keep(30), true)
      assert.equal(await keep(90), false)
      await app(undefined, 'billing.connect_part_read($1,$2,$3,$4,1)', caller)
      await admin.query('UPDATE billing.connect_part SET answer=$2 WHERE sale_id=$1 AND n=1', [
        sale.saleId,
        JSON.stringify({ text: 'bad\0' }),
      ])
      assert.equal(
        await app(undefined, "billing.connect_sale_close($1,'completed',2,1,0.01,false,'{}')", [
          sale.saleId,
        ]),
        true,
      )
      const result = await app<{ agent: object }>(
        undefined,
        'billing.connect_sale_state($1,$2,$3,$4)',
        caller,
      )
      assert.equal(await spent(), 3)
      assert.equal((await wallet()).balance, held.balance - 2)
      assert.partialDeepStrictEqual(result.agent, { inputTokens: 30, outputTokens: 5, chargedCents: 2 })
    },
  )
  await suite.test('unsettled sales rotate past a full batch of failures', async () => {
    await admin.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,touched_at,state,product,supplier,account_hash,offer)
      SELECT gen_random_uuid(),$1,gen_random_uuid(),$2,14,10,n,n,'sent','organic','dataforseo',$2,'{}'
      FROM generate_series(1,51) n`,
      [a.gid, hash('expired')],
    )
    const due = async () =>
      (await app<{ saleId: string }[]>(undefined, 'billing.connect_sales_due()')).map((s) => s.saleId)
    const first = await due()
    assert.equal(first.length, 50)
    assert.equal(new Set([...first, ...(await due())]).size, 51)
  })
})
