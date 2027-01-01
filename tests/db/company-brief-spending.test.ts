import { answerLab, processLab, runLabJob } from '@crawlfoundry/core/answer-lab'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import { starterService } from '@crawlfoundry/core/starter'
import { digest, organizationService, spendingService } from '@crawlfoundry/core'
import { bind, chat, company, computers, listScopes, organizations } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { answer, auto, briefSystem, click, usage, useful, written } from './company-brief-fixture.ts'

const zone = 'Europe/Berlin'

await test('a text about the company counts for the person and in the report, to the cent', async () => {
  await using t = await setup()
  const { app, admin } = t
  const { a, org, owner, editor } = t.fixture
  await using stack = new AsyncDisposableStack()
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { briefs, play, sent } = await briefSystem({ app, admin, worker, owner })
  const spending = spendingService(app)
  const service = organizationService(app, randomBytes(32))
  const session = async (actor = owner) => {
    const info = await app.read(actor, (tx) => organizations.info(tx, org))
    assert.ok(info)
    return { ...actor, expectedAccess: info.accessRevision }
  }
  const mine = async (actor = owner) => (await spending.mine(await session(actor), org)).usedCents
  const report = async () => {
    const who = await session()
    const view = await service.spending(who, org, { zone })
    const { rows, total } = await service.spendingJobs(
      who,
      org,
      SpendingJobsRequest.parse({
        ...{ zone, asOf: view.asOf, sort: 'time', descending: false, page: 1, size: 500 },
      }),
    )
    return { ...view, rows, total }
  }
  const held = async () =>
    (
      await admin.query<{ reserved: number }>(
        'SELECT coalesce(sum(reserved),0)::int AS reserved FROM billing.counter',
      )
    ).rows[0]!.reserved

  // While the call runs, its highest price is held everywhere.
  let during = 0
  play.reply = async () => {
    during = await held()
    return answer(useful, '0.0123')
  }
  const ready = { status: 'ready', text: written, paid: { cents: 2, exact: true } }
  assert.deepEqual(await briefs.write(owner, a, click(3)), ready)
  const [first] = await usage(admin)
  const { holds } = (
    await admin.query<{ holds: number }>(
      'SELECT jsonb_array_length(holds) AS holds FROM jobs.company_brief',
    )
  ).rows[0]!
  // At least the month of the organization and the person.
  assert.ok(holds >= 2)
  assert.deepEqual([during, await held()], [holds * first!.maximum, 0])
  // 0.0123 dollars at one euro each are 1.23 cents, rounded up once.
  assert.deepEqual([first!.cost, await mine(), await mine(editor)], [2, 2, 0])

  let view = await report()
  assert.deepEqual([view.totals.jobs, view.totals.cents, view.totals.usd], [1, 0, '0.0123'])
  assert.deepEqual(
    view.tools.map(({ tool, jobs, usd }) => [tool, jobs, usd]),
    [['companyBrief', 1, '0.0123']],
  )
  assert.deepEqual(
    view.sites.map(({ site, usd }) => [site, usd]),
    [[a, '0.0123']],
  )
  assert.partialDeepStrictEqual(view.month, { consumedCents: 2, reservedCents: 0 })
  assert.equal(view.month?.days.at(-1)?.cents, 2)

  // An answer without a usable text costs the operator the same and is named.
  play.reply = () => Promise.resolve(answer({ enough: false }, '0.001'))
  assert.equal((await briefs.write(owner, a, click(3))).status, 'little')
  // A lost answer counts with its highest price. Its dollars stay unknown.
  play.reply = () => Promise.reject(new Error('Lost'))
  assert.equal((await briefs.write(owner, a, click(3))).status, 'failed')
  const most = first!.maximum
  assert.deepEqual([await mine(), await held()], [3 + most, 0])
  view = await report()
  assert.deepEqual(
    view.rows.map(({ tool, result, cents, usd, undeliveredUsd }) => {
      return [tool, result, cents, usd, undeliveredUsd]
    }),
    [
      ['companyBrief', 'delivered', null, '0.0123', '0'],
      ['companyBrief', 'none', null, '0.001', '0.001'],
      ['companyBrief', 'unclear', null, null, null],
    ],
  )
  assert.partialDeepStrictEqual(view.totals, { usd: '0.0133', undeliveredUsd: '0.001' })
  assert.partialDeepStrictEqual(view.total, { usd: '0.0133', undeliveredUsd: '0.001' })
  assert.equal(view.month?.consumedCents, 3 + most)

  // The server stopped during a call. The worker closes it, and an answer that
  // arrives later changes no amount.
  let arrive: (reply: string) => void = () => undefined
  play.reply = () => new Promise((resolve) => (arrive = resolve))
  const late = briefs.write(owner, a, click(3))
  while (sent.length < 4) await delay(10)
  assert.equal((await report()).rows.at(-1)?.result, 'running')
  await company.closeBriefs(worker)
  assert.ok((await held()) > 0, 'a call that just started is left alone')
  await admin.query(
    'UPDATE jobs.company_brief SET created_at=created_at-600001 WHERE settled_at IS NULL',
  )
  await company.closeBriefs(worker)
  await company.closeBriefs(worker)
  assert.deepEqual([await held(), await mine()], [0, 3 + 2 * most])
  arrive(answer(useful, '0.0123'))
  assert.deepEqual(await late, {
    ...{ status: 'ready', text: written, paid: { cents: 3 + 2 * most, exact: false } },
  })
  assert.deepEqual([await held(), await mine()], [0, 3 + 2 * most])
  // The operator's own account keeps its reservation until the invoice is checked.
  assert.deepEqual(
    (await usage(admin)).map((row) => row.cost),
    [2, 1, null, null],
  )

  // The limit of the organization stops the next call before anything is sent.
  await admin.query(
    `UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1 AND unit='cents'`,
    [org, 3 + 2 * most],
  )
  await assert.rejects(briefs.write(owner, a, click(3)), { code: 'unavailable' })
  // The same when the limit is reached between the price and the order.
  const order = await app.write(owner, async (tx) => {
    const [scope] = await listScopes(tx, a)
    await bind(tx, scope!, 'start')
    return company.orderBrief(tx, scope!, {
      ...{ ref: randomUUID(), automatic: false, source: 'document', maximumCents: 1 },
      ...{ supplierCents: 1, binding: {} },
    })
  })
  assert.equal(order, 'limit')
  assert.deepEqual([sent.length, (await usage(admin)).length, await held()], [4, 4, 0])
})

await test('lab reserves once, bills invalid answers, and never repeats a dispatched part', async () => {
  await using t = await setup()
  const { app, admin } = t
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const { options, play, sent } = await briefSystem({ app, admin, worker, owner })
    const lab = answerLab(app, options)
    const signal = new AbortController().signal
    const deliver = async (id: string, purpose: string) => {
      const result = await admin.query<{ job: Parameters<typeof runLabJob>[1] }>(
        'SELECT jobs.answer_lab_delivery(j) job FROM jobs.answer_lab j WHERE run_id=$1 AND purpose=$2 ORDER BY created_at DESC LIMIT 1',
        [id, purpose],
      )
      await runLabJob(worker, result.rows[0]!.job, () => assert.fail('Unexpected fetch'), signal, false)
    }
    const start = async () => {
      const queued = await lab(owner, a, 'start', {
        request: randomUUID(),
        question: { text: 'Was kostet die Lieferung?' },
        own: { kind: 'text', text: 'Die Lieferung kostet 12 Euro.' },
      })
      await deliver(queued.id, 'prepare')
      const { id, revision, proof } = await lab(owner, a, 'read', { id: queued.id })
      const buy = { id, revision, purpose: 'answers' as const, count: 3 }
      const preview = await lab(owner, a, 'preview', buy)
      assert.equal(preview.payer, 'supplier')
      assert.equal(preview.items[0]?.quantity, 3)
      assert.equal(preview.items[0]?.item, 'lab_answer')
      assert.ok(preview.items[0]?.unitEur)
      const { previewId, maximumCents } = preview
      assert.ok(previewId && maximumCents > 0)
      await assert.rejects(lab(owner, a, 'confirm', { previewId, maximumCents: maximumCents + 1 }))
      const confirm = () => lab(owner, a, 'confirm', { previewId, maximumCents })
      const profile = options.hub.profile()
      const current = profile.ai.openrouter!
      const changed = { ...current, settings: { ...current.settings, eurPerUsd: '1.2' } }
      const hub = {
        refresh: async () => {},
        profile: () => ({ ...profile, ai: { ...profile.ai, openrouter: changed } }),
      }
      await assert.rejects(answerLab(app, { hub })(owner, a, 'confirm', { previewId, maximumCents }), {
        code: 'conflict',
      })
      const before = sent.length
      const both = await Promise.all([confirm(), confirm()])
      assert.deepEqual(
        both.map((row) => row.orderId),
        [previewId, previewId],
      )
      assert.equal(sent.length, before)
      await deliver(id, 'answers')
      return { id, buy, previewId, row: proof.find((p) => p.selected)! }
    }
    const { id, buy, row } = await start()
    const step = () => processLab(app, options, signal)
    play.reply = () => {
      const request = JSON.parse(sent.at(-1)!) as { model: string; tools?: unknown }
      assert.equal(request.tools, undefined)
      const content = JSON.stringify({
        sentences: [
          {
            text: row.quote,
            proof: [{ passage: sent.length === 2 ? 'unknown' : row.id, quote: row.quote }],
          },
        ],
      })
      const reply = JSON.stringify({
        id: randomUUID(),
        model: request.model,
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 40, completion_tokens: 25, cost: 0.001 },
      })
      return Promise.resolve(reply)
    }
    await Promise.all([step(), step()])
    await step()
    await step()
    await step()
    assert.equal(sent.length, 3)
    const view = await lab(owner, a, 'read', { id })
    assert.deepEqual(
      view.trials.map((trial) => trial.reason),
      [null, 'invalid_response', null],
    )
    assert.equal(view.shares[0]?.share.runs, 2)
    assert.equal(view.chargedCents, 1)
    const cancelled = await start()
    const reply = play.reply
    play.reply = async () => {
      await lab(owner, a, 'stop', { id: cancelled.id })
      return reply()
    }
    await step()
    await step()
    assert.equal(sent.length, 4)
    const stopped = await lab(owner, a, 'read', { id: cancelled.id })
    assert.equal(stopped.state, 'stopped')
    assert.equal(stopped.chargedCents, 1)
    assert.deepEqual(stopped.trials, [])

    const revoked = await start()
    play.reply = reply
    await step()
    await admin.query("UPDATE jobs.answer_lab SET stamp='revoked' WHERE id=$1", [revoked.previewId])
    await step()
    await step()
    assert.equal(sent.length, 5)
    assert.equal((await lab(owner, a, 'read', { id: revoked.id })).reason, 'no_access')

    const again = await lab(owner, a, 'preview', buy)
    assert.equal(again.reused.count, 2)
    assert.equal(again.items[0]?.quantity, 1)
    assert.ok(again.previewId)
    await lab(owner, a, 'confirm', { previewId: again.previewId, maximumCents: again.maximumCents })
    await deliver(id, 'answers')
    play.reply = () => Promise.reject(new Error('Supplier timeout'))
    await step()
    await step()
    const missing = await lab(owner, a, 'reconcile', { orderId: again.previewId })
    assert.equal(missing.reason, 'unknown_receipt')
    assert.equal(missing.chargedCents, null)
    await lab(owner, a, 'stop', { id })
    await step()
    assert.equal(sent.length, 6)
  } finally {
    await worker.close()
  }
})

await test('an offline text waits for its owner for one day without a paid fallback', async () => {
  await using t = await setup()
  const { app, admin } = t
  const { a, owner, other, editor } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const { briefs, sent } = await briefSystem({ app, admin, worker, owner })
  const starter = starterService(app, 'https://garden.example')
  const { command } = await starter.code(owner)
  const key = randomUUID()
  await starter.pair(
    new Request('https://garden.example', {
      headers: { authorization: 'Pair ' + command.split(' ').at(-1) },
    }),
    { platform: 'macos', release: 1, keyHash: digest(key) },
  )
  const device = (await starter.view(owner)).device!
  await admin.query(
    'UPDATE app.person_device SET seen_at=billing.now_ms()-46000,problem=NULL WHERE id=$1',
    [device.id],
  )
  const { offer } = await briefs.read(owner, a, { selection: auto })
  assert.ok(offer?.planStamp)
  assert.deepEqual([offer.way, offer.maximumCents, offer.automatic], ['claude_computer', 0, false])
  const request = () => click(0, { selection: auto, way: offer.way, planStamp: offer.planStamp! })
  await assert.rejects(briefs.write(owner, a, { ...request(), automatic: true }))
  const open = async () => {
    const result = briefs.write(owner, a, request())
    for (let i = 0; i < 100; i++) {
      const [order] = (await starter.view(owner)).orders
      if (
        order &&
        (
          await admin.query('SELECT FROM jobs.person_order WHERE id=$1 AND request IS NOT NULL', [
            order.id,
          ])
        ).rowCount
      )
        return { order, result }
      await delay(25)
    }
    assert.fail('Personal order did not appear')
  }
  const { order, result } = await open()
  assert.equal(order.state, 'waiting')
  assert.ok(order.expiresAt > Date.now() + 86_390_000)
  assert.deepEqual((await starter.view(other)).orders, [])
  const cancel = { action: 'cancel' as const, id: order.id, generation: order.generation }
  assert.equal((await starter.control(editor, cancel)).removed, false)
  assert.equal((await starter.control(owner, cancel)).removed, true)
  assert.equal((await result).status, 'failed')
  assert.equal((await starter.view(owner)).failures[0]?.reason, 'cancelled')
  const lost = await open()
  await admin.query(
    `UPDATE jobs.person_order SET request=request||'{"listenerUntil":1}'::jsonb
    WHERE id=$1`,
    [lost.order.id],
  )
  await worker.process(chat.interruptExpired)
  await worker.process(chat.interruptExpired)
  assert.equal((await lost.result).status, 'failed')
  const after = await starter.view(owner)
  assert.deepEqual(after.orders, [])
  assert.equal(after.failures.find((f) => f.id === lost.order.id)?.reason, 'interrupted')
  assert.equal((await starter.view(other)).failures.length, 0)
  assert.equal(
    (await app.entry((tx) => computers.starter.message(tx, digest(key), { op: 'wait', problem: null })))
      ?.op,
    'wait',
  )
  const next = await open()
  const task = await app.entry((tx) =>
    computers.starter.message(tx, digest(key), { op: 'wait', problem: null }),
  )
  assert.ok(task?.op === 'task' && task.task)
  assert.equal(task.task.request.kind, 'text')
  assert.ok(!('tools' in task.task.request))
  assert.equal(task.task.id, next.order.id)
  await app.entry((tx) =>
    computers.starter.message(tx, digest(key), {
      op: 'event',
      id: next.order.id,
      generation: next.order.generation,
      seq: 1,
      event: { kind: 'done', result: useful },
    }),
  )
  assert.equal((await next.result).status, 'ready')
  assert.deepEqual(sent, [])
  assert.deepEqual(await usage(admin), [])
})
