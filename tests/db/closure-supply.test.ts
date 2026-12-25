// Deletion with purchases under way: domain checks, AI answers and Connect.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setup } from '../setup.ts'
import {
  blocks,
  call,
  change,
  due,
  erase,
  hash,
  operator,
  quoted,
  switchOn,
  traces,
} from './closure-fixture.ts'

await test('a domain check under way stops, holds the website and keeps only its receipt', async () => {
  await using t = await setup()
  const { a, b, org, foreignOrg, owner, customerA } = t.fixture
  const [check, order] = [randomUUID(), randomUUID()]
  const now = Date.now()
  await t.admin.query(
    `INSERT INTO data.domain_check(id,organization_id,workspace_id,number,kind,domain,market_key,scope,actor,purchase_id,simulated,created_at)
    VALUES($1,$2,$3,1,'prompt','garten.example','DE|de','{"q":"KANARIENVOGEL"}',$4,$5,true,$6)`,
    [check, org, a, owner.subject, order, now],
  )
  await t.admin.query(
    `INSERT INTO jobs.check_order(id,organization_id,workspace_id,customer_id,check_id,epoch,actor,kind,input,payer,channel,scope_key,price_version,eur_per_usd,external_usd,external_cents,maximum_cents,simulated,state,created_at,expires_at,accepted_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'prompt','{"q":"KANARIENVOGEL"}','wallet','cloud',$8,1,1,1,100,120,true,'accepted',$9::bigint,$9::bigint+60000,$9::bigint)`,
    [order, org, a, customerA, check, t.epoch, owner.subject, hash, now],
  )
  for (const [kind, target] of [
    ['site', a],
    ['customer', customerA],
    ['organization', org],
  ] as const)
    assert.deepEqual(await blocks(t, kind, target), ['purchases'])
  for (const [kind, target] of [
    ['site', b],
    ['organization', foreignOrg],
  ] as const)
    assert.deepEqual(await blocks(t, kind, target), [])
  await change(t, owner, org, { kind: 'site', target: a, action: 'archive' })
  assert.equal(
    (await t.admin.query('SELECT FROM jobs.check_order WHERE stopped_at IS NOT NULL')).rowCount,
    1,
  )
  await t.admin.query("UPDATE jobs.check_order SET state='settled',settled_at=$1,charged_cents=90", [
    now + 1,
  ])
  assert.deepEqual(await blocks(t, 'site', a), ['purchases'], 'the check itself still runs')
  await t.admin.query("UPDATE data.domain_check SET state='cancelled',finished_at=$1", [now + 1])
  assert.deepEqual(await blocks(t, 'site', a), [])
  await t.admin.query('DELETE FROM app.closure')
  assert.equal((await erase(t, await due(t, 'site', a, org, owner.subject))).state, 'erased')
  assert.deepEqual(await traces(t, ['KANARIENVOGEL']), [])
  assert.deepEqual((await t.admin.query('SELECT charged_cents,check_id FROM jobs.check_order')).rows, [
    { charged_cents: 90, check_id: null },
  ])
})

await test('a visibility run asks nothing more, but an answer under way is awaited', async () => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  const run = randomUUID()
  const now = Date.now()
  await t.admin.query(
    `INSERT INTO jobs.visibility_batch(id,source,organization_id,workspace_id,actor,request,payer,price_version,markup,budget_micros,maximum_cents,measured_at)
    VALUES($1,'manual',$2,$3,$4,gen_random_uuid(),'operator',1,1,1000,10,$5)`,
    [run, org, a, owner.subject, now],
  )
  for (const state of ['waiting', 'sending'])
    await t.admin.query(
      `INSERT INTO jobs.visibility_ask(run_id,prompt,provider,supplier,model,state,maximum_micros,touched_at)
      VALUES($1,gen_random_uuid(),'openai','openai','test',$2,100,$3)`,
      [run, state, now],
    )
  // The exception is only for the worker.
  await t.admin.query('GRANT EXECUTE ON FUNCTION app.closure_delivers(uuid) TO cf_worker')
  const worker = await t.worker()
  await using disposal = new AsyncDisposableStack()
  disposal.defer(() => worker.close())
  const awaited = () =>
    worker.process(
      async (tx) => (await tx.execute(`SELECT app.closure_delivers(${quoted(a)}) AS v`)).rows[0]!.v,
    )
  assert.deepEqual([await blocks(t, 'site', a), await blocks(t, 'site', b)], [['purchases'], []])
  await change(t, owner, org, { kind: 'site', target: a, action: 'archive' })
  assert.deepEqual((await t.admin.query('SELECT state FROM jobs.visibility_ask ORDER BY state')).rows, [
    { state: 'not_asked' },
    { state: 'sending' },
  ])
  assert.equal(await awaited(), true)
  await t.admin.query(
    "UPDATE jobs.visibility_ask SET state='delivered',actual_micros=50 WHERE state='sending'",
  )
  assert.equal(await awaited(), false)
  await t.admin.query(
    "UPDATE jobs.visibility_batch SET state='settled',finished_at=$1,cost_cents=1,rest_cents=2,rest_until=$1",
    [now],
  )
  assert.deepEqual(
    await blocks(t, 'site', a),
    ['purchases'],
    'the rest for an answer without a receipt is still reserved',
  )
  await t.admin.query('UPDATE jobs.visibility_batch SET rest_cents=NULL,rest_until=NULL')
  assert.deepEqual(await blocks(t, 'site', a), [])
})

await test('a Connect link rests in the trash, returns as it was and ends with the deletion', async () => {
  await using t = await setup({ passwordHash: hash })
  const { org, owner } = t.fixture
  const [grant, sale] = [randomUUID(), randomUUID()]
  const now = Date.now()
  // The guard demands the cloud. This is only about the row itself.
  await t.admin.query('ALTER TABLE billing.connect_grant DISABLE TRIGGER connect_side_bound')
  await t.admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
    SELECT $1,'cloud',m.organization_id,m.user_id,m.incarnation,$2,gen_random_uuid(),$3,2,$4::bigint,$4::bigint+1,2,5000,'Büro','https://seo.example',gen_random_uuid()
    FROM app.membership m WHERE m.organization_id=$5 AND m.user_id=$6`,
    [grant, t.epoch, hash, now, org, owner.subject],
  )
  const link = async () =>
    (
      await t.admin.query<{ held: string | null; ended: string | null; revoked: boolean }>(
        'SELECT held,ended,revoked_at IS NOT NULL AS revoked FROM billing.connect_grant WHERE id=$1',
        [grant],
      )
    ).rows[0]
  const target = { kind: 'organization', target: org, confirm: 'Studio Nord' }
  await change(t, owner, org, { ...target, action: 'archive' })
  assert.deepEqual(await link(), { held: 'paused', ended: null, revoked: false })
  await change(t, owner, org, { ...target, action: 'delete' }, hash)
  await change(t, owner, org, { ...target, action: 'restore' })
  assert.deepEqual(await link(), { held: null, ended: null, revoked: false })
  // If the payer paused it, it stays that way.
  await t.admin.query("UPDATE billing.connect_grant SET held='paused',held_at=1 WHERE id=$1", [grant])
  await change(t, owner, org, { ...target, action: 'delete' }, hash)
  await change(t, owner, org, { ...target, action: 'restore' })
  assert.deepEqual(await link(), { held: 'paused', ended: null, revoked: false })

  await t.admin.query(
    `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state) VALUES($1,$2,gen_random_uuid(),$3,120,80,$4,'sent')`,
    [sale, grant, hash, now],
  )
  await change(t, owner, org, { ...target, action: 'delete' }, hash)
  await switchOn(t)
  await change(t, owner, org, { ...target, action: 'purge' }, hash)
  const id = (
    await t.admin.query<{ id: string }>("SELECT id FROM app.closure WHERE kind='organization'")
  ).rows[0]!.id
  assert.partialDeepStrictEqual(await erase(t, id), { state: 'blocked', blocks: ['purchases'] })
  assert.equal((await link())!.revoked, false)
  await t.admin.query(
    "UPDATE billing.connect_sale SET state='completed',settled_at=$2,charged=100,receipt='{}',result='{\"q\":\"KANARIENVOGEL\"}' WHERE id=$1",
    [sale, now + 1],
  )
  await t.admin.query(
    `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,cost_usd,answer,sent_at,closed_at)
    VALUES($1,1,$2,'/v3/test','{KANARIENVOGEL}',1,'answered',0.5,'KANARIENVOGEL',$3::bigint,$3::bigint+1)`,
    [sale, hash, now],
  )
  await t.admin.query(
    `INSERT INTO billing.connect_pairing(id,installation,peer_epoch,key_hash,public_key,challenge,origin,created_at,expires_at,decided_at,decided_by,grant_id)
    VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),$1,repeat('k',50),$1,'https://seo.example',$2::bigint,$2::bigint+1,$2::bigint,$3,$4)`,
    [hash, now, owner.subject, grant],
  )
  await t.admin.query(
    `INSERT INTO billing.connect_ticket(code_hash,organization_id,approver,incarnation,monthly_limit,created_at,expires_at)
    SELECT $1,m.organization_id,m.user_id,m.incarnation,100,$2::bigint,$2::bigint+1 FROM app.membership m WHERE m.organization_id=$3 AND m.user_id=$4`,
    [hash, now, org, owner.subject],
  )
  assert.equal((await erase(t, id)).state, 'children')
  assert.deepEqual(await link(), { held: null, ended: 'payer', revoked: true })
  for (const { id: site } of (
    await t.admin.query<{ id: string }>('SELECT id FROM app.closure WHERE parent=$1', [id])
  ).rows)
    await erase(t, site)
  assert.equal((await erase(t, id)).state, 'erased')
  // Price, amount and supplier cost stay for the books. Name, address, questions and answers are gone.
  assert.deepEqual(await traces(t, ['KANARIENVOGEL', 'seo.example', 'Büro']), [])
  assert.deepEqual(
    (
      await t.admin.query(
        'SELECT s.charged,p.cost_usd,g.origin FROM billing.connect_sale s JOIN billing.connect_part p ON p.sale_id=s.id JOIN billing.connect_grant g ON g.id=s.grant_id',
      )
    ).rows,
    [{ charged: 100, cost_usd: '0.5', origin: 'https://deleted.invalid' }],
  )
  for (const table of ['connect_pairing', 'connect_ticket'])
    assert.equal((await t.admin.query(`SELECT FROM billing.${table}`)).rowCount, 0)
})

await test('a scheduled account starts nothing new while its last answer is still fetched', async () => {
  await using t = await setup({ passwordHash: hash })
  const { a, org, owner, editor, customerA } = t.fixture
  await operator(t, owner.subject)
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  const run = randomUUID(),
    now = Date.now()
  await t.admin.query(
    `INSERT INTO jobs.visibility_batch(id,source,organization_id,workspace_id,actor,request,payer,price_version,markup,budget_micros,maximum_cents,measured_at)
    VALUES($1,'manual',$2,$3,$4,gen_random_uuid(),'operator',1,1,1000,10,$5)`,
    [run, org, a, editor.subject, now],
  )
  await t.admin.query(
    `INSERT INTO jobs.visibility_ask(run_id,prompt,provider,supplier,model,state,maximum_micros,touched_at)
    VALUES($1,gen_random_uuid(),'openai','openai','test','sending',100,$2)`,
    [run, now],
  )
  // The worker reads none of this directly. The probe keeps its session.
  await t.admin
    .query(`CREATE FUNCTION app.probe(w uuid,team uuid,client uuid,who text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT jsonb_build_object('fetches',EXISTS(SELECT FROM app.authority(who,w) x WHERE x.writable),'stop',(SELECT jobs.visibility_batch_stop(b) FROM jobs.visibility_batch b),
      'buys',jobs.buyer_may_spend(w,team,client,who,0)) $$`)
  await t.admin.query('GRANT EXECUTE ON FUNCTION app.probe(uuid,uuid,uuid,text) TO cf_worker')
  const worker = await t.worker()
  await using disposal = new AsyncDisposableStack()
  disposal.defer(() => worker.close())
  const state = () =>
    worker.process(
      async (tx) =>
        (
          await tx.execute(
            `SELECT app.probe(${quoted(a)},${quoted(org)},${quoted(customerA)},${quoted(editor.subject)}) AS v`,
          )
        ).rows[0]!.v,
    )
  assert.deepEqual(await state(), { fetches: true, stop: null, buys: true })
  const confirm = (
    await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [editor.subject])
  ).rows[0]!.email
  assert.partialDeepStrictEqual(
    await call(
      t,
      editor,
      `app.account_closure(${quoted({ action: 'delete', confirm })}::jsonb,${quoted(hash)})`,
    ),
    { action: 'delete' },
  )
  assert.deepEqual(await state(), { fetches: true, stop: 'permission', buys: false })
  await t.admin.query('DELETE FROM app.closure')
  await change(t, owner, org, { kind: 'site', target: a, action: 'archive' })
  assert.deepEqual(await state(), { fetches: true, stop: 'closed', buys: false })
})
