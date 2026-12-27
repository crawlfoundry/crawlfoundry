// A sent batch is collected whatever happened to its plan since,
// and nothing new is sent on another day or without the approval.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { areaDispatch } from '@crawlfoundry/database'
import { tomorrow } from '../area-clock.ts'
import {
  activate,
  at,
  config,
  day,
  hosted,
  hour,
  minute,
  morning,
  oneGroup,
  selfhost,
  single,
} from './area-run-fixture.ts'

await test('a run over midnight collects what it sent and keeps the next date', async (suite) => {
  for (const [name, selection, state, documents, cost] of [
    ['a finished group is delivered', config, 'partial', 1, 1],
    ['an unfinished group is not', oneGroup, 'failed', 0, 6],
  ] as const)
    await suite.test(name, async () => {
      await using resources = new AsyncDisposableStack()
      const t = await selfhost(resources)
      const id = await t.start(AreaGridConfig.parse(selection))
      await t.setClock(tomorrow + 23 * hour)
      await t.tick()
      const before = await t.plan(id)
      assert.deepEqual([before.state, before.admitted], ['active', 1])
      assert.equal(t.supplier.posts, 1)

      await t.setClock(tomorrow + day + 5 * minute)
      t.supplier.ready = true
      // Four passes read a batch of a hundred, the fifth ends the run.
      await t.tick(5)
      assert.equal(t.supplier.posts, 1)
      const [run, ...more] = await t.run(id)
      assert.deepEqual([run?.state, run?.documents, run?.cost, more.length], [state, documents, cost, 0])
      assert.deepEqual(await t.plan(id), before)
    })
})

await test('a run waits for midnight when the rest of the day is too short', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const pair = await t.start()
  const one = await t.start(AreaGridConfig.parse(single))
  const due = async (at: number) => {
    await t.setClock(at)
    return (await areaDispatch.due(t.worker)).map((row) => String(row.id)).sort()
  }
  // Both batches are out within two passes, so they share their 45 minutes.
  assert.deepEqual(await due(tomorrow + 23 * hour + 53 * minute), [pair, one].sort())
  assert.deepEqual(await due(tomorrow + 23 * hour + 54 * minute), [one])
  assert.deepEqual(await due(tomorrow + 23 * hour + 56 * minute), [])

  // A claim that was already on its way starts nothing either.
  const target = { id: pair, workspaceId: t.a, organizationId: t.org }
  assert.equal(await areaDispatch.claim(t.worker, target, undefined), null)
  assert.deepEqual([(await t.plan(pair)).state, t.supplier.posts], ['active', 0])
  assert.deepEqual(await due(tomorrow + day), [pair, one].sort())

  const fits = async (units: number, points: number, at: number, others = 0) =>
    (
      await t.admin.query<{ ok: boolean }>(
        `SELECT jobs.area_fits_day(jsonb_populate_record(NULL::jobs.area_schedule,
           jsonb_build_object('units_per_run',$1::int,'points_count',$2::int)),$3,$4) AS ok`,
        [units, points, at, others],
      )
    ).rows[0]?.ok
  // 20 and 24 batches, and the largest grid with 120, alone and next to one or two others.
  for (const [units, points, others, last] of [
    [1210, 121, 0, 21 * hour + 16 * minute],
    [1800, 225, 0, 20 * hour + 26 * minute],
    [9000, 225, 0, 4 * hour + 11 * minute],
    [9000, 225, 120, hour + 41 * minute],
    [9000, 225, 240, hour],
  ] as const) {
    assert.equal(await fits(units, points, tomorrow + last, others), true)
    assert.equal(await fits(units, points, tomorrow + last + minute, others), false)
  }
  assert.equal(await fits(9, 9, tomorrow + 23 * hour + 55 * minute), true)
})

await test('a sent batch is delivered after pause, end and lost access', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const revoke = () =>
    t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [t.org])
  const cases = [
    ['paused', null, (id: string) => t.change('pause', id)],
    ['ended', null, (id: string) => t.change('end', id)],
    ['active', null, revoke],
  ] as const
  for (const [i, [state, reason, stop]] of cases.entries()) {
    const id = await t.start()
    t.supplier.ready = false
    await t.tick()
    assert.equal(t.supplier.posts, i + 1)
    await stop(id)
    await t.tick()
    assert.equal((await t.run(id))[0]?.state, 'running')
    t.supplier.ready = true
    await t.tick(3)
    assert.equal(t.supplier.posts, i + 1)
    assert.equal(await t.sent(id), 1)
    if (state === 'active') {
      assert.partialDeepStrictEqual(await t.plan(id), { state, reason })
      assert.partialDeepStrictEqual((await t.run(id))[0], { state: 'running', documents: 1 })
      await t.admin.query(
        "UPDATE app.organization SET disabled_modules='{}',modules_version=modules_version+1 WHERE id=$1",
        [t.org],
      )
      await t.tick(2)
      assert.equal(await t.sent(id), 2)
      assert.equal((await t.run(id))[0]?.documents, 2)
      continue
    }
    assert.deepEqual(await t.run(id), [
      { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
    ])
    const plan = await t.plan(id)
    assert.deepEqual([plan.state, plan.reason], [state, reason])
  }
})

await test('a module that stays off ends an open run with its day', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  t.supplier.ready = true
  await t.tick()
  await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [
    t.org,
  ])
  await t.tick(2)
  assert.partialDeepStrictEqual((await t.run(id))[0], { state: 'running', documents: 1 })
  const before = await t.plan(id)
  await t.setClock(tomorrow + day + 5 * minute)
  await t.tick()
  assert.equal(t.supplier.posts, 1)
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.deepEqual(await t.plan(id), before)
})

await test('a batch whose answer was lost is found and delivered after a pause', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  const noon = tomorrow + 12 * hour
  t.supplier.lost = true
  await at(noon, t.setClock, () => t.tick())
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [1, 1])
  await t.change('pause', id)
  Object.assign(t.supplier, { lost: false, receipts: true, ready: true })
  // The first pass finds the receipt and reads the batch, the second closes.
  await at(noon + 5 * minute, t.setClock, () => t.tick(2))
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [1, 1])
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.equal((await t.plan(id)).state, 'paused')
})

await test('a run ends with its sent batch when the website changes the customer', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  await t.tick()
  await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [t.customerB, t.a])
  assert.equal((await t.plan(id)).state, 'ended')
  t.supplier.ready = true
  await t.tick(2)
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [1, 1])
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.equal((await t.plan(id)).state, 'ended')
})

await test('a sent batch waits one day for the account that bought it', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  await t.tick()
  t.connect(false)
  await t.tick(2)
  assert.equal((await t.run(id))[0]?.state, 'running')
  assert.equal((await t.plan(id)).state, 'active')
  // No lease was taken, so the account can go on in the next pass.
  t.connect(true)
  await t.tick()
  assert.deepEqual([t.supplier.posts, (await t.run(id))[0]?.documents], [2, 0])
  t.supplier.ready = true
  await t.tick()
  assert.equal((await t.run(id))[0]?.documents, 1)

  t.supplier.ready = false
  t.connect(false)
  await t.setClock(tomorrow + day + 13 * hour)
  await t.tick()
  await t.setClock(tomorrow + day + 13 * hour + 59 * minute)
  await t.tick()
  assert.equal((await t.run(id))[0]?.state, 'running')
  // A day after the last sending and an hour without the account.
  await t.setClock(tomorrow + day + 14 * hour)
  await t.tick()
  assert.equal((await t.run(id))[0]?.state, 'partial')
  assert.equal(t.supplier.posts, 2)
  assert.deepEqual([(await t.plan(id)).state, (await t.plan(id)).reason], ['blocked', 'rates'])
})

await test('an unknown receipt counts on its own day and in its own month only', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(AreaGridConfig.parse(single), 1)
  t.supplier.lost = true
  const accepted = tomorrow + 12 * hour
  await t.tick()
  const month = (offset: number) => {
    const at = new Date(accepted)
    return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + offset, 1)
  }
  const spent = async (from: number) =>
    Number(
      (
        await t.admin.query<{ cents: string }>('SELECT billing.installation_direct_spent($1) AS cents', [
          from,
        ])
      ).rows[0]?.cents,
    )
  const left = async (at: number) =>
    Number(
      (
        await t.admin.query<{ cents: string }>(
          'SELECT billing.direct_remaining_workspace($1,$2,$3,50,$4) AS cents',
          [t.a, t.org, t.customerA, at],
        )
      ).rows[0]?.cents,
    )
  // While it runs it can still cost something, so it counts everywhere.
  assert.deepEqual([await spent(tomorrow + day), await left(accepted + day)], [1, 49])

  await at(accepted + day + hour, t.setClock, () => t.tick())
  assert.equal((await t.run(id))[0]?.state, 'running')
  await at(accepted + day + 2 * hour, t.setClock, () => t.tick())
  assert.equal(t.supplier.posts, 1)
  const [run] = await t.run(id)
  assert.deepEqual([run?.state, run?.cost, run?.maximum], ['failed', 1, 1])
  assert.deepEqual([await spent(tomorrow), await left(accepted)], [1, 49])
  assert.deepEqual([await spent(tomorrow + day), await left(accepted + day)], [0, 50])
  assert.deepEqual([await spent(month(0)), await spent(month(1))], [1, 0])
})

// What the operator compares with the invoice of the supplier. Needs maintenance-invoice.patch.
const invoiceOf = (t: Awaited<ReturnType<typeof hosted>>) =>
  t.call({
    action: 'check-invoice',
    email: 'owner@demo.example',
    organization: t.org,
    workspace: t.a,
    fromMs: tomorrow,
    untilMs: tomorrow + day,
  })
// Two groups of 121 points, so batches of 100, 21, 100 and 21.
const twoGroups = AreaGridConfig.parse({ ...config, grid: '11x11' })

await test('the Cloud charges stored measurements and carries the rest itself', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const id = await activate(t.service, t.owner, t.a, twoGroups)
  // The pause keeps the fourth batch back, so the last group stays incomplete.
  await t.tick(3)
  await t.pause(id)
  // Four passes, one pass, four passes.
  await t.tick(9)
  assert.equal(t.supplier.posts, 3)
  // 121 points cost 0.0726 USD, 10.89 cents with the markup. All 221 sent
  // points would have been 20 cents.
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 11, maximum: 22, documents: 1, usd: '0.1326' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 989, reserved: 0 })
  // Every sent batch was read, so the 13.26 cents of the supplier are final.
  assert.partialDeepStrictEqual(await invoiceOf(t), {
    orders: [{ valid: true, pending: false, reserved: 22, charged: 11, captured: 11, operator: 14 }],
  })
})

await test('batches nobody could read cost the customer nothing and keep the invoice open', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const id = await activate(t.service, t.owner, t.a, twoGroups)
  // All four go out. The first group takes four passes and one, then the account is gone.
  await t.tick(9)
  assert.equal(t.supplier.posts, 4)
  t.connect(false)
  for (const later of [13, 14]) {
    await t.setClock(tomorrow + day + later * hour)
    await t.tick()
  }
  assert.equal(t.supplier.posts, 4)
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 11, maximum: 22, documents: 1, usd: '0.1452' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 989, reserved: 0 })
  // The run counts 14.52 cents. Only a result confirms a price and two batches have
  // none, so the invoice names no final amount.
  const open = { pending: true, usd: null, operator: null, exposure: 22 }
  assert.partialDeepStrictEqual(await invoiceOf(t), {
    orders: [{ valid: true, reserved: 22, charged: 11, captured: 11, ...open }],
  })
})

await test('a group without a single result costs nothing however its run ends', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const erase = async (id: string) => {
    // The first of both batches is stored and deleted before the second is read.
    await t.tick()
    await t.cash.query(
      'DELETE FROM data.document d USING jobs.area_run r WHERE r.schedule_id=$1 AND d.id=ANY(r.documents)',
      [id],
    )
  }
  const midnight = () => t.setClock(tomorrow + day + 5 * minute)
  const threeBatches = AreaGridConfig.parse({ ...single, keywords: ['one', 'two', 'three'] })
  const cases = [
    { found: 0, stop: [t.pause], plan: 'paused', state: 'failed', cost: 0, balance: 1000 },
    { found: 1, stop: [t.pause], plan: 'paused', state: 'partial', cost: 1, balance: 999 },
    { found: 0, stop: [midnight], plan: 'active', state: 'failed', cost: 0, balance: 999 },
    // Deleting the grid cannot turn missing points into billable results.
    { found: 0, stop: [t.pause, erase], plan: 'paused', state: 'partial', cost: 0, balance: 999 },
    { found: Infinity, stop: [t.pause, erase], plan: 'paused', state: 'partial', cost: 2, balance: 997 },
  ] as const
  let posts = 0
  for (const [i, { found, stop, plan, state, cost, balance }] of cases.entries()) {
    t.supplier.found = found
    await t.setClock(tomorrow + 12 * hour)
    const [sent, maximum] = stop.length === 2 ? [2, 3] : [1, 2]
    const id = await activate(t.service, t.owner, t.a, stop.length === 2 ? threeBatches : config)
    posts += sent
    await t.tick(sent)
    assert.deepEqual(await t.wallet(), { balance: i ? cases[i - 1]!.balance : 1000, reserved: maximum })
    for (const step of stop) await step(id)
    await t.tick()
    assert.equal(t.supplier.posts, posts)
    const usd = sent === 1 ? '0.0054' : '0.0108'
    assert.deepEqual(await t.run(id), [{ state, cost, maximum, documents: sent, usd }])
    assert.deepEqual(await t.wallet(), { balance, reserved: 0 })
    assert.equal((await t.plan(id)).state, plan)
    // The next case starts on the first day again, so this plan must not.
    await t.cash.query("UPDATE jobs.area_schedule SET state='paused',next_at=NULL WHERE id=$1", [id])
  }
})

await test('the Cloud charges every batch but the one whose receipt stays unknown', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const id = await activate(t.service, t.owner, t.a, AreaGridConfig.parse({ ...config, grid: '11x11' }))
  await t.tick(3)
  t.supplier.lost = true
  // The fourth answer is lost. Five passes read the first group, four the third batch.
  await t.tick(10)
  assert.equal(t.supplier.posts, 4)
  assert.equal((await t.run(id))[0]?.state, 'running')
  for (const later of [13, 14]) await at(tomorrow + day + later * hour, t.setClock, () => t.tick())
  assert.equal(t.supplier.posts, 4)
  // Without a receipt its points stay empty. The customer pays the other 221.
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 20, maximum: 22, documents: 2, usd: '0.1452' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 980, reserved: 0 })
})

await test('a closed sale ends a running check with the finished group', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const id = await activate(t.service, t.owner, t.a)
  await t.tick()
  assert.equal((await t.run(id))[0]?.state, 'running')
  await t.sell(false)
  await t.tick()
  assert.equal(t.supplier.posts, 1)
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  const plan = await t.plan(id)
  assert.deepEqual([plan.state, plan.reason], ['blocked', 'rates'])
})

await test('a refused reservation stops one plan and lets the next customer run', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  const {
    rows: [other],
  } = await t.cash.query<{ id: WorkspaceId }>(
    'SELECT id FROM app.workspace WHERE organization_id=$1 AND customer_id<>$2',
    [t.org, t.scope.customer],
  )
  assert.ok(other)
  const first = await activate(t.service, t.owner, t.a, AreaGridConfig.parse(single))
  const second = await activate(t.service, t.owner, other.id, AreaGridConfig.parse(single), {
    firstAt: morning + hour,
  })
  // Refuse the first customer the way the sales rule does.
  const refuse = (raise: string) =>
    t.cash.query(`CREATE OR REPLACE FUNCTION billing.guard_purchase_reservation() RETURNS trigger
      LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
      BEGIN
       IF EXISTS(SELECT FROM jobs.area_run r WHERE r.id=NEW.source_id AND r.workspace_id='${t.a}') THEN ${raise}; END IF;
       RETURN NEW;
      END $$`)

  // A privilege that is really missing is a defect and stays loud.
  await refuse("RAISE insufficient_privilege USING MESSAGE='permission denied for table ledger_event'")
  await assert.rejects(t.tick(), { code: 'forbidden' })
  assert.deepEqual([(await t.plan(first)).state, (await t.run(first)).length], ['active', 0])

  await refuse('RAISE insufficient_privilege')
  await t.tick()
  const refused = await t.plan(first)
  assert.deepEqual([refused.state, refused.reason, refused.admitted], ['blocked', 'rates', 0])
  assert.deepEqual(await t.run(first), [])
  assert.equal((await t.run(second))[0]?.state, 'running')
  assert.equal(t.supplier.posts, 1)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 1 })
})
