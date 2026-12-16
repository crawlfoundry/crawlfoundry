import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { organizations } from '@crawlfoundry/database'
import { welcomeGifts } from '@crawlfoundry/database/testing'
import { local } from '../../tools/local.ts'
import { account } from '../checkout.ts'

await test('a colleague cannot grant a bonus and the owner must retain at least ten net euros', async () => {
  await using site = await local({ simulatePayments: true, worker: false })
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    const { org, owner, editor } = site.fixture
    await admin.query('UPDATE app.membership SET billing=true WHERE organization_id=$1 AND user_id=$2', [
      org,
      editor.subject,
    ])
    const info = await site.db.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const gifts = welcomeGifts(admin, site.db)
    await gifts.configure(1000, 1000, 1000, true)
    const challenge = await gifts.review(org, owner.subject, 'allow')
    assert.equal(
      await gifts.claim({ ...owner, expectedAccess: info.accessRevision }, org, challenge, true),
      'claimed',
    )
    const colleague = await account(site, 'editor')
    const current = await account(site)
    const pack = (await current.book()).packs.find((p) => p.netCents === 2000)
    assert.ok(pack)
    const command = () => ({ action: 'create', pack, confirmed: true, requestId: randomUUID() })
    const first = await colleague.submit(command())
    const paid = await colleague.action(first.id, 'pay')
    assert.equal(paid.reconciliation.giftCents, 500)
    assert.equal(paid.reconciliation.availableCents, 2200)
    const { id } = await current.submit(command())
    assert.equal((await current.action(id, 'pay')).reconciliation.giftCents, 1000)
    await current.action(id, 'requestRefund', 1000)
    assert.equal((await current.action(id, 'refund')).reconciliation.giftCents, 1000)
    await current.action(id, 'requestRefund', 1)
    const below = await current.action(id, 'refund')
    assert.equal(below.reconciliation.giftCents, 500)
    assert.equal(below.reconciliation.availableCents, 3199)
    assert.equal((await gifts.status()).committedCents, 500)
    await current.action(id, 'dispute')
    await current.action(id, 'lose')
    assert.equal((await gifts.status()).committedCents, 500)
    assert.equal((await current.action(id, 'win')).reconciliation.giftCents, 500)
    const review = await admin.query<{ decision: string }>(
      'SELECT decision FROM billing.welcome_review WHERE beneficiary=$1',
      [owner.subject],
    )
    assert.equal(review.rows[0]?.decision, 'review')
  } finally {
    await admin.end()
  }
})

await test('parallel signed payments fund one bonus, loss and later win restore only unused credit', async () => {
  await using site = await local({ simulatePayments: true, worker: false })
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    const { org, owner, editor } = site.fixture
    const { book, submit, action } = await account(site)
    const info = await site.db.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const actor = { ...owner, expectedAccess: info.accessRevision }
    const gifts = welcomeGifts(admin, site.db)
    await gifts.configure(1000, 1000, 1000, true)
    assert.equal(
      await gifts.claim(actor, org, await gifts.review(org, owner.subject, 'allow'), true),
      'claimed',
    )
    const initial = await book()
    assert.equal(initial.reconciliation.giftCents, 500)
    assert.equal(initial.reconciliation.availableCents, 200)
    await gifts.configure(1000, 1000, 1000, false)
    const pack = initial.packs.find((p) => p.netCents === 1000)
    assert.ok(pack)
    const create = () => submit({ action: 'create', pack, confirmed: true, requestId: randomUUID() })
    const checkouts = await Promise.all([create(), create()])
    assert.equal((await book()).reconciliation.giftCents, 500)
    await Promise.all(
      checkouts.map(({ id }) => submit({ action: 'pay', id, confirmed: true, version: 0 })),
    )
    const paid = await book()
    assert.equal(paid.reconciliation.giftCents, 1000)
    assert.equal(paid.reconciliation.availableCents, 3000)
    const { rows } = await admin.query<{ id: string }>(
      'SELECT checkout_id AS id FROM billing.welcome_claim WHERE beneficiary=$1',
      [owner.subject],
    )
    const id = rows[0]?.id
    assert.ok(id)
    const other = checkouts.find((p) => p.id !== id)
    assert.ok(other)
    await action(other.id, 'requestRefund', 1000)
    assert.equal((await action(other.id, 'refund')).reconciliation.giftCents, 1000)

    const job = randomUUID()
    const reserve = await admin.query<{ ok: boolean }>(
      "SELECT billing.wallet_reserve($1,'audit',$2,$3,700,0,1,$4) AS ok",
      [org, job, editor.subject, Date.now()],
    )
    assert.equal(reserve.rows[0]?.ok, true)
    const opened = await action(id, 'dispute')
    assert.equal(opened.reconciliation.blockedCents, 1300)
    assert.equal(opened.reconciliation.availableCents, 0)
    await admin.query("SELECT billing.wallet_settle($1,'audit',$2,600,$3)", [org, job, Date.now()])
    assert.equal((await book()).reconciliation.blockedCents, 1400)
    const lost = await action(id, 'lose')
    assert.equal(lost.reconciliation.giftCents, 0)
    assert.equal(lost.reconciliation.debtCents, 0)
    assert.equal((await gifts.status()).committedCents, 1000)
    const won = await action(id, 'win')
    assert.equal(won.reconciliation.giftCents, 400)
    assert.equal(won.reconciliation.availableCents, 1400)

    const open = randomUUID()
    await admin.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,250,0,1,$4)", [
      org,
      open,
      editor.subject,
      Date.now(),
    ])
    await action(id, 'requestRefund', 1)
    const partial = await action(id, 'refund')
    assert.equal(partial.reconciliation.giftCents, 250)
    assert.equal(partial.reconciliation.reservedCents, 250)
    await admin.query("SELECT billing.wallet_settle($1,'audit',$2,50,$3)", [org, open, Date.now()])
    const final = await book()
    assert.equal(final.reconciliation.giftCents, 0)
    assert.equal(final.reconciliation.debtCents, 0)
    assert.equal(final.reconciliation.availableCents, 999)
    assert.equal((await gifts.status()).pendingCents, 650)
    assert.equal((await gifts.status()).committedCents, 650)
    await action(id, 'requestRefund', 999)
    assert.equal((await action(id, 'refund')).reconciliation.balanceCents, 0)
    assert.equal((await action((await create()).id, 'pay')).reconciliation.giftCents, 0)
    assert.equal((await admin.query("SELECT FROM billing.ledger_event WHERE kind='gift'")).rowCount, 2)
  } finally {
    await admin.end()
  }
})
