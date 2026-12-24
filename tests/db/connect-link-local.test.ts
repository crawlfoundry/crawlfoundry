// The side of the installation of a lasting Connect link.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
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
    (await t.admin.query<{ v: unknown }>('SELECT ' + call + ' AS v', values)).rows[0]?.v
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
  await t.admin.query(`UPDATE billing.connect_grant SET revoked_at=$2,ended='payer' WHERE id=$1`, [
    gid,
    at,
  ])
  assert.equal(await order(randomUUID(), 1), 'link')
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
  const old = randomUUID()
  await t.admin.query('ALTER TABLE billing.connect_grant DISABLE TRIGGER USER')
  await t.admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,daily_limit,issued_at,expires_at,redeemed_at)
    SELECT $1,'local',m.organization_id,m.user_id,m.incarnation,$2,gen_random_uuid(),$3,2,500,$4::bigint,$4::bigint+86400000,$4::bigint+1 FROM app.membership m WHERE organization_id=$5 AND user_id=$6`,
    [old, t.epoch, key('old').keyHash, at - 3 * 86400000, org, owner.subject],
  )
  await t.admin.query('ALTER TABLE billing.connect_grant ENABLE TRIGGER USER')
  await store(old, 'new')
  const links = await t.admin.query(
    'SELECT id,term,organization_id AS org FROM billing.connect_grant WHERE revoked_at IS NULL',
  )
  assert.deepEqual(
    links.rows,
    [{ id: old, term: 2, org: null }],
    'the old ID lives on and the other link ends',
  )
})
