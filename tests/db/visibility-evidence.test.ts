// The countable rows of AI answers: origin, links and brands, who may read them and how they
// follow a change of the competitors.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { DocumentId, type SaveDocument } from '@crawlfoundry/contracts/documents'
import { answerRule } from '@crawlfoundry/contracts/visibility'
import {
  countAnswers,
  dashboard,
  ordersPage,
  policy,
  startAudit,
  storeDocument,
} from '@crawlfoundry/core'
import { answerLab, LabDelivery, openDatabase, visibilityEvidence } from '@crawlfoundry/database'
import { moduleCommand, moduleQuery } from '../../packages/core/src/modules.ts'
import { setup, standard } from '../setup.ts'
import { labPrice } from './answer-lab-fixture.ts'
import { visibilityRows } from './visibility-rows.ts'

const signal = new AbortController().signal
const text = 'Welches Werkzeug vergleicht Seiten?'

await test('answers leave countable rows', async (suite) => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  const save = (body: SaveDocument['body'], change: Partial<SaveDocument> = {}) =>
    storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: 'Titel',
      body,
      ...change,
    })
  const question = await save({
    kind: 'prompt',
    text,
    brand: 'Foundry',
    market: 'DE',
    language: 'de',
    tracked: true,
  })
  const rows = async (query: string, values: unknown[] = []) =>
    (await t.admin.query<Record<string, unknown>>(query, values)).rows
  // An answer of a provider is stored with the id of its run.
  async function deliver(provider: string, asked = question.id) {
    const id = randomUUID()
    const at = Date.now()
    await t.admin.query(
      `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,maximum_cents,started_at)
       VALUES ($1,$2,$3,gen_random_uuid(),$4,repeat('a',64),$5,repeat('b',64),$5,0,$6)`,
      [id, a, asked, owner.subject, provider, at],
    )
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES ($1,$2,'answer',$3,$4,repeat('a',64),$5,$5)`,
      [a, id, provider, body(provider, at, asked), at],
    )
    return id
  }
  const body = (model: string, observedAt: number, prompt = question.id) => ({
    kind: 'answer' as const,
    prompt,
    model,
    observedAt,
    response: 'Foundry und Rivale vergleichen Seiten.',
    citations: ['https://garten.example/a', 'https://shop.rivale.de/b'],
    sources: ['https://garten.example/a', 'https://dritte.de/c'],
    followUps: [],
  })
  const answers: string[] = []

  await suite.test('the origin comes from the run, never from a guess', async () => {
    for (const provider of ['openai', 'local', 'google_ai_overview', 'google_ai_mode'])
      answers.push(await deliver(provider))
    const imported = await save(body('gpt', Date.now()))
    answers.push(imported.id)
    const found = await rows(
      'SELECT provider,origin,question,run FROM data.visibility_answer WHERE workspace_id=$1 ORDER BY array_position($2::uuid[],answer)',
      [a, answers],
    )
    assert.deepEqual(found, [
      { provider: 'openai', origin: 'api', question: text, run: null },
      { provider: 'local', origin: 'api', question: text, run: null },
      { provider: 'google_ai_overview', origin: 'search', question: text, run: null },
      { provider: 'google_ai_mode', origin: 'search', question: text, run: null },
      { provider: null, origin: 'unknown', question: null, run: null },
    ])
  })

  await suite.test('a question that changed while it was asked is not named', async () => {
    const other = await save({
      kind: 'prompt',
      text: 'Alter Text?',
      brand: 'Foundry',
      market: 'DE',
      language: 'de',
      tracked: false,
    })
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,maximum_cents,started_at)
       VALUES ($1,$2,$3,gen_random_uuid(),$4,repeat('a',64),'openai',repeat('b',64),'openai',0,$5)`,
      [id, a, other.id, owner.subject, Date.now()],
    )
    await t.admin.query(
      `UPDATE data.document SET body=body||'{"text":"Neuer Text?"}' WHERE workspace_id=$1 AND id=$2`,
      [a, other.id],
    )
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES ($1,$2,'answer','openai',$3,repeat('a',64),1,1)`,
      [a, id, body('openai', Date.now(), other.id)],
    )
    assert.deepEqual(await rows('SELECT question FROM data.visibility_answer WHERE answer=$1', [id]), [
      { question: null },
    ])
    await t.admin.query('DELETE FROM data.document WHERE workspace_id=$1 AND id=$2', [a, id])
  })

  const counted = () =>
    rows(
      `SELECT answer,mentioned,cited,rule,
        (SELECT jsonb_agg(jsonb_build_array(c.page,c.domain,c.kind) ORDER BY c.place) FROM data.visibility_citation c WHERE c.answer=v.answer) AS links,
        (SELECT jsonb_agg(jsonb_build_array(m.domain,m.own,m.named,m.cited) ORDER BY m.own DESC,m.domain) FROM data.visibility_mention m WHERE m.answer=v.answer) AS brands
       FROM data.visibility_answer v WHERE workspace_id=$1 ORDER BY array_position($2::uuid[],answer)`,
      [a, answers],
    )

  await suite.test('counting twice gives the same rows', async () => {
    assert.ok((await counted()).every((row) => row.rule === 0 && row.mentioned === null))
    await countAnswers(t.app, signal)
    const first = await counted()
    assert.equal(first.length, 5)
    const pending = await rows(
      `SELECT c.answer FROM data.answer_lab_check c JOIN data.visibility_answer a USING(workspace_id,answer)
      WHERE c.workspace_id=$1 AND c.dirty AND c.version=a.version AND c.answer=ANY($2::uuid[])`,
      [a, answers],
    )
    assert.equal(pending.length, 5)
    for (const row of first)
      assert.partialDeepStrictEqual(row, {
        mentioned: true,
        cited: true,
        rule: answerRule,
        links: [
          ['garten.example/a', 'garten.example', 'cited'],
          ['shop.rivale.de/b', 'rivale.de', 'cited'],
          ['dritte.de/c', 'dritte.de', 'read'],
        ],
        brands: [['garten.example', true, true, true]],
      })
    await countAnswers(t.app, signal)
    assert.deepEqual(await counted(), first)
  })

  const rival = { kind: 'competitor' as const, domain: 'rivale.de', note: null }
  await suite.test('a new or renamed competitor counts stored answers again', async () => {
    const saved = await save({ ...rival, market: 'DE' })
    // Saving only leaves a note. The answers keep their figures until they are counted again.
    const notes = () => rows('SELECT reached FROM data.visibility_recount WHERE workspace_id=$1', [a])
    assert.ok((await counted()).every((row) => row.rule === answerRule && row.mentioned === true))
    assert.deepEqual(await notes(), [{ reached: null }])
    // One statement resets a limited number of answers and goes on behind them.
    const open = async () => (await counted()).filter((row) => row.rule === 0).length
    assert.equal(await t.app.entry((tx) => visibilityEvidence.reset(tx, 2)), true)
    assert.equal(await open(), 2)
    assert.equal((await notes()).length, 1)
    await countAnswers(t.app, signal)
    assert.deepEqual([await open(), await notes()], [0, []])
    assert.deepEqual((await counted())[0]?.brands, [
      ['garten.example', true, true, true],
      ['rivale.de', false, false, true],
    ])
    await save(
      { ...rival, market: 'DE', brand: 'Rivale' },
      { id: DocumentId.parse(saved.id), version: saved.version },
    )
    await countAnswers(t.app, signal)
    assert.deepEqual((await counted())[0]?.brands, [
      ['garten.example', true, true, true],
      ['rivale.de', false, true, true],
    ])
    // The same competitor for a further market changes nothing.
    await save({ ...rival, market: 'AT', brand: 'Rivale' })
    assert.ok((await counted()).every((row) => row.rule === answerRule))
  })

  await suite.test('a count from before a change is not stored', async () => {
    await t.admin.query('UPDATE data.visibility_answer SET rule=0,counted_at=NULL,version=version+1')
    const [site] = await t.app.entry((tx) => visibilityEvidence.uncounted(tx, answerRule, 1))
    assert.equal(site?.answers.length, 1)
    const { id, version } = site.answers[0]!
    const stale = { id, version, unreadable: true as const }
    await t.admin.query('UPDATE data.visibility_answer SET version=version+1 WHERE answer=$1', [id])
    const stored = (item: visibilityEvidence.Count) =>
      t.app.entry((tx) => visibilityEvidence.record(tx, a, answerRule, [item]))
    assert.equal(await stored(stale), 0)
    // The answer of one website cannot be counted for another one.
    assert.equal(
      await t.app.entry((tx) =>
        visibilityEvidence.record(tx, b, answerRule, [{ ...stale, version: version + 1 }]),
      ),
      0,
    )
    await countAnswers(t.app, signal)
    assert.ok((await counted()).every((row) => row.rule === answerRule))
  })

  await suite.test('one answer that cannot be stored holds back no other website', async () => {
    const long = await save({
      ...body('gpt', Date.now()),
      citations: ['https://garten.example/' + '漢'.repeat(1000)],
    })
    const asked = await storeDocument(t.app, owner, b, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'B', market: 'DE', language: 'de', tracked: true },
    })
    const other = await storeDocument(t.app, owner, b, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: 'gpt',
      body: body('gpt', Date.now(), asked.id),
    })
    const both = () =>
      rows(
        `SELECT v.answer,v.rule,(SELECT count(*)::int FROM data.visibility_citation c WHERE c.answer=v.answer) AS links
         FROM data.visibility_answer v WHERE v.answer=ANY($1::uuid[]) ORDER BY array_position($1::uuid[],v.answer)`,
        [[long.id, other.id]],
      )
    await countAnswers(t.app, signal)
    // Three different pages each, cited or read.
    assert.deepEqual(await both(), [
      { answer: long.id, rule: answerRule, links: 3 },
      { answer: other.id, rule: answerRule, links: 3 },
    ])
    // A rule of the table that nobody thought of: the answer is marked, the other one is counted.
    await t.admin.query(
      `UPDATE data.visibility_answer SET rule=0,counted_at=NULL,version=version+1 WHERE answer=ANY($1::uuid[])`,
      [[long.id, other.id]],
    )
    await t.admin.query(
      'ALTER TABLE data.visibility_citation ADD CONSTRAINT test_short CHECK (length(url)<5000) NOT VALID',
    )
    await countAnswers(t.app, signal)
    assert.deepEqual(await both(), [
      { answer: long.id, rule: answerRule, links: 0 },
      { answer: other.id, rule: answerRule, links: 3 },
    ])
    await t.admin.query('ALTER TABLE data.visibility_citation DROP CONSTRAINT test_short')
    await t.admin.query('DELETE FROM data.document WHERE id=ANY($1::uuid[])', [
      [long.id, other.id, asked.id],
    ])
  })

  await suite.test('a website that closes takes no more rows', async () => {
    const id = await deliver('openai')
    await t.admin.query(
      'CREATE OR REPLACE FUNCTION jobs.visibility_site_open(w uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$',
    )
    await countAnswers(t.app, signal)
    const record = await t.app.entry((tx) =>
      visibilityEvidence.record(tx, a, answerRule, [
        { id: DocumentId.parse(id), version: 0, unreadable: true },
      ]),
    )
    assert.equal(record, 0)
    assert.deepEqual(await rows('SELECT rule FROM data.visibility_answer WHERE answer=$1', [id]), [
      { rule: 0 },
    ])
    await t.admin.query(
      'CREATE OR REPLACE FUNCTION jobs.visibility_site_open(w uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT EXISTS(SELECT FROM app.workspace WHERE id=w) $$',
    )
    await countAnswers(t.app, signal)
  })

  await suite.test('other brands need the module of the competitors', async () => {
    const domains = (site: WorkspaceId) =>
      moduleQuery('visibility', t.app, owner, site, z.array(z.string()), async (tx) => {
        const found = await tx.execute<{ domain: string }>(
          sql`SELECT DISTINCT domain FROM data.visibility_mention ORDER BY domain`,
        )
        return found.rows.map((row) => row.domain)
      })
    assert.deepEqual(await domains(a), ['garten.example', 'rivale.de'])
    assert.deepEqual(await domains(b), [])
    await t.admin.query("UPDATE app.organization SET disabled_modules='{competition}' WHERE id=$1", [
      org,
    ])
    assert.deepEqual(await domains(a), ['garten.example'])
    await t.admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
  })

  await suite.test('without a selected website nothing is readable', async () => {
    for (const table of ['visibility_answer', 'visibility_citation', 'visibility_mention']) {
      const found = await t.app.entry((tx) =>
        tx.execute(sql`SELECT workspace_id FROM ${sql.identifier('data')}.${sql.identifier(table)}`),
      )
      assert.equal(found.rows.length, 0, table)
    }
    await assert.rejects(
      t.app.entry((tx) => tx.execute(sql`SELECT version FROM data.visibility_answer`)),
    )
    await assert.rejects(t.app.read(owner, (tx) => visibilityEvidence.uncounted(tx, answerRule, 1)))
    const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
    try {
      await assert.rejects(
        worker.process((tx) => tx.execute(sql`SELECT answer FROM data.visibility_answer`)),
      )
    } finally {
      await worker.close()
    }
  })

  await suite.test('erasing an answer erases its rows', async () => {
    const id = answers[0]!
    await t.admin.query('DELETE FROM data.document WHERE workspace_id=$1 AND id=$2', [a, id])
    for (const table of [
      'visibility_answer',
      'visibility_citation',
      'visibility_mention',
      'answer_lab_check',
    ])
      assert.deepEqual(await rows(`SELECT answer FROM data.${table} WHERE answer=$1`, [id]), [], table)
  })
})

// The server counts in the background. Nobody changed the website, so nothing a person has open ends.
await test('counting between two pages of the order list keeps the list valid', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const visibility = visibilityRows(t)
  const question = await visibility.question(a, text)
  await visibility.competitor(a, 'rivale.de', 'Rivale')
  await visibility.answer(a, question, 'openai', Date.now() - 1000, { response: 'GartenHaus.' })
  for (let i = 0; i < jobsPerPage + 1; i++) await startAudit(t.app, owner, b, randomUUID(), standard)
  const state = async () => {
    const { rows } = await t.admin.query<{ revision: string; waiting: number }>(
      `SELECT revision::text,(SELECT count(*)::integer FROM data.visibility_answer v
        WHERE v.workspace_id=w.id AND v.counted_at IS NULL) AS waiting FROM app.workspace w WHERE w.id=$1`,
      [a],
    )
    return rows[0]
  }
  const before = await state()
  assert.equal(before?.waiting, 1)
  const { view } = await dashboard(t.app, owner)
  assert.ok(view)
  const first = await ordersPage(t.app, owner, { view })
  assert.ok(first.next)
  await visibility.count()
  assert.deepEqual(await state(), { ...before, waiting: 0 })
  const second = await ordersPage(t.app, owner, { view, cursor: first.next })
  assert.equal(first.rows.length + second.rows.length, first.total)
  assert.ok(second.previous)
  assert.deepEqual(await ordersPage(t.app, owner, { view, cursor: second.previous }), first)
})

await test('lab requests, leases and content are scoped and deliveries are single use', async () => {
  await using t = await setup()
  const { owner, a, b, org, foreignOrg } = t.fixture
  const input = {
    request: randomUUID(),
    question: { text },
    own: { kind: 'draft' as const, text: 'Only this website.' },
  }
  const start = (question = text) =>
    moduleCommand('visibility', t.app, owner, a, (tx, s, q) =>
      answerLab.start(tx, s, q, { ...input, question: { text: question } }),
    )
  const [first, second] = await Promise.all([start(), start()])
  assert.equal(first.id, second.id)
  assert.equal(first.state, 'queued')
  assert.equal(first.chargedCents, null)
  assert.deepEqual(first.trials, [])
  assert.equal(first.checks[0]?.result.verdict, 'tooFew')
  assert.ok(!JSON.stringify(first).includes(input.own.text))
  assert.ok(!('request_hash' in first || 'actor' in first))
  await assert.rejects(start('Something else?'), { code: 'conflict' })
  const { id } = first
  const denied = await moduleCommand('visibility', t.app, owner, b, (tx, s) =>
    answerLab.read(tx, s, { id }),
  )
  assert.equal(denied, null)
  const { rows } = await t.admin.query<{ job: unknown }>(
    'SELECT jobs.answer_lab_delivery(j) AS job FROM jobs.answer_lab j WHERE j.run_id=$1',
    [id],
  )
  assert.equal(rows.length, 1)
  const job = LabDelivery.parse(rows[0]?.job)
  assert.equal(job.org, org)
  const worker = await t.worker()
  try {
    assert.equal(await answerLab.claim(worker, { ...job, org: foreignOrg }), null)
    assert.equal(await answerLab.claim(worker, { ...job, site: b }), null)
    assert.equal(await answerLab.claim(worker, { ...job, id: randomUUID() }), null)
    const lease = await answerLab.claim(worker, job)
    assert.ok(lease)
    assert.equal(await answerLab.claim(worker, job), null)
    assert.equal(await answerLab.allowed(worker, { ...lease, generation: randomUUID() }, false), false)
    const basis = await answerLab.basis(worker, lease)
    assert.equal(basis.pages[0]?.text, input.own.text)
    await moduleCommand('visibility', t.app, owner, a, (tx, s) => answerLab.stop(tx, s, { id }))
    assert.equal(await answerLab.allowed(worker, lease, false), false)
    await answerLab.sweep(t.app)
    assert.equal(await answerLab.claim(worker, job), null)
    const stopped = await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
      answerLab.read(tx, s, { number: first.number }),
    )
    assert.equal(stopped?.state, 'stopped')
    await moduleCommand('visibility', t.app, owner, a, (tx, s) => answerLab.remove(tx, s, { id }))
    assert.equal(
      await moduleCommand('visibility', t.app, owner, a, (tx, s) => answerLab.read(tx, s, { id })),
      null,
    )
  } finally {
    await worker.close()
  }
})

await test('a late direct receipt after stop settles once, without another dispatch', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const run = await moduleCommand('visibility', t.app, owner, a, (tx, s, q) =>
    answerLab.start(tx, s, q, { request: randomUUID(), question: { text } }),
  )
  const operationId = randomUUID()
  const now = Date.now()
  const plan = {
    id: run.id,
    revision: run.revision,
    channel: 'selfhost' as const,
    rate: '0.9',
    maximumCents: 10,
    purpose: 'rewrite' as const,
    count: 1,
    digest: 'same',
    priceHash: 'fixed',
    price: labPrice('chosen'),
    model: 'chosen',
    expiresAt: now + 60000,
  }
  // Simulate the durable state after a missing reply, including the original account hold.
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  const jobs = await t.admin.query<{ id: string }>(
    `UPDATE jobs.answer_lab SET state='unknown',purpose='rewrite',stop=false,
    reason='unknown_receipt',generation=gen_random_uuid(),lease_until=$2,order_id=id,
    plan=$3::jsonb WHERE run_id=$1 RETURNING id`,
    [run.id, now, JSON.stringify(plan)],
  )
  const order = jobs.rows[0]!.id
  await t.admin.query(
    `INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
    VALUES($1,'openrouter',10,$2)`,
    [order, now],
  )
  await t.admin.query(
    `INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,created_at,maximum_cents)
    SELECT id,workspace_id,organization_id,customer_id,actor,false,'answer_lab',created_at,10 FROM jobs.answer_lab WHERE id=$1`,
    [order],
  )
  await t.admin.query(
    `INSERT INTO jobs.answer_lab_part(workspace_id,organization_id,job_id,part,operation_id,state,sent_at,unbilled)
    SELECT workspace_id,organization_id,id,1,$2,'unknown',$3,false FROM jobs.answer_lab WHERE id=$1`,
    [order, operationId, now],
  )
  const repeat = () =>
    moduleCommand('visibility', t.app, owner, a, (tx, s, q) => answerLab.admit(tx, s, q, order, plan))
  const confirmations = await Promise.all([repeat(), repeat()])
  assert.deepEqual(
    confirmations.map((row) => row.orderId),
    [order, order],
  )
  assert.equal(
    (await t.admin.query('SELECT FROM jobs.answer_lab_part WHERE job_id=$1', [order])).rowCount,
    1,
  )
  await moduleCommand('visibility', t.app, owner, a, (tx, s) => answerLab.stop(tx, s, { id: run.id }))
  const prior = await answerLab.receipt(t.app, order)
  assert.ok(prior)
  assert.equal(prior.operationId, operationId)
  assert.equal(await answerLab.allowed(t.app, prior.lease, true), false)
  const finish = (op: string, usd: string) =>
    answerLab.finish(
      t.app,
      prior.lease,
      { part: 1, reason: 'invalid_response', sentences: [] },
      { operationId: op, receiptId: 'invoice-1', usd, confirmedUnbilled: false },
    )
  await finish(randomUUID(), '0.02')
  assert.deepEqual(await answerLab.receipt(t.app, order), prior)
  await Promise.all([finish(operationId, '0.035'), finish(operationId, '0.035')])
  await finish(operationId, '0.01')
  assert.equal(await answerLab.receipt(t.app, order), null)
  const paid = await t.admin.query(
    `SELECT b.charged_cents,u.cost_cents,p.result,p.state FROM jobs.company_brief b
    JOIN app.provider_usage u ON u.id=b.id JOIN jobs.answer_lab_part p ON p.job_id=b.id WHERE b.id=$1`,
    [order],
  )
  assert.deepEqual(paid.rows, [{ charged_cents: 4, cost_cents: 4, result: null, state: 'finished' }])
})
