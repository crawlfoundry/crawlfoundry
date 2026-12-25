// Deletion of an organization with purchases, refunds and invoices.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { dashboard } from '@crawlfoundry/core'
import { setup } from '../setup.ts'
import {
  blocks,
  call,
  change,
  erase,
  hash,
  operator,
  quoted,
  switchOn,
  traces,
} from './closure-fixture.ts'

await test('invoices hold the deletion while open, return with the organization and outlive it', async () => {
  await using t = await setup({ passwordHash: hash })
  const { org, foreignOrg, owner, other } = t.fixture
  const [seller, checkout, first, second] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const now = Date.now()
  const buyer = JSON.stringify({
    kind: 'business',
    country: 'DE',
    locale: 'de',
    name: 'LERCHENWEG GmbH',
  })
  await t.admin.query(
    `INSERT INTO billing.seller_profile(id,version,active,name,street,postal,city,country,email,tax_number,taxation,rate,prefix,created_at,created_by)
    VALUES($1,1,true,'Test Verkauf','Testweg 1','10115','Berlin','DE','rechnung@seller.example','12/345/67890','regular',19,'RE',$2,$3)`,
    [seller, now, other.subject],
  )
  for (const [team, name, who] of [
    [org, 'LERCHENWEG GmbH', owner],
    [foreignOrg, 'BACHGASSE GmbH', other],
  ] as const)
    await t.admin.query(
      `INSERT INTO billing.invoice_profile(organization_id,version,kind,country,name,street,postal,city,locale,updated_at,updated_by)
      VALUES($1,1,'business','DE',$2,'Allee 1','20095','Hamburg','de',$3,$4)`,
      [team, name, now, who.subject],
    )
  // An expired purchase holds nothing itself, so only the invoice does.
  await t.admin.query(
    `INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,price_version,tax_version,net,tax,gross,created_at,expires_at)
    VALUES($1,$2,$3,$4,gen_random_uuid(),'sample','test','sample-eu','EUR',1,'tax-19',1000,190,1190,$5::bigint-7200000,$5::bigint-3600000)`,
    [checkout, org, owner.subject, t.epoch, now],
  )
  const issue = async (id: string, parent: string | null) => {
    await t.admin.query(
      `INSERT INTO billing.invoice(id,organization_id,checkout_id,event_id,parent_id,kind,reason,mode,number,issued_at,paid_at,seller_id,buyer,method,currency,tax_case,rate,net,tax,gross)
      SELECT $1::uuid,$2,$3,gen_random_uuid(),$4::uuid,CASE WHEN $4::uuid IS NULL THEN 'invoice' ELSE 'correction' END,CASE WHEN $4::uuid IS NOT NULL THEN 'refund' END,
        'test','TEST-'||$1::uuid::text,$5,$5,$6,$7,'sample','EUR','domestic',19,1000*f,190*f,1190*f FROM (SELECT CASE WHEN $4::uuid IS NULL THEN 1 ELSE -1 END AS f) x`,
      [id, org, checkout, parent, now, seller, buyer],
    )
    await t.admin.query(
      'INSERT INTO billing.invoice_job(invoice_id,organization_id,recipient,due_at) VALUES($1,$2,$3,$4)',
      [id, org, 'buch@nord.example', now],
    )
  }
  const store = (id: string) =>
    t.admin.query(
      "INSERT INTO billing.invoice_file(invoice_id,sha256,content,created_at) VALUES($1,encode(sha256('x'::bytea),'hex'),'x'::bytea,$2)",
      [id, now],
    )
  const papers = async () =>
    (
      await t.admin.query<{ id: string; number: string; sha256: string | null }>(
        `SELECT i.id,i.number,f.sha256 FROM billing.invoice i LEFT JOIN billing.invoice_file f ON f.invoice_id=i.id ORDER BY i.id`,
      )
    ).rows
  const profile = async () =>
    (
      await t.admin.query<Record<string, unknown>>(
        'SELECT * FROM billing.invoice_profile WHERE organization_id=$1',
        [org],
      )
    ).rows

  await issue(first, null)
  assert.deepEqual(await blocks(t, 'organization', org), ['invoice'])
  // The open invoice belongs to the organization. It does not hold a website or the neighbour.
  assert.deepEqual(await blocks(t, 'site', t.fixture.a), [])
  assert.deepEqual(await blocks(t, 'organization', foreignOrg), [])

  // The trash works anyway, and everything returns unchanged.
  const before = [await papers(), await profile()]
  const target = { kind: 'organization', target: org, confirm: 'Studio Nord' }
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...target, action: 'delete' }, hash), {
    action: 'delete',
  })
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...target, action: 'restore' }), {
    action: 'restore',
  })
  assert.deepEqual([await papers(), await profile()], before)
  assert.notEqual(await call(t, owner, `app.org_info(${quoted(org)})`), null)

  await change(t, owner, org, { ...target, action: 'delete' }, hash)
  await switchOn(t)
  await change(t, owner, org, { ...target, action: 'purge' }, hash)
  const id = (
    await t.admin.query<{ id: string }>("SELECT id FROM app.closure WHERE kind='organization'")
  ).rows[0]!.id
  assert.partialDeepStrictEqual(await erase(t, id), { state: 'blocked', blocks: ['invoice'] })
  assert.equal((await profile()).length, 1)
  await store(first)
  assert.equal((await erase(t, id)).state, 'children')
  for (const { id: site } of (
    await t.admin.query<{ id: string }>('SELECT id FROM app.closure WHERE parent=$1', [id])
  ).rows)
    assert.equal((await erase(t, site)).state, 'erased')

  // A chargeback during the deletion still writes a correction. The last step waits for its file.
  await erase(t, id, 1, 1)
  await issue(second, first)
  for (let n = 0; n < 2; n++)
    assert.partialDeepStrictEqual(await erase(t, id), { state: 'blocked', blocks: ['invoice'] })
  await store(second)
  assert.equal((await erase(t, id)).state, 'erased')

  // Invoice and file stay, details and delivery are gone. The neighbour keeps its details.
  assert.equal((await papers()).filter((p) => p.sha256).length, 2)
  assert.deepEqual(await traces(t, ['LERCHENWEG', 'BACHGASSE', 'buch@nord.example']), [
    'billing.invoice LERCHENWEG 2',
    'billing.invoice_profile BACHGASSE 1',
  ])
  await assert.rejects(t.admin.query('DELETE FROM billing.invoice WHERE id=$1', [second]), {
    code: '55000',
  })
})

await test('a purchase is refunded before the organization goes', async () => {
  await using t = await setup({ passwordHash: hash })
  const { org, foreignOrg, owner, other } = t.fixture
  const account = randomUUID()
  const worker = await t.worker()
  await using disposal = new AsyncDisposableStack()
  disposal.defer(() => worker.close())
  const pack = {
    netCents: 2000,
    taxCents: 380,
    grossCents: 2380,
    currency: 'EUR',
    priceVersion: 1,
    taxVersion: 'polar',
  }
  let checkout = ''
  const receipt = async (eventId: string, extra: object) => {
    const text = JSON.stringify({
      provider: 'polar',
      mode: 'test',
      account: 'org-first',
      checkoutId: checkout,
      paymentId: 'pay_first',
      occurredAt: Date.now(),
      pack,
      eventId,
      refundedGrossCents: 0,
      ...extra,
    })
    const digest = createHash('sha256').update(text).digest('hex')
    return worker.process(
      async (tx) =>
        (
          await tx.execute(
            `SELECT billing.receive_payment(${quoted(account)},${quoted(text)},${quoted(digest)}) AS v`,
          )
        ).rows[0]!.v,
    )
  }
  const money = async (team = org) =>
    (
      await t.admin.query<{ v: Record<string, unknown> }>(
        'SELECT billing.reconciliation($1,(extract(epoch FROM clock_timestamp())*1000)::bigint) AS v',
        [team],
      )
    ).rows[0]!.v

  await operator(t, other.subject)
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  assert.equal(
    await call(
      t,
      other,
      `billing.save_payment_account(${quoted(account)},0,'polar','test','org-first','polar','sealed-key','1234','sealed-hook','product')`,
    ),
    'ok',
  )
  assert.equal(await call(t, other, `billing.record_payment_test(${quoted(account)},1,'ok')`), true)
  assert.equal(
    await call(t, other, `billing.change_payment_account(${quoted(account)},1,'enable')`),
    'ok',
  )
  await call(t, other, "billing.approve_sales('Test')")
  const paid = Number((await money())?.paidCents ?? 0)
  const expectedAccess = (await dashboard(t.app, owner)).directory!.organizations.find(
    (o) => o.organizationId === org,
  )!.accessRevision
  const buyer = { ...owner, expectedAccess }
  const made = (await call(
    t,
    buyer,
    `billing.begin_checkout(${quoted(org)},gen_random_uuid(),2000,${quoted(account)},NULL,true)`,
  )) as { id: string; error?: string }
  assert.equal(made.error, undefined)
  checkout = made.id
  assert.equal(
    await call(t, buyer, `billing.bind_session(${quoted(org)},${quoted(checkout)},'cs_first')`),
    true,
  )
  assert.equal(await receipt('pay:first', { action: 'pay', feeCents: null }), 'applied')
  assert.partialDeepStrictEqual(await money(), { paidCents: paid + 2000, matched: true })
  // The purchase holds the organization, not the neighbour.
  assert.partialDeepStrictEqual(await money(), { paidCents: paid + 2000, matched: true })
  assert.deepEqual(await blocks(t, 'organization', org), ['balance'])
  assert.equal((await blocks(t, 'organization', foreignOrg)).includes('payment'), false)

  const target = { kind: 'organization', target: org, confirm: 'Studio Nord' }
  assert.partialDeepStrictEqual(await change(t, owner, org, { ...target, action: 'delete' }, hash), {
    action: 'delete',
  })
  const wish = async () =>
    (
      await t.admin.query<{ refund_hold: string | null; refund_cents: number; version: number }>(
        'SELECT refund_hold,refund_cents,version FROM billing.checkout WHERE id=$1',
        [checkout],
      )
    ).rows[0]!
  assert.equal((await wish()).refund_cents, 2000)
  await switchOn(t)
  await change(t, owner, org, { ...target, action: 'purge' }, hash)
  const id = (
    await t.admin.query<{ id: string }>("SELECT id FROM app.closure WHERE kind='organization'")
  ).rows[0]!.id
  assert.partialDeepStrictEqual(await erase(t, id), { state: 'blocked', blocks: ['payment', 'balance'] })

  // The operator refunds, the provider reports it. Only then it continues.
  const { refund_hold: hold, version } = await wish()
  await call(t, other, `billing.decide_refund(${quoted(checkout)},${version},true,'Löschung')`)
  assert.equal((await erase(t, id)).state, 'blocked')
  assert.equal(
    await receipt('refund:first', {
      action: 'refund',
      refundedGrossCents: 2380,
      refundedNetCents: 2000,
      refundId: hold,
    }),
    'applied',
  )
  assert.partialDeepStrictEqual(await money(), { paidCents: paid, matched: true })
  const rest = Number((await money()).paidCents) + Number((await money()).openingCents)
  if (rest > 0)
    assert.equal(await call(t, other, `app.release_closure(${quoted(id)},${rest},'Verzicht')`), 'done')
  assert.deepEqual(await blocks(t, 'organization', org), [])
  assert.equal((await erase(t, id)).state, 'children')
  for (const { id: site } of (
    await t.admin.query<{ id: string }>('SELECT id FROM app.closure WHERE parent=$1', [id])
  ).rows)
    assert.equal((await erase(t, site)).state, 'erased')
  assert.equal((await erase(t, id)).state, 'erased')
  // The receipt of the purchase stays.
  assert.equal(
    (await t.admin.query('SELECT FROM billing.checkout WHERE id=$1 AND paid_at IS NOT NULL', [checkout]))
      .rowCount,
    1,
  )
})
