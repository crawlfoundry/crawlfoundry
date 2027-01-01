// Archive, trash and deletion of websites, customers, organizations and accounts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy, startAudit } from '@crawlfoundry/core'
import { ComparisonJob, comparisonOutput } from '@crawlfoundry/contracts/content-comparison'
import { contentComparison, trash } from '@crawlfoundry/database'
import { moduleCommand, moduleQuery } from '../../packages/core/src/modules.ts'
import { setup, standard, type TestSystem } from '../setup.ts'
import {
  blocks,
  broken,
  call,
  change,
  due,
  erase,
  fill,
  gaps,
  hash,
  none,
  operator,
  quoted,
  resting,
  snapshot,
  switchOn,
  traces,
  visible,
} from './closure-fixture.ts'

await test('every table has a rule and a new one without a rule is reported', async () => {
  await using t = await setup()
  assert.deepEqual(await gaps(t), none)
  await t.admin.query('CREATE TABLE data.brandneu(id uuid PRIMARY KEY,workspace_id uuid)')
  assert.deepEqual(await gaps(t), { ...none, missing: ['data.brandneu'] })
})

await test('every rule is a valid statement and reads only its own website', async () => {
  await using t = await setup()
  assert.deepEqual(await broken(t), [])
  const rules = await t.admin.query<{ relation: string }>(`SELECT relation FROM app.erasure_rule
    WHERE relation IN ('jobs.answer_lab_part','jobs.answer_lab','data.answer_lab_text','data.answer_lab_check','data.answer_lab',
      'jobs.plan_text','jobs.person_order','jobs.content_comparison_part','jobs.content_comparison_page',
      'data.content_comparison','jobs.comparison_purchase')
      AND mode='erase' AND site='workspace_id=$1' AND organization='organization_id=$1' ORDER BY position`)
  assert.deepEqual(
    rules.rows.map((r) => r.relation),
    [
      'jobs.answer_lab_part',
      'jobs.answer_lab',
      'data.answer_lab_text',
      'data.answer_lab_check',
      'data.answer_lab',
      'jobs.plan_text',
      'jobs.person_order',
      'jobs.content_comparison_part',
      'jobs.content_comparison_page',
      'data.content_comparison',
      'jobs.comparison_purchase',
    ],
  )
})

await test('comparison admission, queue generations and closure stay with the original website', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other, c, foreignOrg, org } = t.fixture
  const input: contentComparison.Admission = {
    request: randomUUID(),
    previewId: randomUUID(),
    maximumCents: 0,
    method: 'words',
    action: {
      action: 'start',
      phrase: 'Preis',
      market: 'DE',
      language: 'de',
      device: 'mobile',
      assistants: [],
      location: null,
      ownChoice: null,
    },
    parts: [
      {
        operationId: randomUUID(),
        kind: 'serp',
        provider: null,
        state: 'skipped',
        reason: 'no_results',
        orderRef: null,
        sourceId: null,
        sourceVersion: null,
      },
    ],
  }
  const start = (actor: typeof owner, admission = input) =>
    moduleCommand('content', t.app, actor, a, (tx, s, queue) =>
      contentComparison.admit(tx, s, queue, admission),
    )
  await assert.rejects(start(reader))
  const { id } = await start(owner)
  assert.deepEqual(await start(owner), { id, created: false })
  const read = (actor: typeof owner, site: typeof a) =>
    moduleQuery('content', t.app, actor, site, comparisonOutput.read, (tx, s) =>
      contentComparison.read(tx, s, 'read', { id }),
    )
  const view = await read(owner, a)
  assert.equal(view.number, 1)
  assert.equal('buyerHash' in view, false)
  assert.equal('orderRef' in view.parts[0]!, false)
  await assert.rejects(read(owner, b))
  await assert.rejects(read(other, c))
  await assert.rejects(
    moduleCommand('content', t.app, owner, b, (tx, s) =>
      contentComparison.change(tx, s, 'stop', { id }),
    ),
  )
  const parked = await start(owner, {
    ...input,
    request: randomUUID(),
    previewId: randomUUID(),
    parts: input.parts.map((p) => ({ ...p, operationId: randomUUID() })),
  })
  await moduleCommand('content', t.app, owner, a, (tx, s) =>
    contentComparison.change(tx, s, 'remove', { id: parked.id }),
  )
  const archived = await moduleQuery('content', t.app, owner, a, comparisonOutput.list, (tx, s) =>
    contentComparison.forExport(tx, s, 'list', { page: 1 }),
  )
  assert.deepEqual(
    archived.rows.map((r) => r.id),
    [id],
  )
  const entry = await t.admin.query<{ id: string }>(
    "SELECT id FROM app.trash_entry WHERE workspace_id=$1 AND kind='content.comparison' AND item=$2",
    [a, parked.id],
  )
  await moduleCommand('content', t.app, owner, a, (tx, s) => trash.restore(tx, s, entry.rows[0]!.id))
  const restored = await moduleQuery('content', t.app, owner, a, comparisonOutput.read, (tx, s) =>
    contentComparison.read(tx, s, 'read', { id: parked.id }),
  )
  assert.equal(restored.state, 'stopped')
  const { rows } = await t.admin.query<{ job: unknown }>(
    `SELECT jobs.comparison_job(r) AS job
    FROM data.content_comparison r WHERE r.workspace_id=$1 AND r.id=$2`,
    [a, id],
  )
  const job = ComparisonJob.parse(rows[0]!.job)
  const worker = await t.worker()
  try {
    for (const wrong of [
      { workspaceId: b },
      { organizationId: foreignOrg },
      { generation: randomUUID() },
    ]) {
      assert.equal(await contentComparison.step(worker, { ...job, ...wrong }, 'claim', {}), null)
    }
    assert.equal((await contentComparison.step(worker, job, 'claim', {}))?.run.id, id)
    await change(t, owner, org, { kind: 'site', target: a, action: 'archive' })
    assert.equal(await contentComparison.step(worker, job, 'next', { state: 'asking' }), null)
    assert.equal((await read(owner, a)).state, 'stopped')
  } finally {
    await worker.close()
  }
})

await test('an archived website is readable but closed, a scheduled one is gone', async () => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  await t.admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    t.epoch,
    policy,
  ])
  const seen = async () =>
    (
      await t.admin.query<{ site: string; writable: boolean }>(
        'SELECT * FROM app.authority($1,NULL) AS x(site,org,customer,domain,organization,stamp,writable)',
        [owner.subject],
      )
    ).rows
      .map((r) => [r.site, r.writable])
      .sort()
  const id = await due(t, 'site', a, org, owner.subject)
  assert.deepEqual(await seen(), [[b, true]])
  await t.admin.query("UPDATE app.closure SET state='archived',due_at=NULL WHERE id=$1", [id])
  assert.deepEqual(
    await seen(),
    [
      [a, false],
      [b, true],
    ].sort(),
  )
  await t.admin.query('DELETE FROM app.closure WHERE id=$1', [id])
  assert.deepEqual(
    await seen(),
    [
      [a, true],
      [b, true],
    ].sort(),
  )
})

await test('an archived organization closes its websites and its own data, not the neighbour', async () => {
  await using t = await setup()
  const { org, foreignOrg, owner, other } = t.fixture
  await t.admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    t.epoch,
    policy,
  ])
  const id = await due(t, 'organization', org, org, owner.subject)
  await t.admin.query("UPDATE app.closure SET state='archived',due_at=NULL WHERE id=$1", [id])
  const states = await t.admin.query(
    'SELECT app.organization_closure($1) AS own,app.organization_closure($2) AS neighbour',
    [org, foreignOrg],
  )
  assert.deepEqual(states.rows, [{ own: 'archived', neighbour: null }])
  const open = async (who: string) =>
    (
      await t.admin.query<{ writable: boolean }>(
        'SELECT writable FROM app.authority($1,NULL) AS x(site,org,customer,domain,organization,stamp,writable)',
        [who],
      )
    ).rows.map((r) => r.writable)
  assert.deepEqual(await open(owner.subject), [false, false])
  assert.deepEqual(await open(other.subject), [true])
})

async function seedReportQuestion(t: TestSystem) {
  const { a, org, reader } = t.fixture
  const report = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
      VALUES($1,$2,'report','Bericht',$3,$4,1,1)`,
    [
      a,
      report,
      {
        kind: 'report',
        language: 'de',
        period: { from: '2026-11-01', to: '2026-11-30' },
        sections: [{ chapter: 'audit', heading: 'Ergebnis', text: 'Stabil' }],
      },
      hash,
    ],
  )
  await t.admin.query(
    `INSERT INTO app.report_answer(organization_id,workspace_id,document_id,revision,release_key,user_id,kind,slot,question,at)
      VALUES($1,$2,$3,0,$4,$5,'question',1,'KANARIENVOGEL?',1)`,
    [org, a, report, hash, reader.subject],
  )
}

await test('erasing one website leaves nothing of it and nothing else changes', async () => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  await fill(t)
  assert.ok((await traces(t, ['KANARIENVOGEL', 'garten.example'])).length > 3)
  await seedReportQuestion(t)
  const other = await snapshot(t, b)
  const id = await due(t, 'site', a, org, owner.subject)
  // Small batches and an interruption in the middle of a step.
  await erase(t, id, 1, 5)
  await t.admin.query('BEGIN')
  await t.admin.query('SELECT app.erase_step($1,1)', [id])
  await t.admin.query('ROLLBACK')
  const result = await erase(t, id, 2)
  assert.equal(result.state, 'erased')
  assert.deepEqual(await traces(t, ['KANARIENVOGEL', 'garten.example']), [])
  assert.deepEqual(await snapshot(t, b), other)
  // Only tables entered as receipts remain.
  const kept = (
    await t.admin.query<{ relation: string }>("SELECT relation FROM app.erasure_rule WHERE mode='keep'")
  ).rows.map((r) => r.relation)
  const rest = (await traces(t, [a])).map((x) => x.split(' ')[0]!).filter((x) => x !== 'app.closure')
  assert.deepEqual(
    rest.filter((x) => !kept.includes(x)),
    [],
  )
  assert.equal(
    (
      await t.admin.query(
        "SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to('site:'||$1::text,'UTF8')),'hex')",
        [a],
      )
    ).rowCount,
    1,
  )
})

await test('open work, a transfer and a paid balance hold the deletion', async () => {
  await using t = await setup({ price: 100 })
  const { a, org, foreignOrg, owner } = t.fixture
  await startAudit(t.app, owner, a, randomUUID(), standard, { maximum: 100, priceVersion: 1 })
  const site = await due(t, 'site', a, org, owner.subject)
  assert.partialDeepStrictEqual(await erase(t, site), {
    state: 'blocked',
    blocks: ['jobs', 'purchases'],
  })
  const team = await due(t, 'organization', foreignOrg, foreignOrg, t.fixture.other.subject)
  assert.partialDeepStrictEqual(await erase(t, team), { state: 'blocked', blocks: ['balance'] })
  assert.ok((await traces(t, ['garten.example'])).length > 0)
})

await test('a whole organization goes after its websites and leaves the neighbour alone', async () => {
  await using t = await setup()
  const { c, org, foreignOrg, owner } = t.fixture
  await fill(t)
  const other = await snapshot(t, c)
  const team = await due(t, 'organization', org, org, owner.subject)
  // The first step enters the websites itself, the worker takes them first.
  assert.equal((await erase(t, team)).state, 'children')
  const sites = (
    await t.admin.query<{ id: string }>('SELECT id FROM app.closure WHERE parent=$1 ORDER BY id', [team])
  ).rows.map((x) => x.id)
  assert.equal(sites.length, 2)
  for (const id of sites) assert.equal((await erase(t, id)).state, 'erased')
  assert.equal((await erase(t, team)).state, 'erased')
  assert.deepEqual(
    await traces(t, ['KANARIENVOGEL', 'BLAUMEISE', 'garten.example', 'radhaus.example', 'Studio Nord']),
    [],
  )
  assert.deepEqual(await snapshot(t, c), other)
  assert.equal(
    (await t.admin.query('SELECT FROM app.membership WHERE organization_id=$1', [foreignOrg])).rowCount,
    1,
  )
  assert.equal(
    (await t.admin.query('SELECT FROM app.membership WHERE organization_id=$1', [org])).rowCount,
    0,
  )
})

await test('a restored backup never erases on an old decision', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const id = await due(t, 'site', a, org, owner.subject)
  await t.admin.query('UPDATE app.closure SET epoch=$2 WHERE id=$1', [id, randomUUID()])
  assert.equal((await erase(t, id)).state, 'scheduled')
  const { rows } = await t.admin.query<{ due_at: string }>(
    'SELECT due_at FROM app.closure WHERE id=$1',
    [id],
  )
  assert.ok(Number(rows[0]!.due_at) > Date.now() + 29 * 86_400_000)
})

await test('archive, trash and restore through the commands, and who may use them', async () => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, owner, editor, reader, other } = t.fixture
  const site = { kind: 'site', target: a }
  for (const who of [reader, editor])
    await assert.rejects(change(t, who, org, { ...site, action: 'delete', confirm: 'garten.example' }))
  await assert.rejects(change(t, reader, org, { ...site, action: 'archive' }))
  // Another organization: neither its owner about ours nor ours about its website.
  await assert.rejects(change(t, other, org, { ...site, action: 'archive' }))
  assert.deepEqual(await change(t, other, foreignOrg, { ...site, action: 'archive' }), {
    error: 'not_found',
  })
  assert.deepEqual(await change(t, owner, org, { kind: 'site', target: c, action: 'archive' }), {
    error: 'not_found',
  })

  assert.partialDeepStrictEqual(await change(t, owner, org, { ...site, action: 'archive' }), {
    action: 'archive',
    dueAt: null,
  })
  assert.deepEqual(
    (await visible(t, owner)).sort(),
    [
      [a, false],
      [b, true],
    ].sort(),
  )
  await assert.rejects(startAudit(t.app, owner, a, randomUUID(), standard))
  const listed = async (who: typeof owner) => {
    const items: unknown = await call(t, who, `app.closures(${quoted(org)})`)
    return items as { id: string; state: string; canRestore: boolean; canErase: boolean }[]
  }
  assert.partialDeepStrictEqual(await listed(owner), [
    { id: a, state: 'archived', canRestore: true, canErase: true },
  ])
  // Whoever may read the website also finds it in the archive, but without buttons.
  for (const who of [reader, editor]) {
    const reads = (await visible(t, who)).some(([site]) => site === a)
    assert.deepEqual(
      (await listed(who)).map((x) => [x.id, x.canRestore, x.canErase]),
      reads ? [[a, false, false]] : [],
    )
  }
  assert.deepEqual(await change(t, owner, org, { ...site, action: 'delete', confirm: 'falsch' }), {
    error: 'confirm',
  })
  assert.partialDeepStrictEqual(
    await change(t, owner, org, { ...site, action: 'delete', confirm: 'garten.example' }),
    { action: 'delete' },
  )
  assert.deepEqual(await visible(t, owner), [[b, true]])
  for (const who of [other, reader, editor])
    assert.deepEqual(await listed(who), [], 'only who may delete sees the trash')
  await change(t, owner, org, { ...site, action: 'restore' })
  assert.deepEqual(
    (await visible(t, owner)).sort(),
    [
      [a, true],
      [b, true],
    ].sort(),
  )
})

await test('a customer takes its websites along only when asked, and a closed domain is offered again', async () => {
  await using t = await setup()
  const { a, b, org, owner, customerA } = t.fixture
  await t.admin.query("UPDATE app.customer SET name='Kunde Nord' WHERE id=$1", [customerA])
  const cmd = { kind: 'customer', target: customerA, action: 'delete', confirm: 'Kunde Nord' }
  assert.deepEqual(await change(t, owner, org, cmd), { error: 'sites' })
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...cmd, withSites: true }), {
    action: 'delete',
  })
  assert.deepEqual(await visible(t, owner), [[b, true]])
  // The website is restored with its customer, not alone.
  assert.deepEqual(await change(t, owner, org, { kind: 'site', target: a, action: 'restore' }), {
    error: 'closed',
  })
  const { rows } = await t.admin.query<{ stamp: string; revision: number }>(
    'SELECT app.org_stamp(m) AS stamp,o.revision FROM app.membership m JOIN app.organization o ON o.id=m.organization_id WHERE m.user_id=$1',
    [owner.subject],
  )
  const again = quoted({ action: 'addSite', domain: 'garten.example', confirmed: true })
  const answer = await call(
    t,
    owner,
    `app.organization_command(${quoted(org)},${quoted(rows[0]!.stamp)},${rows[0]!.revision},${again}::jsonb)`,
  )
  assert.deepEqual(answer, { error: 'closed', workspaceId: a })
})

await test('closing cancels unsent work and pauses every schedule', async () => {
  await using t = await setup({ price: 100 })
  const { a, org, owner } = t.fixture
  await startAudit(t.app, owner, a, randomUUID(), standard, { maximum: 100, priceVersion: 1 })
  await change(t, owner, org, { kind: 'site', target: a, action: 'archive' })
  const { rows } = await t.admin.query('SELECT status FROM jobs.operation WHERE workspace_id=$1', [a])
  assert.deepEqual(rows, [{ status: 'cancelled' }])
  assert.deepEqual(
    (await t.admin.query('SELECT reserved FROM billing.wallet WHERE organization_id=$1', [org])).rows,
    [{ reserved: 0 }],
  )
})

await test('an organization in the trash is gone, waits for its paid balance and obeys the operator', async () => {
  await using t = await setup({ price: 100, passwordHash: hash })
  const { org, owner, editor } = t.fixture
  await operator(t, owner.subject)
  const target = { kind: 'organization', target: org, confirm: 'Studio Nord' }
  await assert.rejects(change(t, editor, org, { ...target, action: 'delete' }, hash))
  assert.deepEqual(await change(t, owner, org, { ...target, action: 'delete' }, 'b'.repeat(64)), {
    error: 'password',
  })
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...target, action: 'delete' }, hash), {
    action: 'delete',
  })
  assert.equal(await call(t, owner, `app.org_info(${quoted(org)})`), null)
  assert.deepEqual(await visible(t, owner), [])
  assert.partialDeepStrictEqual(await call(t, owner, 'app.own_closures()'), {
    accountDueAt: null,
    organizations: [{ id: org }],
  })
  await switchOn(t)
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...target, action: 'purge' }, hash), {
    action: 'purge',
  })
  const id = (
    await t.admin.query<{ id: string }>("SELECT id FROM app.closure WHERE kind='organization'")
  ).rows[0]!.id
  assert.partialDeepStrictEqual(await erase(t, id), { state: 'blocked', blocks: ['balance'] })
  // Only the operator decides, and only about the exact amount.
  assert.equal(await call(t, editor, 'app.held_closures()'), null)
  await assert.rejects(call(t, editor, `app.release_closure(${quoted(id)},1000,'Verzicht')`))
  assert.equal(await call(t, owner, `app.release_closure(${quoted(id)},999,'Verzicht')`), 'conflict')
  assert.equal(await call(t, owner, `app.release_closure(${quoted(id)},1000,'Verzicht')`), 'done')
  assert.equal((await erase(t, id)).state, 'children')
})

await test('an erased website never returns to a list', async () => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  assert.equal((await erase(t, await due(t, 'site', a, org, owner.subject))).state, 'erased')
  assert.deepEqual(await visible(t, owner), [[b, true]])
  assert.deepEqual(await change(t, owner, org, { kind: 'site', target: a, action: 'restore' }), {
    error: 'not_found',
  })
})

await test('an account closes all access for the period, can stay and then goes', async () => {
  await using t = await setup({ passwordHash: hash })
  const { b, owner, reader } = t.fixture
  await operator(t, owner.subject)
  await seedReportQuestion(t)
  await t.admin.query(
    `INSERT INTO app.report_answer(organization_id,workspace_id,document_id,revision,release_key,user_id,kind,slot,at,seen)
     SELECT a.organization_id,a.workspace_id,a.document_id,a.revision,a.release_key,$1,'approve',0,1,ARRAY[m.incarnation]
     FROM app.report_answer a JOIN app.membership m ON m.organization_id=a.organization_id AND m.user_id=a.user_id
     WHERE a.user_id=$2`,
    [owner.subject, reader.subject],
  )
  const { rows } = await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
    reader.subject,
  ])
  const cmd = quoted({ action: 'delete', confirm: rows[0]!.email })
  assert.deepEqual(await call(t, owner, `app.account_closure(${cmd}::jsonb,${quoted(hash)})`), {
    error: 'operator',
  })
  assert.partialDeepStrictEqual(
    await call(t, reader, `app.account_closure(${cmd}::jsonb,${quoted(hash)})`),
    { action: 'delete' },
  )
  assert.equal(
    (await t.admin.query('SELECT FROM auth.session WHERE "userId"=$1', [reader.subject])).rowCount,
    0,
  )
  await t.admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    t.epoch,
    policy,
  ])
  assert.equal((await t.admin.query('SELECT FROM app.authority($1,NULL)', [reader.subject])).rowCount, 0)
  await switchOn(t)
  await t.admin.query("UPDATE app.closure SET due_at=1 WHERE kind='person'")
  const id = (await t.admin.query<{ id: string }>("SELECT id FROM app.closure WHERE kind='person'"))
    .rows[0]!.id
  assert.equal((await erase(t, id)).state, 'erased')
  assert.equal(
    (await t.admin.query('SELECT FROM app.report_answer WHERE user_id=$1', [reader.subject])).rowCount,
    0,
  )
  assert.deepEqual(
    (await t.admin.query('SELECT seen FROM app.report_answer WHERE user_id=$1', [owner.subject])).rows,
    [{ seen: [] }],
  )
  assert.deepEqual(
    (await traces(t, [rows[0]!.email])).filter((x) => !x.startsWith('app.closure ')),
    [],
  )
  assert.deepEqual((await visible(t, owner)).map((x) => x[0]).includes(b), true)
})

await test('receipts from after a backup erase again', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const { rows } = await t.admin.query<{ n: number }>(
    "SELECT app.repeat_erasures(ARRAY[encode(sha256(convert_to('site:'||$1::text,'UTF8')),'hex')]) AS n",
    [a],
  )
  assert.equal(rows[0]!.n, 1)
  assert.deepEqual(await visible(t, owner), [[b, true]])
})

await test('a report link rests in the archive, works again after it and ends in the trash', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const report = randomUUID(),
    link = 'abcdefghijkl'
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
    VALUES($1,$2,'report','Bericht',$3,$4,1,1)`,
    [
      a,
      report,
      {
        kind: 'report',
        language: 'de',
        period: { from: '2026-11-01', to: '2026-11-30' },
        sections: [{ chapter: 'audit', heading: 'Ergebnis', text: 'Stabil' }],
      },
      hash,
    ],
  )
  await t.admin.query(
    `INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,content,created_by,created_at,epoch)
    SELECT $1,d.workspace_id,d.id,$2,$3,app.report_projection(d.title,d.body)||jsonb_build_object('domain','garten.example'),'fixture',$4,$5
    FROM data.document d WHERE d.id=$6`,
    [link, org, hash, Date.now(), t.epoch, report],
  )
  const open = async () => (await call(t, owner, `app.public_report_lookup(${quoted(link)})`)) !== null
  const site = { kind: 'site', target: a }
  assert.equal(await open(), true)
  await change(t, owner, org, { ...site, action: 'archive' })
  assert.equal(await open(), false)
  await change(t, owner, org, { ...site, action: 'restore' })
  assert.equal(await open(), true)
  await change(t, owner, org, { ...site, action: 'delete', confirm: 'garten.example' })
  await change(t, owner, org, { ...site, action: 'restore' })
  assert.equal(await open(), false)
})

await test('managers archive their own target only, admins delete websites but never the organization', async () => {
  await using t = await setup({ passwordHash: hash })
  const { a, b, org, owner, editor } = t.fixture
  const site = { kind: 'site', target: a, confirm: 'garten.example' }
  const organization = { kind: 'organization', target: org, confirm: 'Studio Nord' }
  // Manages only the customer of a.
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  await assert.rejects(change(t, editor, org, { kind: 'site', target: b, action: 'archive' }))
  await assert.rejects(change(t, editor, org, { ...organization, action: 'archive' }))
  assert.partialDeepStrictEqual(await change(t, editor, org, { ...site, action: 'archive' }), {
    action: 'archive',
  })
  await assert.rejects(change(t, editor, org, { ...site, action: 'delete' }))
  assert.partialDeepStrictEqual(await change(t, editor, org, { ...site, action: 'restore' }), {
    action: 'restore',
  })
  // Only who may delete restores from the trash.
  await change(t, owner, org, { ...site, action: 'delete' })
  await assert.rejects(change(t, editor, org, { ...site, action: 'restore' }))
  await t.admin.query('DELETE FROM app.assignment WHERE user_id=$1', [editor.subject])
  await t.admin.query("UPDATE app.membership SET role='admin',scope='all' WHERE user_id=$1", [
    editor.subject,
  ])
  await change(t, editor, org, { ...site, action: 'restore' })
  assert.partialDeepStrictEqual(await change(t, editor, org, { ...site, action: 'delete' }), {
    action: 'delete',
  })
  for (const action of ['archive', 'delete'])
    await assert.rejects(change(t, editor, org, { ...organization, action }, hash))
})

await test('a changed balance voids the release, and an account can be kept', async () => {
  await using t = await setup({ price: 100, passwordHash: hash })
  const { org, owner, reader } = t.fixture
  await operator(t, owner.subject)
  await change(
    t,
    owner,
    org,
    { kind: 'organization', target: org, confirm: 'Studio Nord', action: 'delete' },
    hash,
  )
  const id = (await t.admin.query<{ id: string }>('SELECT id FROM app.closure')).rows[0]!.id
  await call(t, owner, `app.release_closure(${quoted(id)},1000,'Verzicht')`)
  const blocks = async () =>
    (await t.admin.query<{ v: string[] }>("SELECT app.closure_blocks('organization',$1) AS v", [org]))
      .rows[0]!.v
  assert.deepEqual(await blocks(), [])
  // Like a release about an amount that is no longer true.
  await t.admin.query('UPDATE app.closure SET released_cents=999 WHERE id=$1', [id])
  assert.deepEqual(await blocks(), ['balance'])

  const confirm = (
    await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [reader.subject])
  ).rows[0]!.email
  await call(
    t,
    reader,
    `app.account_closure(${quoted({ action: 'delete', confirm })}::jsonb,${quoted(hash)})`,
  )
  // Signed in again: only the one page works.
  await t.admin.query(
    `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
    VALUES($1,$2,$3,now()+interval '1 hour',now(),now())`,
    [reader.sessionId, randomUUID(), reader.subject],
  )
  await assert.rejects(visible(t, reader), { code: 'unauthorized' })
  await assert.rejects(call(t, reader, 'app.own_closures()'), { code: 'unauthorized' })
  assert.deepEqual(await resting(t, reader, `app.closures(${quoted(org)})`), [])
  assert.partialDeepStrictEqual(await resting(t, reader, 'app.own_closures()'), {
    accountClosed: true,
    accountDueAt: null,
  })
  assert.deepEqual(await resting(t, reader, `app.account_closure('{"action":"restore"}'::jsonb,NULL)`), {
    action: 'restore',
  })
  assert.deepEqual(await call(t, reader, 'app.own_closures()'), {
    accountClosed: false,
    accountDueAt: null,
    canPurge: false,
    organizations: [],
  })
})

await test('the final deletion is off: nothing goes after the period or by hand, and no date is named', async () => {
  await using t = await setup({ passwordHash: hash })
  const { a, org, owner, reader } = t.fixture
  await operator(t, owner.subject)
  await fill(t)
  const before = await snapshot(t, a)
  const site = { kind: 'site', target: a, confirm: 'garten.example' }
  assert.deepEqual(await change(t, owner, org, { ...site, action: 'delete' }), {
    action: 'delete',
    dueAt: null,
  })
  const { rows } = await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
    reader.subject,
  ])
  const confirm = quoted({ action: 'delete', confirm: rows[0]!.email })
  assert.deepEqual(await call(t, reader, `app.account_closure(${confirm}::jsonb,${quoted(hash)})`), {
    action: 'delete',
    dueAt: null,
  })
  assert.partialDeepStrictEqual(await call(t, owner, `app.closures(${quoted(org)})`), [
    { id: a, dueAt: null, canErase: true, canPurge: false },
  ])
  assert.deepEqual(await change(t, owner, org, { ...site, action: 'purge' }), { error: 'conflict' })
  // Long after the period the worker still finds nothing to do.
  await t.admin.query('UPDATE app.closure SET due_at=2')
  const worker = await t.worker()
  await using disposal = new AsyncDisposableStack()
  disposal.defer(() => worker.close())
  assert.deepEqual((await worker.process((tx) => tx.execute('SELECT app.due_closures(100)'))).rows, [])
  for (const { id } of (await t.admin.query<{ id: string }>('SELECT id FROM app.closure')).rows)
    assert.deepEqual((await t.admin.query('SELECT app.erase_step($1,100) AS v', [id])).rows, [
      { v: { state: 'scheduled' } },
    ])
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...site, action: 'restore' }), {
    action: 'restore',
  })
  // Restoring counts the website up, everything else is as it was.
  assert.deepEqual(await snapshot(t, a), before)
})

await test('an unresolved local ranking run does not hold the deletion, a running one does', async () => {
  await using t = await setup()
  const { a, org, customerA, owner } = t.fixture
  await t.admin.query(
    `INSERT INTO jobs.area_run(id,schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,slot_at,accepted_at,maximum_cents,usd,holds,state,next_check,surface)
    VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,$5,1,1,10,0,'[]','running',1,'maps')`,
    [a, org, customerA, t.epoch, hash],
  )
  assert.deepEqual(await blocks(t, 'site', a), ['purchases'])
  await t.admin.query('UPDATE jobs.area_run SET state=\'unresolved\',found=\'{"name":"KANARIENVOGEL"}\'')
  assert.deepEqual(await blocks(t, 'site', a), [])
  assert.equal((await erase(t, await due(t, 'site', a, org, owner.subject))).state, 'erased')
  assert.deepEqual((await t.admin.query('SELECT state,maximum_cents,found FROM jobs.area_run')).rows, [
    { state: 'unresolved', maximum_cents: 10, found: null },
  ])
})

await test('an organization leaves its GitHub accounts to the server, without names', async () => {
  await using t = await setup()
  const { org, foreignOrg, a, owner, other } = t.fixture
  for (const [id, team, who, state] of [
    [1, org, owner, 'ready'],
    [2, org, owner, 'gone'],
    [3, foreignOrg, other, 'ready'],
  ] as const) {
    await t.admin.query(
      `INSERT INTO app.repository_installation(installation_id,organization_id,account,kind,state,connected_by,connected_at)
      VALUES($1,$2,'kanarienvogel','organization',$3,$4,1)`,
      [id, team, state, who.subject],
    )
    await t.admin.query(
      `INSERT INTO app.repository_project(installation_id,repository_id,organization_id,owner,repo,base_branch) VALUES($1,$1,$2,'kanarienvogel','site','main')`,
      [id, team],
    )
    await t.admin.query(
      'INSERT INTO app.repository_confirmation(installation_id,repository_id,person,confirmed_at) VALUES($1,$1,$2,1)',
      [id, who.subject],
    )
  }
  await t.admin.query(
    `INSERT INTO app.repository_invite(workspace_id,organization_id,digest,epoch,issuer,issuer_stamp,expires_at) VALUES($1,$2,$3,$4,$5,'x',9999999999999)`,
    [a, org, hash, t.epoch, owner.subject],
  )
  const team = await due(t, 'organization', org, org, owner.subject)
  await erase(t, team)
  for (const { id } of (
    await t.admin.query<{ id: string }>('SELECT id FROM app.closure WHERE parent=$1', [team])
  ).rows)
    await erase(t, id)
  assert.equal((await erase(t, team)).state, 'erased')
  const rows = async (table: string) =>
    (await t.admin.query<Record<string, unknown>>(`SELECT * FROM app.${table} ORDER BY 1`)).rows
  assert.partialDeepStrictEqual(await rows('repository_installation'), [
    { installation_id: '1', state: 'ending', account: null, connected_by: null },
    { installation_id: '2', state: 'ended', account: null, connected_by: null },
    { installation_id: '3', state: 'ready', account: 'kanarienvogel' },
  ])
  assert.partialDeepStrictEqual(await rows('repository_project'), [{ installation_id: '3' }])
  assert.partialDeepStrictEqual(await rows('repository_confirmation'), [{ installation_id: '3' }])
  assert.deepEqual(await rows('repository_invite'), [])
  // The server ends exactly what is named here.
  const ending = await t.app.entry((tx) => tx.execute('SELECT app.ending_github() AS v'))
  assert.match(JSON.stringify(ending.rows), /1/)
})
