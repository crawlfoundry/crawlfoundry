// Questions to the apps: ordered once, fetched later, settled with their run. The supplier is simulated.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import { Client } from 'pg'
import { setup } from '../setup.ts'
import { appPrices } from '../visibility-apps.ts'
import { appRuns, hour } from './visibility-app-runs.ts'

await test('answers from the apps are ordered once and arrive later', async (suite) => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const runs = await appRuns(t, cleanup)
  const { a, owner, ai, account, service, seen } = runs
  const { pass, rows, report, question, start, newest, later, settle, usage, age } = runs

  const first = [await question('Wer baut 100 % Hochbeete?'), await question('Welches Hochbeet hält?')]

  await suite.test(
    'two questions leave in one order and settle with the amount of the order',
    async () => {
      const quote = await start(first, 'chatgpt_app')
      assert.equal(quote.lines[0]?.maximumUsd, '0.0024')
      // The server itself never asks an app.
      await settle()
      assert.equal(service.sent.length, 0)
      assert.partialDeepStrictEqual((await newest()).lines[0], { asked: 2, waiting: 2, ordered: 0 })

      await Promise.all([pass(), pass()])
      assert.equal(service.sent.length, 1)
      assert.deepEqual(service.sent[0]?.map((task) => [task.priority, task.keyword]).sort(), [
        [2, 'Welches Hochbeet hält?'],
        [2, 'Wer baut 100 %25 Hochbeete?'],
      ])
      assert.partialDeepStrictEqual((await newest()).lines[0], { ordered: 2, waiting: 0, delivered: 0 })
      // One entry for the whole order, not one cent for each question.
      assert.deepEqual(await usage(), [{ maximum: 1, cost: 1 }])

      service.state.ready = false
      await later()
      await pass()
      await settle()
      assert.equal((await newest()).status, 'running')

      service.state.ready = true
      await later()
      await pass()
      await settle()
      const run = await newest()
      assert.equal(run.status, 'completed')
      assert.partialDeepStrictEqual(run.lines[0], { delivered: 2, ordered: 0, costMicros: 4800 })
      assert.equal(service.sent.length, 1)
      const answers = await rows(
        `SELECT v.origin,v.question,d.body->>'response' AS response FROM data.visibility_answer v
       JOIN data.document d ON d.id=v.answer AND d.workspace_id=v.workspace_id WHERE v.provider='chatgpt_app' ORDER BY v.question`,
      )
      assert.deepEqual(
        answers,
        ['Welches Hochbeet hält?', 'Wer baut 100 % Hochbeete?'].map((text) => ({
          origin: 'app',
          question: text,
          response: 'GartenHaus baut Hochbeete.',
        })),
      )
    },
  )

  await suite.test('an order without a receipt is searched for and never sent again', async () => {
    service.sent.length = 0
    service.state.lost = true
    service.state.ready = false
    await start(first.slice(0, 1), 'chatgpt_app')
    for (let n = 0; n < 6; n++) {
      await pass()
      await later()
    }
    assert.equal(service.sent.length, 1)
    assert.deepEqual(
      await rows('SELECT DISTINCT state FROM jobs.visibility_dispatch WHERE cost_usd IS NULL'),
      [{ state: 'unclear' }],
    )
    service.state.lost = false
    service.state.ready = true
    await pass()
    await later()
    await pass()
    await settle()
    const run = await newest()
    assert.equal(run.status, 'completed')
    assert.equal(service.sent.length, 1)
    // No receipt ever named the amount, so the report does not count it as free.
    assert.partialDeepStrictEqual(await report(run.id), [{ result: 'unclear', usd: null }])
  })

  await suite.test('an answer without a text is charged, says so and is asked again once', async () => {
    service.sent.length = 0
    service.state.answer = (row) => ({ ...row, markdown: null })
    await start(first.slice(1), 'chatgpt_app')
    await pass()
    await later()
    await pass()
    await settle()
    const [line] = (await newest()).lines
    assert.partialDeepStrictEqual(line, { missing: 1, delivered: 0, reason: 'empty' })
    assert.ok(line && (line.costMicros ?? 0) > 0)
    // Two empty answers are no outage, so the next order leaves at once.
    await start(first.slice(1), 'chatgpt_app')
    await pass()
    await later()
    await pass()
    await settle()
    service.state.answer = (row) => row
    await start(first.slice(1), 'chatgpt_app')
    await pass()
    assert.equal(service.sent.length, 3)
    await later()
    await pass()
    await settle()
    assert.partialDeepStrictEqual((await newest()).lines[0], { delivered: 1, missing: 0 })
  })

  await suite.test('paid answers without a text are counted beside a more frequent reason', async () => {
    const both = [
      await question('Leer eins?'),
      await question('Leer zwei?'),
      await question('Leer drei?'),
    ]
    service.state.answer = (row) => ({ ...row, markdown: null })
    await start(both, 'chatgpt_app')
    await pass()
    await later()
    await pass()
    await settle()
    service.state.answer = (row) => row
    const run = await newest()
    assert.partialDeepStrictEqual(run.lines[0], { missing: 3, empty: 3 })
    await t.admin.query(
      `UPDATE jobs.visibility_ask SET reason='unavailable' WHERE run_id=$1 AND prompt<>$2`,
      [run.id, both[0]?.prompt],
    )
    assert.partialDeepStrictEqual((await newest()).lines[0], {
      missing: 3,
      empty: 1,
      reason: 'unavailable',
    })
  })

  await suite.test('another price or account sends nothing', async () => {
    service.sent.length = 0
    service.state.prices = () => appPrices(0.0012, 0.005)
    await start(first.slice(1), 'chatgpt_app')
    await pass()
    assert.equal(service.sent.length, 0)
    assert.partialDeepStrictEqual((await newest()).lines[0], { waiting: 1 })

    service.state.prices = appPrices
    await later()
    await pass({ ...account, hash: 'b'.repeat(64) })
    assert.equal(seen.reloads, 1)
    assert.equal(service.sent.length, 0)
    assert.partialDeepStrictEqual((await newest()).lines[0], { missing: 1, reason: 'account_changed' })
    await settle()
    assert.equal((await newest()).costCents, 0)
  })

  await suite.test('a new rate above the approval ends the questions at once', async () => {
    service.sent.length = 0
    await start(first.slice(1), 'chatgpt_app')
    await pass({ ...account, eurPerUsd: '10' })
    assert.equal(service.sent.length, 0)
    await settle()
    const run = await newest()
    assert.notEqual(run.status, 'running')
    assert.partialDeepStrictEqual(run.lines[0], { missing: 1, reason: 'limit' })
    assert.equal(run.costCents, 0)
  })

  await suite.test(
    'without a worker for six hours the questions end free of charge with a reason',
    async () => {
      service.sent.length = 0
      await start(first.slice(1), 'chatgpt_app')
      const { id } = await newest()
      await t.admin.query(
        "UPDATE jobs.visibility_batch SET measured_at=measured_at-$1 WHERE state='running'",
        [6 * hour + 1000],
      )
      await settle()
      const run = (await ai.schedulePage(owner, a)).runs.find((row) => row.id === id)
      assert.ok(run)
      assert.notEqual(run.status, 'running')
      assert.partialDeepStrictEqual(run.lines[0], { missing: 1, waiting: 0, reason: 'unavailable' })
      assert.equal(run.costCents, 0)
      assert.equal(service.sent.length, 0)
    },
  )

  await suite.test('the deadlines hold without a worker and close the budget entry', async () => {
    service.state.lost = true
    await start(first.slice(1), 'chatgpt_app')
    await pass()
    service.state.lost = false
    await age(13 * hour)
    await settle()
    assert.partialDeepStrictEqual((await newest()).lines[0], { unresolved: 1 })
    await age(12 * hour)
    await settle()
    assert.ok((await usage()).every((row) => row.cost !== null))
    assert.deepEqual(
      await rows(
        "SELECT id FROM data.visibility_run WHERE provider='chatgpt_app' AND finished_at IS NULL",
      ),
      [],
    )
  })

  await suite.test('a server that rested for a month still closes the budget entry', async () => {
    service.state.lost = true
    // The question of the test before stays blocked for a day, so this one is new.
    await start([await question('Welches Hochbeet hält einen Monat?')], 'chatgpt_app')
    await pass()
    service.state.lost = false
    assert.ok((await usage()).some((row) => row.cost === null))
    await age(31 * 24 * hour)
    await settle()
    // Nobody knows whether the supplier took the order, so its maximum counts, in one month only.
    assert.deepEqual((await usage()).at(-1), { maximum: 1, cost: 1 })
    assert.ok((await usage()).every((row) => row.cost !== null))
    assert.deepEqual(
      await rows(`SELECT d.state,t.state AS task FROM jobs.visibility_dispatch d
        JOIN jobs.visibility_task t ON t.dispatch_id=d.id ORDER BY d.sent_at LIMIT 1`),
      [{ state: 'closed', task: 'rejected' }],
    )
  })

  await suite.test('the Gemini app takes English questions and refuses German ones', async () => {
    const before = await rows('SELECT id FROM jobs.visibility_batch')
    await assert.rejects(start(first, 'gemini_app'), { code: 'invalid_request' })
    assert.equal((await rows('SELECT id FROM jobs.visibility_batch')).length, before.length)
    const page = await ai.schedulePage(owner, a)
    assert.deepEqual(page.locked, ['gemini_app'])
    service.sent.length = 0
    await start([await question('Who builds raised beds?', 'en')], 'gemini_app')
    await pass()
    assert.equal(service.sent.length, 1)
    assert.equal(service.sent[0]?.[0]?.force_web_search, undefined)
  })

  await suite.test('an app that cannot be bought rests alone', async () => {
    service.sent.length = 0
    service.state.prices = () => appPrices(0.0012, 0.0024, 10, 0.005)
    await start([await question('Who sells raised beds?', 'en')], 'chatgpt_app', 'gemini_app')
    await pass()
    assert.equal(service.sent.length, 1)
    // It gives way for five minutes, so its place is free for other runs.
    const { rows: rest } = await t.admin.query<{ provider: string; waits: boolean }>(
      `SELECT w.provider,w.next_at>$1::bigint AS waits FROM jobs.visibility_app_wait w
       JOIN jobs.visibility_ask k ON k.run_id=w.run_id AND k.provider=w.provider AND k.state='waiting'`,
      [Date.now() + 200_000],
    )
    assert.deepEqual(rest, [{ provider: 'chatgpt_app', waits: true }])
    service.state.prices = appPrices
    await pass()
    assert.equal(service.sent.length, 1)
    await later()
    await pass()
    assert.equal(service.sent.length, 2)
  })

  await suite.test('single questions and the explorer know no apps', () => {
    const target = { ...first[0]!, provider: 'chatgpt_app' }
    assert.throws(() =>
      VisibilityAction.parse({ action: 'quote', target: { action: 'run', ...target } }),
    )
    assert.throws(() =>
      VisibilityAction.parse({
        ...{ action: 'explorer-quote', text: 'Frage?', brand: 'GartenHaus', market: 'DE' },
        ...{ language: 'de', providers: ['chatgpt_app'] },
      }),
    )
  })

  await suite.test('each service only has its own functions and no direct access', async () => {
    // Both roles ask the database itself. The connection of the services already refuses the wrong one before.
    const functions = {
      worker: [
        'jobs.visibility_app_due(text[])',
        'jobs.visibility_app_rest(uuid,text)',
        'jobs.visibility_app_order(uuid,text,uuid,jsonb,text,boolean)',
        'jobs.visibility_app_claim(uuid,uuid,text[])',
        'jobs.visibility_app_step(uuid,uuid,text,jsonb)',
        'jobs.visibility_app_finish(uuid,uuid,uuid,jsonb,text)',
      ],
      app: [
        'jobs.expire_visibility_app()',
        'jobs.save_visibility_account(uuid,uuid,text)',
        'jobs.visibility_account_changed(uuid,uuid,text)',
        'jobs.visibility_closed_suppliers(uuid,uuid,text)',
        'jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer,text)',
        'jobs.visibility_overview(uuid,text)',
      ],
      nobody: [
        'jobs.visibility_app_held(uuid,uuid)',
        'jobs.reject_visibility_task(uuid,integer,integer,boolean,bigint)',
        'jobs.visibility_answer_wanted(jobs.visibility_batch,uuid)',
        'jobs.lock_visibility_app(uuid,text)',
        'data.publish_visibility_answer(data.visibility_run,jsonb,bigint,bigint)',
      ],
    }
    for (const role of ['app', 'worker'] as const) {
      const db = new Client({ connectionString: t.urls[role] })
      await db.connect()
      try {
        for (const [holder, names] of Object.entries(functions))
          for (const name of names) {
            const found = await rows(
              "SELECT has_function_privilege($1::name,$2::text,'EXECUTE') AS allowed",
              ['cf_' + role, name],
            )
            assert.deepEqual(found, [{ allowed: holder === role }], `${role}: ${name}`)
            if (holder === role) continue
            const [call = '', list = ''] = name.slice(0, -1).split('(')
            const values = list ? list.split(',').map((type) => `NULL::${type}`) : []
            await assert.rejects(db.query(`SELECT ${call}(${values.join()})`), { code: '42501' }, name)
          }
      } finally {
        await db.end()
      }
    }
    const { schedule } = await ai.schedulePage(owner, a)
    assert.equal(schedule, null)
  })
})
