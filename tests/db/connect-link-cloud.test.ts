// The Cloud side of lasting Connect links.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { access, connectCloud, hash, key, refused, role } from './connect-link-fixture.ts'

type Collected = { state: string; id: string; monthlyLimit: number }
type Listed = {
  id: ReturnType<typeof randomUUID>
  monthlyLimit: number
  dailyLimit: number | null
  monthCents: number
  state: string
}

await test('Cloud: a link without expiry, changed keys and separate payers', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { admin, epoch, fixture } = cloud
  const app = await role(stack, cloud.urls.app, epoch)
  const me = await access(admin, fixture.org, fixture.owner.subject)
  const local = randomUUID(),
    peer = randomUUID(),
    origin = 'https://seo.studio-nord.example'
  const open = (name: string, more: object = {}) => {
    const id = randomUUID()
    return app<string>(undefined, 'billing.connect_pair_open($1)', [
      {
        id,
        installation: local,
        epoch: peer,
        ...key(name),
        challenge: hash('v-' + name),
        origin,
        ...more,
      },
    ]).then((state) => ({ id, state }))
  }
  const decide = (id: string, approve = true, monthly = 10000, daily: number | null = null) =>
    app(fixture.owner, 'billing.connect_pair_decide($1,$2,$3,$4,$5,$6,$7,$8)', [
      ...me,
      id,
      approve,
      monthly,
      daily,
      'Studio Nord Server',
    ])
  const collect = (id: string, name: string) =>
    app<Collected>(undefined, 'billing.connect_pair_collect($1,$2,$3)', [
      id,
      hash('v-' + name),
      hash(name),
    ])
  const seen = (gid: string, name: string, at = peer, ok = false) =>
    app(undefined, 'billing.connect_link_seen($1,$2,$3,$4)', [gid, hash(name), at, ok])
  const rotate = (gid: string, from: string, to: string) =>
    app(undefined, 'billing.connect_link_rotate($1,$2,$3,$4)', [
      gid,
      hash(from),
      hash(to),
      key(to).publicKey,
    ])
  const change = (
    gid: string,
    action: string,
    monthly: number | null = null,
    daily: number | null = null,
  ) =>
    app(fixture.owner, 'billing.connect_link_change($1,$2,$3,$4,$5,$6,$7)', [
      ...me,
      gid,
      action,
      monthly,
      daily,
    ])
  let gid = ''

  await suite.test('nothing exists without approval and a foreign secret is refused', async () => {
    const a = await open('a1')
    assert.equal(a.state, 'open')
    assert.deepEqual(await collect(a.id, 'a1'), { state: 'open' })
    await assert.rejects(collect(a.id, 'foreign'), refused)
    await assert.rejects(
      app(undefined, 'billing.connect_pair_decide($1,$2,$3,$4,true,100,NULL,$5)', [...me, a.id, 'x']),
      refused,
    )
    assert.equal(await decide(a.id, true, 100, 200), 'invalid')
    assert.equal(await decide(a.id), 'approved')
    assert.equal(await decide(a.id), 'same')
    const reply = await collect(a.id, 'a1')
    assert.deepEqual(await collect(a.id, 'a1'), reply, 'lost reply')
    assert.deepEqual([reply.state, reply.monthlyLimit], ['approved', 10000])
    gid = reply.id
    const { rows } = await admin.query('SELECT expires_at,term FROM billing.connect_grant WHERE id=$1', [
      gid,
    ])
    assert.deepEqual(rows, [{ expires_at: null, term: 2 }])
    assert.equal(await seen(gid, 'a1'), 'active')
  })
  await suite.test('the link still holds after months without contact', async () => {
    await admin.query(
      'UPDATE billing.connect_grant SET issued_at=issued_at-20000000000,seen_at=seen_at-15000000000 WHERE id=$1',
      [gid],
    )
    assert.equal(await seen(gid, 'a1'), 'active')
  })
  await suite.test('a new key keeps the ID and ends the old one', async () => {
    assert.equal(await rotate(gid, 'a1', 'a2'), 'renewed')
    assert.equal(await rotate(gid, 'a1', 'a2'), 'renewed', 'lost reply')
    assert.equal(await seen(gid, 'a1'), 'active', 'before the first use of the new key')
    assert.equal(await seen(gid, 'a2'), 'active')
    await admin.query(
      'UPDATE billing.connect_credential SET retires_at=retires_at-600001 WHERE key_hash=$1',
      [hash('a1')],
    )
    await assert.rejects(seen(gid, 'a1'), refused)
    assert.equal(
      await app(undefined, 'billing.connect_signer($1,$2,$3)', [gid, local, hash('a1')]),
      null,
    )
    assert.equal(
      await app(undefined, 'billing.connect_signer($1,$2,$3)', [gid, randomUUID(), hash('a2')]),
      null,
      'foreign installation',
    )
  })
  await suite.test('two successors of one key stop purchases until the link is made again', async () => {
    assert.equal(await rotate(gid, 'a2', 'a3'), 'renewed')
    assert.equal(await rotate(gid, 'a2', 'thief'), 'copied')
    assert.equal(await seen(gid, 'a3'), 'copied')
    assert.equal(await change(gid, 'resume'), 'copied', 'only a new approval lifts it')
    const b = await open('b1', { renews: gid, proof: hash('a3') })
    assert.equal(await decide(b.id), 'approved')
    assert.equal((await collect(b.id, 'b1')).id, gid, 'same ID')
    assert.equal(await seen(gid, 'b1'), 'active')
    await assert.rejects(seen(gid, 'a3'), refused)
    await assert.rejects(rotate(gid, 'a1', 'a9'), refused)
    assert.equal(await seen(gid, 'b1'), 'active', 'an old key stops nothing')
  })
  await suite.test('a restored installation buys only after confirmation', async () => {
    const next = randomUUID()
    assert.equal(await seen(gid, 'b1', next), 'restored')
    assert.equal(await seen(gid, 'b1', next, true), 'active')
    assert.equal(await seen(gid, 'b1', next), 'active')
  })
  await suite.test('limits per payer, a departed approver and a foreign organization', async () => {
    assert.equal(await change(gid, 'limits', 3000, 500), 'changed')
    const [link] = await app<Listed[]>(fixture.owner, 'billing.connect_links($1)', [fixture.org])
    assert.deepEqual(
      [link?.id, link?.monthlyLimit, link?.dailyLimit, link?.monthCents, link?.state],
      [gid, 3000, 500, 0, 'active'],
    )
    const room = async () =>
      (
        await admin.query<{ n: number }>(
          'SELECT billing.connect_link_room(g,billing.now_ms())::int AS n FROM billing.connect_grant g WHERE id=$1',
          [gid],
        )
      ).rows[0]!.n
    assert.equal(await room(), 500)
    await admin.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state) VALUES(gen_random_uuid(),$1,gen_random_uuid(),$2,120,80,billing.now_ms(),'sent')`,
      [gid, hash('x')],
    )
    assert.equal(await room(), 380)
    const other = await admin.query<{ id: string }>(
      "INSERT INTO app.organization SELECT (jsonb_populate_record(o,jsonb_build_object($1::text,gen_random_uuid(),$2::text,$3::text,'slug',NULL))).* FROM app.organization o WHERE id=$4 RETURNING id",
      ['id', 'name', 'Foreign', fixture.org],
    )
    await assert.rejects(
      app<Listed[]>(fixture.owner, 'billing.connect_links($1)', [other.rows[0]!.id]).then((v) => {
        if (v.length === 0) throw Object.assign(new Error('empty'), refused)
      }),
      refused,
    )
    const back = (team: string) => app(fixture.owner, 'billing.connect_origin($1,$2)', [team, gid])
    assert.equal(await back(fixture.org), origin)
    assert.equal(await back(other.rows[0]!.id), null, 'foreign organization')
    await assert.rejects(
      app(fixture.owner, 'billing.connect_link_change($1,$2,$3,$4,$5)', [
        other.rows[0]!.id,
        me[1],
        me[2],
        gid,
        'end',
      ]),
      refused,
    )
    await admin.query('UPDATE billing.connect_grant SET approver=$2 WHERE id=$1', [gid, 'departed'])
    assert.equal(await seen(gid, 'b1', link?.id).then(() => 'x'), 'x')
  })
  await suite.test('ending works at once and the same payer returns with the same ID', async () => {
    assert.equal(await change(gid, 'end'), 'changed')
    assert.equal(
      await app(fixture.owner, 'billing.connect_origin($1,$2)', [fixture.org, gid]),
      null,
      'no way back after the end',
    )
    assert.equal(await seen(gid, 'b1'), 'ended')
    assert.equal(await rotate(gid, 'b1', 'b2'), 'ended')
    const c = await open('c1', { renews: gid, proof: hash('b1') })
    assert.equal(await decide(c.id), 'approved')
    assert.equal((await collect(c.id, 'c1')).id, gid)
    assert.equal(await app(undefined, 'billing.connect_link_leave($1,$2)', [gid, hash('c1')]), 'changed')
    assert.equal((await open('d1', { renews: gid, proof: hash('guessed') })).state, 'unknown')
  })
  await suite.test('an old pairing of 24 hours keeps its ID and purchases', async () => {
    const old = randomUUID(),
      site = randomUUID(),
      day = 86400000,
      now = Date.now()
    // The way the former mode connect-cloud created it.
    await admin.query('ALTER TABLE billing.connect_grant DISABLE TRIGGER USER')
    await admin.query(
      `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,daily_limit,issued_at,expires_at,redeemed_at)
      SELECT $1,'cloud',m.organization_id,m.user_id,m.incarnation,$2,$3,$4,2,500,$5::bigint,$5::bigint+86400000,$5::bigint+1 FROM app.membership m WHERE organization_id=$6 AND user_id=$7`,
      [old, epoch, site, hash('old'), now - 3 * day, fixture.org, fixture.owner.subject],
    )
    await admin.query('ALTER TABLE billing.connect_grant ENABLE TRIGGER USER')
    await admin.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state) VALUES(gen_random_uuid(),$1,gen_random_uuid(),$2,120,80,$3,'sent')`,
      [old, hash('y'), now - 2 * day],
    )
    assert.equal(
      (await open('foreign', { installation: site, renews: old, proof: hash('guessed') })).state,
      'unknown',
    )
    const p = await open('new', { installation: site, renews: old, proof: hash('old') })
    assert.equal(await decide(p.id), 'approved')
    assert.equal((await collect(p.id, 'new')).id, old)
    assert.equal(await seen(old, 'new'), 'active')
    await assert.rejects(seen(old, 'old'), refused)
    const { rows } = await admin.query(
      'SELECT count(*)::int AS n FROM billing.connect_sale WHERE grant_id=$1',
      [old],
    )
    assert.deepEqual(rows, [{ n: 1 }])
  })
  await suite.test('the app cannot read the tables', async () => {
    for (const name of [
      'connect_credential',
      'connect_secret',
      'connect_pairing',
      'connect_share',
      'connect_order',
      'connect_right',
    ])
      await assert.rejects(app(fixture.owner, `(SELECT count(*) FROM billing.${name})`), refused)
    await assert.rejects(app(fixture.owner, 'billing.connect_links_sweep()'), refused)
  })
})
