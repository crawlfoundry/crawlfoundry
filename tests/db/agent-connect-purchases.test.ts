import { answerLab } from '@crawlfoundry/core/answer-lab'
// Programs on an installation that buys through Connect: price, purchase, reading and files.
// What they may do follows the statement of Crawl Foundry about its agreement.
// Two real databases, one relay on loopback, a simulated supplier.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { agentContext, policy } from '@crawlfoundry/core'
import type { Channel, Program, Reply } from '../agent.ts'
import { hiddenAmounts, supplierAmounts, samePendingOrder } from '../purchases.ts'
import { labId, labRows } from '../capabilities/ai-visibility.ts'
import { base, closed, connectShop, refused } from '../connect-shop.ts'
import { value } from './connect-link-fixture.ts'
import { garbled, straight } from './connect-linked-fixture.ts'

type Line = { item: string; unitPrice: string; fee: string | null }
const priced = ({ items }: { items: Line[] }) =>
  items.map(({ item, unitPrice, fee }) => [item, unitPrice, fee])

for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`a program buys through Connect as ${channel} and reads what it bought`, async (suite) => {
    await using stack = new AsyncDisposableStack()
    const t = await connectShop(stack, ['api', 'mcp', 'report', 'reuse'])
    const { linked } = t
    const program = await t.program(channel)
    const ids = await t.add(['blumen', 'rosen'])
    const before = await linked.wallet()
    // The request and the relay use different pools. Keep the failed response and never resend it.
    async function inspectFailure(step: string, reply: Reply) {
      if (reply.status !== 500) return
      const pools = { installation: linked.own.admin, relay: linked.cloud.admin }
      for (const [side, db] of Object.entries(pools)) {
        const { rows } = await db.query(`
          SELECT state,wait_event_type,count(*)::int AS connections
          FROM pg_stat_activity WHERE datname=current_database() AND application_name='cf-app'
          GROUP BY state,wait_event_type`)
        suite.diagnostic(`${channel} ${step} ${side} ${JSON.stringify(rows)}`)
      }
    }

    await suite.test('keyword figures, in euros and once', async () => {
      const offer = t.data(PurchasePreview, await t.figures(program, ids))
      assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'connect', supplierUsd: null })
      assert.deepEqual(priced(offer), [['keyword_metrics', '0.000152', '0.01512']])
      const bought = await t.confirm(program, offer.previewId)
      assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
      samePendingOrder(bought, await t.confirm(program, offer.previewId))
      const [order] = bought.runs
      assert.ok(order)
      assert.equal(await t.deliver(order), 'completed')
      assert.deepEqual(t.asked, ['metrics'])
      await linked.upkeep()
      const { charged, state } = await linked.sale(order)
      assert.equal(state, 'completed')
      assert.ok(charged && charged <= offer.maximumCents)
      assert.deepEqual(await linked.wallet(), { balance: before.balance - charged, reserved: 0 })
      const done = await t.confirm(program, offer.previewId)
      assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
      assert.deepEqual(await t.volumes(program), [40, 41])
      if (channel === 'mcp')
        assert.deepEqual(
          await supplierAmounts(t.server, linked.own.fixture.org, program, order),
          hiddenAmounts,
        )
      const again = t.data(PurchasePreview, await t.figures(program, ids))
      assert.deepEqual([again.state, again.reused.count], ['nothing_to_buy', 2])
    })
    await suite.test('Connect excludes only unsupported losses from a mixed preview', async () => {
      const losses = await t.area(program, 'domains', { parts: ['lost_keywords'] })
      assert.deepEqual(refused(losses), [409, 'not_configured'])
      const mixed = t.data(
        PurchasePreview,
        await t.area(program, 'domains', {
          parts: ['keywords', 'lost_keywords'],
          rows: 100,
        }),
      )
      assert.deepEqual(mixed.unsuited, { count: 1, reason: 'not_configured', part: 'lost_keywords' })
      assert.equal(mixed.state, 'ready')
      assert.equal(mixed.payer, 'connect')
      assert.equal(mixed.supplierUsd, null)
      assert.deepEqual(
        mixed.items.map(({ item }) => item),
        ['keywords'],
      )
      assert.equal(mixed.maximumCents, mixed.items[0]?.cents)
      assert.ok(mixed.previewId)
    })

    await suite.test('positions, domains and links', async () => {
      const positions = t.data(PurchasePreview, await t.figures(program, ids, { data: 'positions' }))
      assert.deepEqual([positions.state, positions.payer], ['ready', 'connect'])
      for (const area of ['domains', 'backlinks'] as const) {
        const offer = t.data(PurchasePreview, await t.area(program, area))
        assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'connect', supplierUsd: null })
        // What stands in the lines is what is paid, in the same currency.
        const total = offer.items.reduce(
          (sum, { quantity, unitPrice, fee }) => sum + quantity * Number(unitPrice) + Number(fee ?? 0),
          0,
        )
        assert.ok(Math.abs(total * 100 - offer.maximumCents) <= offer.items.length + 1, area)
      }
      const wish = { parts: ['keywords'], rows: 100 }
      const offer = t.data(PurchasePreview, await t.area(program, 'domains', wish))
      const { runs } = await t.confirm(program, offer.previewId)
      await t.deliverList(runs[0] ?? assert.fail())
      assert.deepEqual(t.bought, ['blumen.example'])
      const reuse = await t.area(program, 'domains', wish)
      await inspectFailure('domain reuse', reuse)
      const known = t.data(PurchasePreview, reuse)
      assert.deepEqual([known.state, known.reused.count], ['nothing_to_buy', 1])
    })
    await suite.test('and hands it on as a file', async () => {
      const input = { kind: 'keywords.list' }
      const reply =
        channel === 'mcp'
          ? await t.server.call(program, 'exports_create', { view: 'file', ...input })
          : await t.send(program, '/exports', input)
      await inspectFailure('file export', reply)
      assert.equal(reply.status, 200, reply.text)
      const { url } = reply.body.data as { url: string }
      const file = await t.server.request(new URL(url).pathname, { headers: { cookie: 'owner' } })
      const text = await file.text()
      assert.match(text, /blumen/)
      assert.match(text, /\b40\b/)
    })
    await suite.test('reports for a client follow their own permission', async () => {
      const { admin, epoch, fixture } = linked.own
      await admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
        epoch,
        policy,
      ])
      const day = new Date().toISOString().slice(0, 10)
      const body = { period: { from: day, to: day }, sections: [{ chapter: 'rivals' }] }
      const allowed = (way: string) =>
        value<boolean>(admin, 'app.report_channel($1,$2,$3,$4)', [
          ...[fixture.a, JSON.stringify(body), way, fixture.customerA],
        ])
      assert.deepEqual([await allowed('report'), await allowed('export')], [true, true])
      await linked.agree([...base, channel])
      await linked.refresh()
      assert.deepEqual([await allowed('report'), await allowed('export')], [false, true])
    })
  })

for (const [open, shut] of [
  ['api', 'mcp'],
  ['mcp', 'api'],
] satisfies [Channel, Channel][])
  await test(`an agreement without ${shut} keeps the data from it`, async () => {
    await using stack = new AsyncDisposableStack()
    const t = await connectShop(stack, [open])
    const [having, without] = [await t.program(open), await t.program(shut)]
    const ids = await t.add(['blumen', 'rosen'])
    await t.personal(ids)
    const more = await t.add(['tulpen'])
    assert.deepEqual(await t.volumes(having), [40, 41, null])
    assert.deepEqual(await t.volumes(without), [null, null, null])
    assert.equal(t.data(PurchasePreview, await t.figures(having, more)).state, 'ready')
    assert.deepEqual(refused(await t.figures(without, more)), closed)
    for (const area of ['domains', 'backlinks'] as const) {
      assert.equal(t.data(PurchasePreview, await t.area(having, area)).state, 'ready')
      assert.deepEqual(refused(await t.area(without, area)), closed, area)
    }
  })

await test('earlier purchases open for free, and an ended agreement closes them again', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['api', 'mcp'])
  const { linked } = t
  const programs = [await t.program('api'), await t.program('mcp')]
  const ids = await t.add(['blumen', 'rosen'])
  const more = await t.add(['tulpen'])
  const each = async (check: (who: Program) => Promise<void>) => {
    for (const who of programs) await check(who)
  }
  const shut = () =>
    each(async (who) => {
      assert.deepEqual(await t.volumes(who), [null, null, null], who.channel)
      assert.deepEqual(refused(await t.figures(who, more)), closed, who.channel)
    })
  const open = () =>
    each(async (who) => {
      assert.deepEqual(await t.volumes(who), [40, 41, null], who.channel)
      assert.equal(t.data(PurchasePreview, await t.figures(who, more)).state, 'ready', who.channel)
    })
  // An installation that never got a statement, as before this call existed.
  const forget = async () => {
    await linked.own.admin.query('ALTER TABLE billing.connect_use DISABLE TRIGGER immutable_connect_use')
    await linked.own.admin.query('DELETE FROM billing.connect_use')
    await linked.own.admin.query('ALTER TABLE billing.connect_use ENABLE TRIGGER immutable_connect_use')
  }

  await suite.test('an older relay says nothing, so nothing leaves', async () => {
    linked.wire.line = (action, forward) =>
      action === 'uses'
        ? Promise.resolve(Response.json({ error: 'invalid' }, { status: 400 }))
        : forward()
    await forget()
    await linked.refresh()
    await t.personal(ids)
    await shut()
    // A person still sees it.
    const { a, owner } = linked.own.fixture
    assert.deepEqual(await agentContext.withheldKeywordData(linked.own.app, owner, a), [])
  })
  await suite.test('with the first statement they open, without a purchase', async () => {
    const [asked, wallet] = [t.asked.length, await linked.wallet()]
    linked.wire.line = straight
    await linked.refresh()
    await open()
    assert.equal(t.asked.length, asked)
    assert.deepEqual(await linked.wallet(), wallet)
  })
  await suite.test('another account of Crawl Foundry needs an agreement of its own', async () => {
    const account = async (hash: string) =>
      linked.cloud.admin.query('UPDATE billing.connect_sale SET account_hash=$1', [hash])
    const { rows } = await linked.cloud.admin.query<{ account_hash: string }>(
      'SELECT account_hash FROM billing.connect_sale LIMIT 1',
    )
    await account('b'.repeat(64))
    await linked.refresh()
    await shut()
    await account(rows[0]?.account_hash ?? assert.fail())
    await linked.refresh()
    await open()
  })
  await suite.test('the agreement ends', async () => {
    await linked.agree(null)
    await linked.refresh()
    await shut()
    // Both programs must complete their reads and previews before the signed deadline.
    const end = Date.now() + 15_000
    await linked.agree([...base, 'api', 'mcp'], end)
    await linked.refresh()
    await open()
    // The known end counts even without another contact.
    linked.wire.line = garbled
    await new Promise((done) => setTimeout(done, Math.max(0, end - Date.now())))
    await shut()
    linked.wire.line = straight
  })
})

await test('every limit holds for a program that buys through Connect', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['api', 'mcp'])
  const { linked } = t
  const { admin } = linked.own
  const ids = await t.add(['blumen', 'rosen'])
  const state = async (who: Program) => {
    const { state, reason, previewId, limit } = t.data(PurchasePreview, await t.figures(who, ids))
    return { previewId, limit, seen: [state, reason] }
  }

  await suite.test('the local website limit stops a sale before Connect', async () => {
    const program = await t.program('api')
    const { a } = linked.own.fixture
    const before = await linked.wallet()
    await admin.query(
      "INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),'workspace',$1,'cents','monthly',0)",
      [a],
    )
    try {
      const offer = t.data(PurchasePreview, await t.figures(program, ids))
      assert.equal(offer.state, 'limit_reached')
      assert.equal(offer.limit?.scope, 'workspace')
      assert.equal(offer.limit?.canRaise, false)
      assert.deepEqual(t.asked, [])
      assert.deepEqual(await linked.wallet(), before)
    } finally {
      await admin.query(
        "UPDATE billing.budget SET maximum=2147483647 WHERE kind='workspace' AND subject=$1 AND unit='cents'",
        [a],
      )
    }
  })
  await suite.test('the budget of the connection', async () => {
    const program = await t.server.connect('mcp')
    assert.deepEqual((await state(program)).seen, ['needs_approval', 'no_budget'])
    await t.agree(program, { perPurchaseCents: 1, perPeriodCents: 5, totalCents: 5 })
    const { previewId, seen, limit } = await state(program)
    assert.deepEqual(seen, ['needs_approval', 'per_purchase'])
    assert.deepEqual(limit, {
      scope: 'grant',
      period: 'purchase',
      remainingCents: 1,
      canRaise: false,
      raise: null,
    })
    const asked = await t.confirm(program, previewId)
    assert.deepEqual([asked.state, asked.runs], ['waiting_approval', []])
  })
  await suite.test('the share of the organization and the month of the connection', async () => {
    const program = await t.program('api')
    const limited = async (change: () => Promise<unknown>, undo: string) => {
      const { previewId, seen } = await state(program)
      assert.deepEqual(seen, ['ready', null])
      await change()
      assert.deepEqual((await state(program)).seen, ['limit_reached', null])
      // A price from before does not help either.
      const late = await t.server.rest(
        ...([program, 'POST', `/api/v1/sites/${linked.own.fixture.a}/purchases`] as const),
        { previewId },
      )
      assert.notEqual(late.body.data && (late.body.data as { state: string }).state, 'accepted')
      await admin.query(undo)
    }
    await limited(
      () => admin.query('UPDATE billing.connect_share SET monthly_limit=1'),
      'UPDATE billing.connect_share SET monthly_limit=4000',
    )
    // Other organizations of this installation have used up the month.
    await limited(
      () =>
        admin.query(
          `INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,charged,state,accepted_at,settled_at)
           VALUES(gen_random_uuid(),$1,$2,'market','organic',5000,5000,'complete',billing.now_ms(),billing.now_ms())`,
          [linked.link, linked.own.fixture.foreignOrg],
        ),
      'DELETE FROM billing.connect_order',
    )
  })
  await suite.test('the way closed between price and purchase', async () => {
    const program = await t.program('mcp')
    const { previewId, seen } = await state(program)
    assert.deepEqual(seen, ['ready', null])
    await linked.agree(base)
    await linked.refresh()
    const late = await t.server.call(program, 'purchases_confirm', { previewId })
    assert.deepEqual(refused(late), closed)
    await linked.agree([...base, 'api', 'mcp'])
    await linked.refresh()
  })
  await suite.test('the way closed between purchase and sending', async () => {
    const program = await t.program('mcp')
    const before = await linked.wallet()
    const { previewId } = await state(program)
    const { runs } = await t.confirm(program, previewId)
    await linked.agree(base)
    await linked.refresh()
    assert.notEqual(await t.deliver(runs[0] ?? assert.fail()), 'completed')
    assert.deepEqual([t.asked, await linked.wallet(), await linked.held()], [[], before, 0])
    await linked.agree([...base, 'api', 'mcp'])
    await linked.refresh()
  })
  await suite.test('another website and another organization stay out of reach', async () => {
    const { b, c, foreignOrg } = linked.own.fixture
    const { rows } = await admin.query('SELECT organization_id AS team FROM app.workspace WHERE id=$1', [
      c,
    ])
    assert.deepEqual(rows, [{ team: foreignOrg }])
    const program = await t.program('api')
    for (const site of [b, c])
      assert.deepEqual(
        refused(await t.send(program, '/keywords/data/preview', { keywordIds: ids }, site)),
        [404, 'not_found'],
      )
  })
})

await test('a lost reply never buys twice', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['mcp'])
  const { linked } = t
  const program = await t.program('mcp')
  const before = await linked.wallet()
  const offer = t.data(PurchasePreview, await t.figures(program, await t.add(['blumen', 'rosen'])))
  const { runs } = await t.confirm(program, offer.previewId)
  const [order] = runs
  assert.ok(order)
  // The supplier delivers, the answer gets lost on its way back.
  linked.wire.line = async (action, forward) => {
    const answer = await forward()
    return action === 'send' ? garbled() : answer
  }
  await t.deliver(order).catch(() => undefined)
  linked.wire.line = straight
  assert.deepEqual(t.asked, ['metrics'])
  assert.deepEqual(await t.confirm(program, offer.previewId), {
    ...(await t.confirm(program, offer.previewId)),
    runs: [order],
  })
  for (let n = 0; n < 4; n++) {
    await linked.own.admin.query(
      'UPDATE jobs.keyword_order SET next_check_at=1 WHERE settled_at IS NULL',
    )
    await t.deliver(order).catch(() => undefined)
  }
  await linked.upkeep()
  assert.deepEqual(t.asked, ['metrics'])
  const { charged, state } = await linked.sale(order)
  assert.equal(state, 'completed')
  assert.deepEqual(await linked.wallet(), { balance: before.balance - (charged ?? 0), reserved: 0 })
  assert.deepEqual(await t.volumes(program), [40, 41])
})

await test('Connect never relays lab purchases or reserves wallet money', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['api', 'mcp', 'report', 'reuse'])
  const { owner, a, org, customerA: customer } = t.fixture
  await labRows({ app: t.app, admin: t.admin, owner, site: a, org, customer })
  const before = await t.linked.wallet()
  for (const purpose of ['answers', 'rewrite'] as const) {
    const preview = await answerLab(t.app)(owner, a, 'preview', {
      id: labId,
      revision: 1,
      purpose,
      count: purpose === 'answers' ? 3 : 1,
    })
    assert.deepEqual([preview.unavailable, preview.previewId], ['closed', null])
  }
  assert.deepEqual(t.asked, [])
  assert.deepEqual(await t.linked.wallet(), before)
})
