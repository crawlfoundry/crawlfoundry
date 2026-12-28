// Purchased balance for Connect: a former code and a lasting link give the same
// answers in a real cloud database. No network, no purchases.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { connectDeposit, installation, licenseConnect } from '../connect-installation.ts'
import { role } from './connect-link-fixture.ts'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const tax = (net: number) => Math.round(net * 0.19)

async function prepare(stack: AsyncDisposableStack, kind: 'code' | 'link') {
  const { sql, urls, epoch, fixture } = await installation(stack, 'connect-cloud')
  const { org, foreignOrg, owner, other } = fixture
  await sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const one = async <T>(expression: string, values: unknown[] = []) =>
    (await sql.query<{ v: T }>('SELECT ' + expression + ' AS v', values)).rows[0]!.v

  // These tests settle in the ledger alone, which never frees the month of the organization.
  await sql.query(
    "UPDATE billing.budget SET maximum=2147483647 WHERE kind='organization' AND subject=$1::text AND period='monthly'",
    [org],
  )

  // 1,000 cents came in as a documented bank payment for Connect.
  const at = Date.now() - 1000
  const deposit = await connectDeposit(sql, {
    org,
    epoch,
    actor: owner.subject,
    accountHash: hash('account'),
    at,
  })
  await deposit.credit(hash('bank reference'))
  let { grant } = deposit
  if (kind === 'code') await licenseConnect(sql, { epoch, fixture: { org } }, grant, deposit.agreement)
  else {
    grant = randomUUID()
    await sql.query(
      `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
         price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
       SELECT $1,'cloud',$2,user_id,incarnation,$3,gen_random_uuid(),$4,2,$5,$5,2,1000000,'Link','https://link.example',gen_random_uuid()
       FROM app.membership WHERE organization_id=$2 AND user_id=$6`,
      [grant, org, epoch, hash(grant), at, owner.subject],
    )
    await sql.query('INSERT INTO billing.connect_credential VALUES($1,$2,1,$3,$4)', [
      hash(grant),
      grant,
      'spki-'.padEnd(44, '.'),
      at,
    ])
    // What a sale over a link needs besides the balance.
    await sql.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
       VALUES($1,'connect','dataforseo',$2,'{organic}','{connect,wallet,app,export}','test-agreement',$3,$4,$4)`,
      [epoch, hash('account'), hash('agreement'), at],
    )
    await sql.query("SELECT billing.set_purchase_channel('connect','dataforseo',true,'test')")
    await sql.query("SELECT billing.set_connect_supply_limit(1000000,'test')")
  }

  // A refusal is NULL for a code and zero for a link. Both mean: nothing to spend.
  const funds = async () =>
    Number(
      (await one<string | null>(
        '(SELECT billing.connect_funds(g,$2) FROM billing.connect_grant g WHERE g.id=$1)',
        [grant, Date.now()],
      )) ?? 0,
    )
  const state = (team = org) =>
    one<{ matched: boolean; debtCents: number; reservedCents: number }>(
      'billing.reconciliation($1,$2)',
      [team, Date.now()],
    )
  const stop = () => one<string | null>('billing.connect_stop($1,$2)', [org, Date.now()])
  // What the installation reads about its balance.
  const app = await role(stack, urls.app, epoch)
  const status = async () => {
    const { availableCents, stopped } = await app<{ availableCents: number; stopped: string | null }>(
      undefined,
      `billing.connect_link_status($1,$2,$3,'[]')`,
      [
        grant,
        await one('(SELECT installation FROM billing.connect_grant WHERE id=$1)', [grant]),
        hash(grant),
      ],
    )
    return [availableCents, stopped]
  }
  // Our bank journal knows a refund of the first payment that the book does not.
  const deviate = async (other: string) =>
    sql.query(
      `INSERT INTO billing.bank_entry(id,organization_id,epoch,channel,account_hash,payment_id,kind,basis,ledger_id,
         bank_reference,evidence_hash,gross,net,tax,fee,tax_version,at,actor)
       SELECT gen_random_uuid(),$1,$2,'connect',$3,$4,'refund','voluntary',e.id,$5,$6,238,200,38,0,'manual-1',$7,$8
       FROM billing.ledger_event e WHERE e.tranche=$9 AND e.kind='paid'`,
      [
        org,
        epoch,
        hash('account'),
        deposit.paymentId,
        hash('refund'),
        hash('evidence'),
        Date.now(),
        owner.subject,
        other,
      ],
    )
  // Sends an order, or leaves nothing behind when the balance does not cover it.
  const send = async (cents: number) => {
    const id = randomUUID()
    const now = Date.now()
    await sql.query('BEGIN')
    await sql.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state,
         product,supplier,account_hash,offer,touched_at)
       VALUES($1,$2,$3,$4,$5,$5,$6,'sent',$7,$8,$9,$10,$11)`,
      [
        id,
        grant,
        randomUUID(),
        hash(id),
        cents,
        now,
        ...(kind === 'link'
          ? ['organic', 'dataforseo', hash('account'), {}, now]
          : [null, null, null, null, null]),
      ],
    )
    const ok = await one<boolean>("billing.wallet_reserve($1,'connect',$2,$3,$4,$4,2,$5)", [
      org,
      id,
      owner.subject,
      cents,
      now,
    ])
    await sql.query(ok ? 'COMMIT' : 'ROLLBACK')
    return ok ? id : undefined
  }
  const settle = (sale: string | undefined, cents: number) => {
    assert.ok(sale)
    return one<boolean>("billing.wallet_settle($1,'connect',$2,$3,$4)", [org, sale, cents, Date.now()])
  }

  const account = randomUUID()
  await sql.query(
    `INSERT INTO billing.payment_account(id,epoch,provider,mode,reference,seller,product,hook,version,created_at,updated_at)
     VALUES($1,$2,'polar','live','org_connect','polar','product',gen_random_uuid(),1,$3,$3)`,
    [account, epoch, at],
  )
  // The state machine of the payment providers books it, as for every purchase.
  const purchase = async (net: number, team = org, person = owner.subject) => {
    const id = randomUUID()
    const now = Date.now()
    await sql.query(
      `INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,
         price_version,tax_version,net,created_at,expires_at,account_id,seller,business_at)
       VALUES($1,$2,$3,$4,gen_random_uuid(),'polar','live','org_connect','EUR',1,'pending',$5,$6,$7,$8,'polar',$6)`,
      [id, team, person, epoch, net, now, now + 86_400_000, account],
    )
    const book = async (action: string, extra: object) => {
      const receipt = JSON.stringify({
        provider: 'polar',
        mode: 'live',
        account: 'org_connect',
        eventId: action + ':' + id,
        checkoutId: id,
        paymentId: 'pay_' + id,
        occurredAt: Date.now(),
        refundedGrossCents: 0,
        pack: {
          netCents: net,
          taxCents: tax(net),
          grossCents: net + tax(net),
          currency: 'EUR',
          priceVersion: 1,
          taxVersion: 'polar',
        },
        action,
        ...extra,
      })
      assert.equal(await one('billing.book_payment($1,$2)', [receipt, hash(receipt)]), 'applied')
    }
    await book('pay', { feeCents: null })
    const dispute = (action: 'dispute' | 'win' | 'lose') =>
      book(action, { disputeId: 'dp_' + id, disputedGrossCents: net + tax(net) })
    return { id, dispute }
  }
  return {
    sql,
    org,
    foreignOrg,
    owner,
    other,
    one,
    funds,
    stop,
    status,
    deviate,
    state,
    send,
    settle,
    purchase,
  }
}

for (const kind of ['code', 'link'] as const)
  await test(`Connect balance with a ${kind}`, async (suite) => {
    await using stack = new AsyncDisposableStack()
    const x = await prepare(stack, kind)
    assert.equal(await x.funds(), 1000)

    await suite.test(
      'a purchase counts next to the bank payment, also for an earlier order',
      async () => {
        const early = await x.send(300)
        assert.equal(await x.funds(), 700)
        await x.purchase(2000)
        assert.equal(await x.funds(), 2700)
        assert.equal(await x.settle(early, 120), true)
        assert.equal(await x.funds(), 2880)
        assert.equal(await x.send(2881), undefined)
        // This order needs both sources.
        assert.equal(await x.settle(await x.send(2500), 2500), true)
        assert.equal(await x.funds(), 380)
      },
    )
    await suite.test('an open dispute stops new orders and lets a sent one finish', async () => {
      const disputed = await x.purchase(1000)
      const sent = await x.send(500)
      assert.ok(sent)
      await disputed.dispute('dispute')
      assert.equal(await x.funds(), 0)
      assert.equal(await x.send(1), undefined)
      await assert.rejects(x.settle(sent, 501), { code: '23514' })
      assert.equal(await x.settle(sent, 450), true)
      assert.equal(await x.settle(sent, 0).catch(() => 'refused'), 'refused', 'settled once')
      // What came back stays frozen until the case is decided.
      assert.equal(await x.stop(), 'held')
      assert.equal(await x.funds(), 0)
      assert.equal(await x.send(1), undefined)
      await disputed.dispute('win')
      assert.equal(await x.funds(), 930)
    })
    await suite.test('a refund request locks its own amount only', async () => {
      const { id } = await x.purchase(1000)
      const hold = randomUUID()
      await x.sql.query('SELECT billing.hold($1,$2,$3,200,$4)', [x.org, hold, id, Date.now()])
      await x.sql.query('UPDATE billing.checkout SET refund_hold=$2,refund_cents=200 WHERE id=$1', [
        id,
        hold,
      ])
      assert.equal(await x.funds(), 1730)
      assert.equal(await x.send(1731), undefined)
      const all = await x.send(1730)
      assert.ok(all)
      assert.equal(await x.stop(), 'balance', 'a refund request is no dispute')
      assert.equal(await x.settle(all, 800), true)
      assert.equal(await x.funds(), 930)
      await x.sql.query('SELECT billing.release($1,gen_random_uuid(),$2,200,$3)', [
        x.org,
        hold,
        Date.now(),
      ])
      await x.sql.query('UPDATE billing.checkout SET refund_hold=NULL,refund_cents=0 WHERE id=$1', [id])
      assert.equal(await x.funds(), 1130)
    })
    await suite.test('a chargeback leaves a debt that the next purchase pays', async () => {
      const lost = await x.purchase(1000)
      const sent = await x.send(2130)
      assert.ok(sent)
      await lost.dispute('dispute')
      await lost.dispute('lose')
      assert.equal(await x.funds(), 0)
      // 1,130 cents are covered by the older balance, 70 were spent from the lost purchase.
      assert.equal(await x.settle(sent, 1200), true)
      const { matched, debtCents, reservedCents } = await x.state()
      assert.deepEqual(
        { matched, debtCents, reservedCents },
        { matched: true, debtCents: 70, reservedCents: 0 },
      )
      assert.equal(await x.stop(), 'debt')
      assert.equal(await x.funds(), 0)
      assert.equal(await x.send(1), undefined)
      await x.purchase(500)
      assert.equal((await x.state()).debtCents, 0)
      assert.equal(await x.funds(), 430)
    })
    await suite.test('an unproven payment locks only itself and is never spent', async () => {
      await x.sql.query(
        `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,700,$3,833,133,0,1,'polar','eur-1')`,
        [x.org, x.owner.subject, Date.now()],
      )
      assert.equal(await x.funds(), 430)
      assert.equal(await x.send(431), undefined)
      assert.equal(await x.settle(await x.send(430), 30), true)
      assert.equal(await x.funds(), 400)
    })
    await suite.test('a purchase of another organization proves nothing here', async () => {
      const foreign = await x.purchase(5000, x.foreignOrg, x.other.subject)
      assert.equal(await x.one('billing.purchase_proof($1,$2)', [x.foreignOrg, foreign.id]), true)
      assert.equal(await x.one('billing.purchase_proof($1,$2)', [x.org, foreign.id]), false)
      assert.equal(await x.funds(), 400)
      await foreign.dispute('dispute')
      assert.equal(await x.funds(), 400)
      assert.equal(await x.send(401), undefined)
    })
  })

await test('a bank payment that differs from the journal', async (suite) => {
  await suite.test('stops a former code', async () => {
    await using stack = new AsyncDisposableStack()
    const x = await prepare(stack, 'code')
    const { id } = await x.purchase(500)
    assert.equal(await x.funds(), 1500)
    await x.deviate(id)
    assert.equal(await x.funds(), 0)
    assert.equal(await x.send(1), undefined)
  })
  await suite.test('does not count for a link, which shows what it can spend', async () => {
    await using stack = new AsyncDisposableStack()
    const x = await prepare(stack, 'link')
    const { id } = await x.purchase(500)
    assert.deepEqual(await x.status(), [1500, null])
    await x.deviate(id)
    assert.equal(await x.funds(), 500)
    assert.deepEqual(await x.status(), [500, null])
    assert.equal(await x.send(501), undefined)
    assert.ok(await x.send(500))
    // 1,000 cents are still there but unproven, so nobody is asked to pay again.
    assert.deepEqual(await x.status(), [0, 'held'])
    assert.equal(await x.send(1), undefined)
    await x.purchase(300)
    assert.deepEqual(await x.status(), [300, null])
    assert.ok(await x.send(300))
  })
})

await test('an opening balance without a receipt is never offered', async () => {
  await using stack = new AsyncDisposableStack()
  const { sql, foreignOrg, other, one, purchase } = await prepare(stack, 'link')
  await sql.query('SELECT billing.opening($1,300,1,$2)', [foreignOrg, Date.now() - 1000])
  await sql.query('SELECT billing.adjust_wallet($1,300)', [foreignOrg])
  const shown = async () => [
    Number(await one("billing.purchase_funds($1,$2)->>'availableCents'", [foreignOrg, Date.now()])),
    await one('billing.connect_stop($1,$2)', [foreignOrg, Date.now()]),
  ]
  assert.deepEqual(await shown(), [0, 'held'])
  await purchase(500, foreignOrg, other.subject)
  assert.deepEqual(await shown(), [500, null])
})
