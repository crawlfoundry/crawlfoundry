// The side of the installation of a lasting Connect link.
import assert from 'node:assert/strict'
import { connectShop } from './domain-checks-shop.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { organizationService, policy } from '@crawlfoundry/core'
import { organizations } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { key, refused, role } from './connect-link-fixture.ts'

await test('Installation: shares per organization, data rights and source', async () => {
  await using stack = new AsyncDisposableStack()
  const t = stack.use(await setup())
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  const app = await role(stack, t.urls.app, t.epoch),
    { org, owner } = t.fixture
  const gid = randomUUID(),
    sealed = 's'.repeat(80),
    at = Date.now()
  const store = (id: string, name: string) =>
    app(owner, 'billing.connect_local_store($1,$2)', [
      {
        id,
        installation: randomUUID(),
        ...key(name),
        monthlyLimit: 5000,
        payer: 'Studio Nord',
        origin: 'https://app.crawlfoundry.com',
      },
      sealed,
    ])
  const choose = (area: string, to: string, revision: number) =>
    app(owner, 'app.set_supply_source($1,$2,$3)', [area, to, revision])
  assert.equal(await choose('data', 'connect', 0), 'conflict', 'no source Connect without a link')
  await t.admin.query('UPDATE app.installation SET operator_id=NULL')
  await assert.rejects(store(gid, 'l1'), refused, 'only the operator connects')
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await store(gid, 'l1')
  assert.equal(await choose('data', 'connect', 0), 'changed')
  assert.equal(await app(owner, 'app.supply_source($1)', ['data']), 'connect')
  assert.equal(
    await app(owner, 'app.supply_source($1)', ['answers']),
    'own_key',
    'areas are independent',
  )
  assert.equal(await choose('data', 'own_key', 0), 'conflict')
  assert.equal(await choose('data', 'own_key', 1), 'changed')
  const share = (cents: number, revision: number) =>
    app(owner, 'billing.connect_share_set($1,$2,$3,$4)', [gid, org, cents, revision])
  assert.equal(await share(6000, 1), 'invalid')
  assert.equal(await share(300, 1), 'changed')
  // Order functions run only inside the admission, therefore as the schema owner with the same context.
  await t.admin.query(`SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)`, [
    t.epoch,
    policy,
  ])
  const run = async (call: string, values: unknown[]) =>
    (await t.admin.query<{ v: unknown }>('SELECT (SELECT ' + call + ') AS v', values)).rows[0]?.v
  const order = (id: string, cents: number, when = at) =>
    run('billing.connect_order_open($1,$2,$3,$4,$5,$6)', [id, org, 'market', 'backlinks', cents, when])
  const first = randomUUID(),
    sale = randomUUID()
  assert.equal(await order(first, 200), 'ok')
  assert.equal(await order(first, 200), 'ok', 'a repeat counts once')
  await assert.rejects(order(first, 201), { code: '23505' })
  assert.equal(await order(randomUUID(), 101), 'limit')
  const others = await t.admin.query<{ id: string }>(
    'SELECT id FROM app.organization WHERE id<>$1 LIMIT 1',
    [org],
  )
  assert.equal(
    await run('billing.connect_order_open($1,$2,$3,$4,$5,$6)', [
      randomUUID(),
      others.rows[0]!.id,
      'market',
      'backlinks',
      1,
      at,
    ]),
    'limit',
    'no purchase without a share',
  )
  assert.equal(
    await run('billing.connect_order_close($1,$2,$3,$4,$5)', [first, sale, 150, 'complete', at]),
    true,
  )
  assert.equal(
    await run('billing.connect_order_close($1,$2,$3,$4,$5)', [first, sale, 150, 'complete', at]),
    false,
  )
  assert.equal(await order(randomUUID(), 101), 'ok', 'the rest is released')
  const kept = (wanted: string) => run('billing.connect_kept($1,$2)', [first, wanted])
  const right = (version: number, from: number, keep: boolean, exported: boolean) =>
    t.admin.query('INSERT INTO billing.connect_right VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
      gid,
      'backlinks',
      version,
      from,
      keep,
      exported,
      sealed,
      at,
    ])
  assert.deepEqual(
    [await kept('show'), await kept('export')],
    [true, false],
    'linked without an agreement',
  )
  const worker = await role(stack, t.urls.worker, t.epoch)
  const budget = randomUUID()
  await t.admin.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES($1,'person',$2,'cents','lifetime',100)`,
    [budget, randomUUID()],
  )
  const textOrder = async (review: boolean) => {
    const id = randomUUID()
    assert.equal(
      await run('billing.connect_order_open($1,$2,$3,$4,$5,$6)', [id, org, 'text', 'text', 5, at]),
      'ok',
    )
    await t.admin.query(
      `UPDATE billing.connect_order SET text_intent=jsonb_build_object('note',id,'language','de') WHERE id=$1`,
      [id],
    )
    await t.admin.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
      VALUES($1,'connect',5,$2)`,
      [id, at],
    )
    assert.equal(
      await run("billing.hold_counter(b,'lifetime',5) FROM billing.budget b WHERE id=$1", [budget]),
      true,
    )
    await t.admin.query(
      `INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,
      source,review_id,created_at,maximum_cents,price_version,holds)
      SELECT $1,id,organization_id,customer_id,$2,false,$3,$4,$5,5,2,$6::jsonb FROM app.workspace WHERE id=$7`,
      [
        id,
        owner.subject,
        review ? 'review' : 'document',
        review ? randomUUID() : null,
        at,
        JSON.stringify([{ budget, window: 'lifetime' }]),
        t.fixture.a,
      ],
    )
    return id
  }
  const age = (id: string, days: number) =>
    t.admin.query(
      'UPDATE billing.connect_order SET accepted_at=billing.now_ms()-$2::int*86400000 WHERE id=$1',
      [id, days],
    )
  const contact = (days: number) =>
    t.admin.query(
      'UPDATE billing.connect_local SET status_at=billing.now_ms()-$2::int*86400000 WHERE grant_id=$1',
      [gid, days],
    )
  const finish = async (id: string) => {
    await worker(null, 'jobs.close_company_briefs()')
    return run(
      `jsonb_build_array(o.state,o.charged,b.result,b.settled_at IS NOT NULL,u.cost_cents)
       FROM billing.connect_order o JOIN jobs.company_brief b USING(id) JOIN app.provider_usage u USING(id)
       WHERE o.id=$1`,
      [id],
    )
  }
  const open = ['open', null, null, false, null]
  const closed = ['unresolved', 0, 'failed', true, 0]
  const silent = await textOrder(false)
  await age(silent, 9)
  await contact(0)
  assert.deepEqual(await finish(silent), open, 'an old order on a known link still needs its receipt')
  await contact(9)
  assert.deepEqual(await finish(silent), closed)
  await contact(0)
  const revoked = await textOrder(false)
  await age(revoked, 7)
  const erased = await textOrder(false)
  const gone = await textOrder(true)
  await t.admin.query(
    `INSERT INTO app.erasure(digest,erased_at)
    VALUES(encode(sha256(convert_to('document:'||$1::text||':'||$2::text,'UTF8')),'hex'),$3)`,
    [t.fixture.a, erased, at],
  )
  const counts = () =>
    run('jsonb_build_array(reserved,consumed) FROM billing.counter WHERE budget=$1', [budget])
  assert.deepEqual(await counts(), [15, 0])
  await t.admin.query(`UPDATE billing.connect_grant SET revoked_at=$2,ended='payer' WHERE id=$1`, [
    gid,
    at,
  ])
  assert.equal(await order(randomUUID(), 1), 'link')
  assert.deepEqual(await finish(revoked), open)
  await age(revoked, 9)
  assert.deepEqual(await finish(revoked), closed)
  assert.deepEqual(await finish(revoked), closed)
  assert.deepEqual(await counts(), [10, 0])
  // An ended link can still settle at the ten-minute handoff.
  const due = () => worker<{ id: string }[]>(null, 'billing.connect_orders_due()')
  assert.equal(
    (await due()).some((o) => o.id === erased),
    false,
  )
  await t.admin.query(
    `UPDATE billing.connect_order SET accepted_at=billing.now_ms()-600000 WHERE source='text' AND state='open'`,
  )
  assert.ok((await due()).some((o) => o.id === erased))
  for (const id of [erased, gone]) {
    const save = 'jobs.save_connect_text($1,$2)'
    const data = [id, JSON.stringify(id === erased ? ['Description'] : 'Reply')]
    const saved = await Promise.all([app(null, save, data), worker(null, save, data)])
    assert.deepEqual(saved.sort(), ['failed', null])
    const close = "jobs.settle_connect_text($1,$2,3,'complete')"
    const receipt = [id, randomUUID()]
    const both = await Promise.all([app(null, close, receipt), worker(null, close, receipt)])
    assert.deepEqual(both.sort(), [false, true])
    assert.deepEqual(
      await run(
        `jsonb_build_array(b.result,b.charged_cents,u.cost_cents,o.state,o.charged,o.text_intent)
      FROM jobs.company_brief b JOIN app.provider_usage u USING(id) JOIN billing.connect_order o USING(id)
      WHERE b.id=$1`,
        [id],
      ),
      ['failed', 3, 3, 'complete', 3, null],
    )
  }
  assert.deepEqual(await counts(), [0, 6])
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const report = await organizationService(t.app, randomBytes(32)).spending(
    { ...owner, expectedAccess: info.accessRevision },
    org,
    { zone: 'Europe/Berlin' },
  )
  const tool = (name: string) => report.tools.find((entry) => entry.tool === name)
  assert.partialDeepStrictEqual(tool('companyBrief'), { jobs: 3, cents: 3, usd: '0' })
  assert.partialDeepStrictEqual(tool('reviewAnswer'), { jobs: 1, cents: 3, usd: '0' })
  assert.equal(report.totals.cents, 6)
  assert.equal(await run('EXISTS(SELECT FROM data.document WHERE id=$1)', [erased]), false)
  assert.equal(await kept('show'), false, 'ended without an agreement')
  await right(1, 0, true, true)
  assert.deepEqual(
    [await kept('show'), await kept('export')],
    [true, true],
    'the agreement also covers earlier data',
  )
  await right(2, at + 1, false, false)
  assert.equal(await kept('show'), true, 'a later restriction takes nothing away')
  await assert.rejects(t.admin.query('DELETE FROM billing.connect_right'))
  await store(gid, 'l2')
  assert.equal(await kept('export'), true)
  const { rows } = await t.admin.query('SELECT count(*)::int AS secrets FROM billing.connect_secret')
  assert.deepEqual(rows, [{ secrets: 1 }], 'only the current private key remains')

  // The local side of an old pairing, created the way of the former mode connect-local.
  const restored = await textOrder(false)
  const old = randomUUID()
  await t.admin.query('ALTER TABLE billing.connect_grant DISABLE TRIGGER USER')
  await t.admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,daily_limit,issued_at,expires_at,redeemed_at)
    SELECT $1,'local',m.organization_id,m.user_id,m.incarnation,$2,gen_random_uuid(),$3,2,500,$4::bigint,$4::bigint+86400000,$4::bigint+1 FROM app.membership m WHERE organization_id=$5 AND user_id=$6`,
    [old, t.epoch, key('old').keyHash, at - 3 * 86400000, org, owner.subject],
  )
  // The backup contains an open order from the previous epoch.
  await t.admin.query('UPDATE billing.connect_grant SET epoch=gen_random_uuid() WHERE id=$1', [gid])
  await t.admin.query('ALTER TABLE billing.connect_grant ENABLE TRIGGER USER')
  await store(old, 'new')
  await worker(null, 'jobs.close_company_briefs()')
  await worker(null, 'jobs.close_company_briefs()')
  assert.deepEqual(await counts(), [0, 6])
  assert.deepEqual(
    await run(
      `jsonb_build_array(b.result,b.settled_at IS NOT NULL,o.state,o.charged,o.text_intent)
    FROM jobs.company_brief b JOIN billing.connect_order o USING(id) WHERE o.id=$1`,
      [restored],
    ),
    ['failed', true, 'unresolved', 0, null],
  )
  assert.equal(await order(randomUUID(), 1), 'ok')
  const links = await t.admin.query(
    'SELECT id,term,organization_id AS org FROM billing.connect_grant WHERE revoked_at IS NULL',
  )
  assert.deepEqual(
    links.rows,
    [{ id: old, term: 2, org: null }],
    'the old ID lives on and the other link ends',
  )
})

await test('a link offering only backlinks cannot reserve an AI check', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources, false)
  const account = t.hub.checkAccount(t.team)
  assert.ok(account?.links && !account.ai)
  assert.equal((await t.checks.terms(t.actor, t.team, 'prompt')).blocked, 'offline')
  assert.equal((await t.checks.terms(t.actor, t.team, 'links')).blocked, null)
  const price = await t.quoteCheck()
  const app = await role(resources, t.own.urls.app, t.own.epoch)
  const share = await t.own.admin.query<{ revision: number }>(
    'SELECT revision FROM billing.connect_share WHERE grant_id=$1 AND organization_id=$2',
    [t.link, t.team],
  )
  assert.equal(
    await app(t.own.fixture.owner, 'billing.connect_share_set($1,$2,0,$3)', [
      t.link,
      t.team,
      share.rows[0]!.revision,
    ]),
    'changed',
  )
  await assert.rejects(t.buyCheck(price), { code: 'conflict' })
  assert.equal(
    (await t.own.admin.query('SELECT id FROM billing.connect_order WHERE id=$1', [price.id])).rowCount,
    0,
  )
})
