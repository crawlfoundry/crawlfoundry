// What goes wrong between an order to the apps and its answer. A question that left is paid for: it is
// never sent twice, and nothing that was not sent costs anything.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { storeDocument } from '@crawlfoundry/core'
import { visibilityApp } from '@crawlfoundry/database'
import { Client } from 'pg'
import { setup } from '../setup.ts'
import { appRuns, hour } from './visibility-app-runs.ts'

await test('an order to the apps survives failures without a second purchase', async (suite) => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const runs = await appRuns(t, cleanup)
  const { a, owner, worker, account, service } = runs
  const { pass, rows, question, start, startAs, newest, later, settle, usage, age } = runs
  const { org, editor } = t.fixture
  const { sent, state } = service
  const asks = async () =>
    rows<{ state: string; reason: string | null; attempts: number; micros: number | null }>(
      `SELECT state,reason,attempts,actual_micros::int AS micros FROM jobs.visibility_ask
       WHERE run_id=$1 ORDER BY touched_at,prompt`,
      [(await newest()).id],
    )
  const dispatch = async () =>
    (
      await rows<{ id: string; state: string }>(
        'SELECT id,state FROM jobs.visibility_dispatch ORDER BY sent_at DESC,id LIMIT 1',
      )
    )[0]!
  // Fetches and settles until the newest run has ended.
  async function finish() {
    for (let n = 0; n < 10; n++) {
      await later()
      await pass()
      await settle()
      if ((await newest()).status !== 'running') return
    }
    assert.fail('the run did not end')
  }
  let texts = 0
  const fresh = () => question(`Welches Hochbeet ist Nummer ${'I'.repeat(++texts)}?`)
  await suite.test('101 questions leave in two calls, each exactly once', async () => {
    const many = []
    for (let n = 0; n < 101; n++) many.push(await question(`Frage ${'I'.repeat(n + 1)}?`))
    await start(many, 'chatgpt_app')
    await pass()
    await pass()
    assert.deepEqual(
      sent.map((tasks) => tasks.length),
      [100, 1],
    )
    assert.equal(new Set(sent.flat().map((task) => task.keyword)).size, 101)
    await finish()
    assert.partialDeepStrictEqual((await newest()).lines[0], { delivered: 101 })
    assert.equal(service.reads.length, 101)
    assert.equal(sent.length, 2)
  })

  await suite.test('a text that grows beyond the limit of the supplier costs nothing', async () => {
    sent.length = 0
    await start([await question('Wie viel % sind ' + '%'.repeat(900) + '?')], 'chatgpt_app')
    await pass()
    assert.equal(sent.length, 0)
    assert.partialDeepStrictEqual(await asks(), [{ state: 'failed', reason: 'request', micros: 0 }])
    await settle()
    assert.equal((await newest()).costCents, 0)
  })

  await suite.test('a question on its way is not bought by the next run', async () => {
    sent.length = 0
    state.ready = false
    const asked = await fresh()
    await start([asked], 'chatgpt_app')
    await pass()
    await start([asked], 'chatgpt_app')
    await pass()
    await later()
    // Another rate changes the price, not the question.
    await pass({ ...account, eurPerUsd: '1.1' })
    assert.equal(sent.length, 1)
    assert.partialDeepStrictEqual(await asks(), [{ state: 'waiting' }])
    state.ready = true
    await finish()
  })

  await suite.test('a new wording and another module do not touch what was ordered', async () => {
    sent.length = 0
    const text = 'Welche Hochbeete halten zehn Jahre?'
    const asked = await question(text)
    await start([asked], 'chatgpt_app')
    await pass()
    await storeDocument(t.app, owner, a, {
      id: asked.prompt,
      version: asked.version,
      maximumCents: 0,
      title: 'Neu',
      body: {
        kind: 'prompt',
        text: 'Welche Hochbeete sind aus Metall?',
        brand: 'GartenHaus',
        market: 'DE',
        language: 'de',
        tracked: true,
      },
    })
    await t.admin.query("UPDATE app.organization SET disabled_modules='{backlinks}' WHERE id=$1", [org])
    await finish()
    await t.admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
    assert.partialDeepStrictEqual((await newest()).lines[0], { delivered: 1, costMicros: 2400 })
    assert.deepEqual(
      await rows('SELECT question FROM data.visibility_answer WHERE prompt=$1', [asked.prompt]),
      [{ question: text }],
    )
    assert.equal(sent.length, 1)
  })

  await suite.test('a right lost on the way pays the order and publishes nothing', async () => {
    const cases = [
      [
        "UPDATE app.membership SET level='read' WHERE organization_id=$1 AND user_id=$2",
        "UPDATE app.membership SET level='edit' WHERE organization_id=$1 AND user_id=$2",
      ],
      [
        'UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2',
        'UPDATE app.membership SET active=true WHERE organization_id=$1 AND user_id=$2',
      ],
      [
        "UPDATE app.organization SET disabled_modules='{visibility}' WHERE id=$1 AND $2::text IS NOT NULL",
        "UPDATE app.organization SET disabled_modules='{}' WHERE id=$1 AND $2::text IS NOT NULL",
      ],
    ] as const
    for (const [take, give] of cases) {
      sent.length = 0
      const asked = await fresh()
      await startAs(editor, [asked], 'chatgpt_app')
      await pass()
      await t.admin.query(take, [org, editor.subject])
      await later()
      await pass()
      await settle()
      await t.admin.query(give, [org, editor.subject])
      // Who comes back may not spend until someone allows it (member_spending.sql).
      await t.admin.query('SELECT billing.member_limit($1,$2,2147483647)', [org, editor.subject])
      assert.equal(sent.length, 1)
      assert.deepEqual(
        await rows(
          `SELECT r.failure,r.actual_usd::numeric::float8 AS usd,b.state,b.cost_cents::int AS cents,
             EXISTS(SELECT FROM data.document d WHERE d.kind='answer' AND d.body->>'prompt'=r.prompt::text) AS published
           FROM data.visibility_run r JOIN jobs.visibility_batch b ON b.id=r.plan WHERE r.prompt=$1`,
          [asked.prompt],
        ),
        [{ failure: 'revoked', usd: 0.0024, state: 'settled', cents: 1, published: false }],
      )
    }
  })

  await suite.test('only the current holder of a call may write', async () => {
    await start([await fresh()], 'chatgpt_app')
    await pass()
    await later()
    const { id } = await dispatch()
    const old = await visibilityApp.claim(worker, id, [account.hash])
    assert.ok(old?.tasks[0])
    assert.equal(await visibilityApp.claim(worker, id, [account.hash]), null)
    await t.admin.query('UPDATE jobs.visibility_dispatch SET lease_until=1,next_check=0 WHERE id=$1', [
      id,
    ])
    const next = await visibilityApp.claim(worker, id, [account.hash])
    assert.ok(next)
    const answer = { response: 'Zu spät.', citations: [], sources: [], followUps: [], receipt: {} }
    assert.equal(await old.finish(old.tasks[0].answer, answer, null), false)
    assert.equal(await old.step('wait'), false)
    assert.equal(await next.step('wait'), true)
    await finish()
    assert.deepEqual(await rows("SELECT id FROM data.document WHERE body->>'response'='Zu spät.'"), [])
  })

  // Raises the two errors that the database asks to repeat, as often as wanted. A sequence keeps its
  // place when a transaction is rolled back.
  await t.admin.query(`CREATE SEQUENCE jobs.test_fault START 1000;
    CREATE FUNCTION jobs.test_fault() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    DECLARE n bigint:=nextval('jobs.test_fault');
    BEGIN
      IF n<=100 AND n%2=1 THEN RAISE deadlock_detected; ELSIF n<=100 THEN RAISE serialization_failure; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_fault BEFORE UPDATE ON jobs.visibility_task FOR EACH ROW
      WHEN (NEW.provider_id IS DISTINCT FROM OLD.provider_id OR NEW.state<>OLD.state) EXECUTE FUNCTION jobs.test_fault()`)
  const fail = (times: number) => t.admin.query("SELECT setval('jobs.test_fault',$1)", [100 - times])
  const heal = () => t.admin.query("SELECT setval('jobs.test_fault',1000)")

  await suite.test('storing the receipt is repeated, sending is not', async () => {
    sent.length = 0
    await start([await fresh()], 'chatgpt_app')
    await fail(2)
    await pass()
    await heal()
    assert.equal(sent.length, 1)
    assert.equal((await dispatch()).state, 'accepted')
    await finish()
  })

  await suite.test('a receipt or an answer that cannot be stored is looked up again', async () => {
    sent.length = 0
    await start([await fresh()], 'chatgpt_app')
    await fail(4)
    await pass()
    await heal()
    assert.equal((await dispatch()).state, 'unclear')
    // Found by its tag. Then storing the answer fails as well.
    await later()
    await pass()
    assert.equal((await dispatch()).state, 'accepted')
    await later()
    await fail(4)
    await pass()
    await heal()
    assert.partialDeepStrictEqual(await asks(), [{ state: 'ordered' }])
    await finish()
    assert.partialDeepStrictEqual((await newest()).lines[0], { delivered: 1 })
    assert.equal(sent.length, 1)
  })

  await suite.test('a stopping worker stores the receipt and sends nothing more', async () => {
    sent.length = 0
    await start([await fresh()], 'chatgpt_app')
    await start([await fresh()], 'chatgpt_app')
    await pass(account, AbortSignal.abort())
    assert.equal(sent.length, 0)
    const stop = new AbortController()
    await pass(account, stop.signal, (request) => {
      if (request.url.endsWith('/task_post')) stop.abort()
      return service.send(request)
    })
    assert.equal(sent.length, 1)
    assert.equal((await dispatch()).state, 'accepted')
    await pass()
    assert.equal(sent.length, 2)
    await finish()
  })

  await suite.test('a refused question is tried three times, the others arrive', async () => {
    sent.length = 0
    const [bad, good] = [await fresh(), await fresh()]
    const refused = 'I'.repeat(texts - 1) + '?'
    state.receipt = (row) =>
      String((row.data as { keyword: string }).keyword).endsWith(' ' + refused)
        ? { ...row, status_code: 40202, cost: 0 }
        : row
    await start([bad, good], 'chatgpt_app')
    for (let n = 0; n < 5; n++) {
      await pass()
      await later()
    }
    state.receipt = (row) => row
    assert.deepEqual(
      sent.map((tasks) => tasks.length),
      [2, 1, 1],
    )
    await settle()
    const run = await newest()
    assert.partialDeepStrictEqual(run.lines[0], { delivered: 1, costMicros: 2400 })
    const failed = (await asks()).find((row) => row.state === 'failed')
    assert.partialDeepStrictEqual(failed, { attempts: 3, micros: 0 })
  })

  await suite.test('an empty account is named at once and asked no second time', async () => {
    for (const [code, reason] of [
      [40210, 'balance'],
      [40203, 'provider_limit'],
    ] as const) {
      sent.length = 0
      state.receipt = (row) => ({ ...row, status_code: code, cost: 0 })
      await start([await fresh()], 'chatgpt_app')
      await pass()
      await later()
      await pass()
      state.receipt = (row) => row
      assert.equal(sent.length, 1)
      assert.partialDeepStrictEqual(await asks(), [{ state: 'failed', reason, micros: 0 }])
      await t.admin.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
      await settle()
    }
  })

  await suite.test('a refused call is no attempt and pauses the account', async () => {
    const paused = () =>
      rows<{ supplier: string }>(
        `SELECT supplier FROM jobs.supplier_lane WHERE paused_until>extract(epoch FROM clock_timestamp())*1000
         ORDER BY supplier`,
      )
    // Too many requests concern this lane only, a lack of money the whole account.
    for (const [code, lanes] of [
      [40202, ['dataforseo_app']],
      [40200, ['dataforseo', 'dataforseo_app']],
    ] as const) {
      sent.length = 0
      await start([await fresh()], 'chatgpt_app')
      state.refused = code
      for (let n = 0; n < 5; n++) {
        await pass()
        await later()
      }
      assert.equal(sent.length, 1)
      const reason = code === 40200 ? 'balance' : 'busy'
      assert.partialDeepStrictEqual(await asks(), [{ state: 'waiting', attempts: 0, reason }])
      // The notice to the operator reads it here.
      const [last] = await rows<{ failure: string }>(
        'SELECT failure FROM data.visibility_run ORDER BY started_at DESC LIMIT 1',
      )
      assert.equal(last?.failure, reason)
      assert.deepEqual(
        (await paused()).map((row) => row.supplier),
        lanes,
      )
      assert.equal((await usage()).at(-1)?.cost, 0)
      state.refused = 0
      await t.admin.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
      await pass()
      assert.equal(sent.length, 2)
      assert.deepEqual(
        sent[1]?.map((task) => task.keyword),
        sent[0]?.map((task) => task.keyword),
      )
      await finish()
    }
  })

  await suite.test('a busy meter waits longer each time and then orders once', async () => {
    sent.length = 0
    await start([await fresh()], 'chatgpt_app')
    const stale = { ...account, binding: { ...account.binding, version: 2 } }
    const waits = async () => {
      const [row] = await rows<{ waits: number; left: number }>(
        `SELECT waits::int,(next_at-extract(epoch FROM clock_timestamp())*1000)::int AS left
         FROM jobs.visibility_app_wait WHERE run_id=$1`,
        [(await newest()).id],
      )
      await t.admin.query('UPDATE jobs.visibility_app_wait SET next_at=0')
      return row!
    }
    await pass(stale)
    const first = await waits()
    await pass(stale)
    const second = await waits()
    assert.deepEqual([first.waits, second.waits, sent.length], [1, 2, 0])
    assert.ok(second.left > first.left + 20_000)
    assert.partialDeepStrictEqual(await asks(), [{ state: 'waiting', attempts: 0 }])
    await pass()
    assert.equal(sent.length, 1)
    await finish()
  })

  await suite.test("the operator's limit ends the questions unsent", async () => {
    sent.length = 0
    await start([await fresh()], 'chatgpt_app')
    const limit = (cents: number) =>
      t.admin.query(
        "UPDATE app.provider_setting SET settings=settings||jsonb_build_object('dailyLimitCents',$1::int) WHERE kind='dataforseo'",
        [cents],
      )
    await limit(1)
    await pass()
    await limit(200)
    assert.equal(sent.length, 0)
    assert.partialDeepStrictEqual(await asks(), [{ state: 'not_asked', reason: 'provider_limit' }])
    await settle()
    assert.equal((await newest()).costCents, 0)
  })

  await suite.test('an answer after more than a day is stored free of charge', async () => {
    state.ready = false
    const asked = await fresh()
    await start([asked], 'chatgpt_app')
    await pass()
    await age(25 * hour)
    await t.admin.query('UPDATE data.visibility_run SET sent_at=sent_at-$2 WHERE prompt=$1', [
      asked.prompt,
      25 * hour,
    ])
    await settle()
    const before = await newest()
    assert.partialDeepStrictEqual(before.lines[0], { unresolved: 1 })
    state.ready = true
    await later()
    await pass()
    await settle()
    const after = await newest()
    assert.equal(after.costCents, before.costCents)
    assert.partialDeepStrictEqual(after.lines[0], { delivered: 1 })
    assert.equal(
      (
        await rows("SELECT id FROM data.document WHERE kind='answer' AND body->>'prompt'=$1", [
          asked.prompt,
        ])
      ).length,
      1,
    )
  })

  await suite.test('every order leaves once while server and people work beside it', async () => {
    sent.length = 0
    for (let round = 0; round < 10; round++) {
      await start([await fresh()], 'chatgpt_app')
      await Promise.all([
        later().then(() => pass()),
        settle(),
        fresh(),
        t.app.entry(visibilityApp.expire),
        t.admin.query('UPDATE app.organization SET disabled_modules=disabled_modules WHERE id=$1', [
          org,
        ]),
      ])
    }
    const open = () => rows("SELECT id FROM jobs.visibility_batch WHERE state='running'")
    for (let n = 0; n < 10 && (await open()).length; n++) {
      await later()
      await pass()
      await settle()
    }
    assert.equal(sent.flat().length, 10)
    assert.ok((await usage()).every((row) => row.cost !== null))
    assert.deepEqual(await open(), [])
  })

  await suite.test('no service reads or writes the tables of the orders directly', async () => {
    for (const url of [t.urls.app, t.urls.worker]) {
      const db = new Client({ connectionString: url })
      await db.connect()
      try {
        for (const name of ['app_wait', 'schedule_account', 'dispatch', 'task'])
          for (const query of [
            `SELECT FROM jobs.visibility_${name}`,
            `INSERT INTO jobs.visibility_${name} DEFAULT VALUES`,
            `DELETE FROM jobs.visibility_${name}`,
          ])
            await assert.rejects(db.query(query), { code: '42501' })
      } finally {
        await db.end()
      }
    }
  })
})
