import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { BankCommand, ContinueConnectBook, StatementCommand } from '@crawlfoundry/contracts/bank'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { setup } from '../setup.ts'
import { cloudBank } from '../cloud-funding.ts'
import { connectDeposit } from '../connect-installation.ts'

const email = 'owner@demo.example'
const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const accountHash = hash('payer')
const bank = () => ({
  id: randomUUID(),
  bankReference: hash(randomUUID()),
  evidenceHash: hash(randomUUID()),
})
const half = { grossCents: 595, netCents: 500, taxCents: 95, feeCents: 0 }
const original = { grossCents: 1190, netCents: 1000, taxCents: 190, feeCents: 23 }
const scope = { accountHash, channel: 'cloud', currency: 'EUR', mode: 'live' } as const

await test('a simulated payer cannot accept or check live bank receipts', async () => {
  await using t = await setup()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  const common = { ...scope, epoch: t.epoch, organization: t.fixture.org, workspace: t.fixture.a }
  const entry = bank()
  await assert.rejects(
    maintain(
      t.urls.migrate,
      t.epoch,
      ContinueConnectBook.parse({
        ...common,
        action: 'continue-connect-book',
        channel: 'connect',
        email,
        confirmed: true,
        grant: randomUUID(),
        agreement: randomUUID(),
        sourceEpoch: randomUUID(),
        fromMs: 1,
        untilMs: 2,
        statementHash: hash('demo'),
        evidenceHash: entry.evidenceHash,
      }),
    ),
    /fresh Connect pairing/,
  )
  await assert.rejects(
    maintain(
      t.urls.migrate,
      t.epoch,
      BankCommand.parse({
        action: 'record-payment',
        email,
        confirmed: true,
        entry: {
          ...common,
          ...entry,
          paymentId: entry.id,
          ...original,
          kind: 'payment',
          basis: 'payment',
          taxVersion: 'v1',
          linked: null,
          bookedAtMs: Date.now(),
        },
      }),
    ),
  )
  await assert.rejects(
    maintain(
      t.urls.migrate,
      t.epoch,
      StatementCommand.parse({ action: 'check-statement', email, ...common, fromMs: 1, untilMs: 2 }),
    ),
  )
})

await test('manual EUR evidence isolates Cloud and Connect, freezes a return and settles a prior order through a chargeback', async () => {
  // A live copy follows the rules for real money.
  await using pg = await sharedPostgres()
  const { urls, epoch } = await pg.live('connect-cloud')
  const { owner, org, a, foreignOrg } = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => db.end())
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await assert.rejects(
    cloudBank(urls.migrate, {
      organization: org,
      workspace: a,
      epoch,
      priceVersion: 2,
      accountId: randomUUID(),
    }).approve(),
    { code: '42501' },
  )
  await db.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const at = Date.now() - 1_000
  const common = { ...scope, epoch, organization: org, workspace: a }
  const data = { ...common, taxVersion: 'manual-1', bookedAtMs: at, linked: null }
  const record = (entry: object, identity = email) =>
    maintain(
      urls.migrate,
      epoch,
      BankCommand.parse({ action: 'record-payment', email: identity, confirmed: true, entry }),
    )
  const read = (channel: 'cloud' | 'connect', extra: object = {}) =>
    maintain(
      urls.migrate,
      epoch,
      StatementCommand.parse({
        action: 'check-statement',
        email,
        ...common,
        channel,
        fromMs: at,
        untilMs: at + 86400000,
        ...extra,
      }),
    )
  const wallet = async () =>
    (
      await db.query<{ balance: number; reserved: number; debt: number }>(
        "SELECT balance,reserved,(billing.reconciliation($1,$2)->>'debtCents')::integer AS debt FROM billing.wallet WHERE organization_id=$1",
        [org, Date.now()],
      )
    ).rows[0]!
  const cloud = bank()
  const payment = {
    ...data,
    ...cloud,
    ...original,
    kind: 'payment',
    basis: 'payment',
    paymentId: cloud.id,
  }
  await assert.rejects(record(payment, 'guest@studio.example'))
  await assert.rejects(record({ ...payment, organization: foreignOrg }))
  await assert.rejects(read('cloud', { organization: foreignOrg }))
  const repeated = await Promise.all([record(payment), record(payment)])
  assert.deepEqual(repeated.map((x) => ('status' in x ? x.status : null)).sort(), ['recorded', 'same'])
  await assert.rejects(record({ ...payment, feeCents: 22 }))
  const duplicate = randomUUID()
  await assert.rejects(record({ ...payment, id: duplicate, paymentId: duplicate }))
  assert.deepEqual(await wallet(), { balance: 0, reserved: 0, debt: 0 })
  const mandatory = {
    ...data,
    ...bank(),
    ...half,
    kind: 'refund',
    basis: 'mandatory',
    paymentId: cloud.id,
    cumulativeGrossCents: 595,
  }
  await assert.rejects(record({ ...mandatory, accountHash: hash('another payer') }))
  await assert.rejects(record({ ...mandatory, channel: 'connect' }))
  await assert.rejects(record({ ...mandatory, netCents: 501, taxCents: 94 }))
  await record(mandatory)
  await assert.rejects(record({ ...mandatory, ...bank() }))
  assert.deepEqual(await wallet(), { balance: 0, reserved: 0, debt: 0 })
  const cloudRead = await read('cloud')
  assert.ok('entries' in cloudRead && cloudRead.entries.length === 2)
  const other = await read('cloud', { accountHash: hash('another payer') })
  assert.ok('known' in other && !other.known)
  const { grant, paymentId, credit, reserve } = await connectDeposit(db, {
    org,
    epoch,
    accountHash,
    actor: owner.subject,
    at,
  })
  await assert.rejects(credit(cloud.bankReference), { code: '23505' })
  await credit(hash('connect-original'))
  const funds = async () =>
    (
      await db.query<{ remaining: number | null }>(
        'SELECT billing.connect_funds(g,$2)::integer AS remaining FROM billing.connect_grant g WHERE g.id=$1',
        [grant, Date.now()],
      )
    ).rows[0]?.remaining
  assert.equal(await funds(), 1000)
  const base = { ...data, channel: 'connect', paymentId, ...half }
  const dispute = { ...base, ...bank(), kind: 'hold', basis: 'dispute' }
  await record(dispute)
  const frozen = await read('connect')
  assert.ok('openHolds' in frozen && frozen.openHolds === 1)
  assert.equal(await funds(), null)
  const release = { ...dispute, ...bank(), kind: 'release', linked: dispute.id }
  await assert.rejects(record({ ...release, linked: randomUUID() }))
  await record(release)
  await assert.rejects(record({ ...release, ...bank() }))
  assert.equal(await funds(), 1000)
  const hold = { ...base, ...bank(), kind: 'hold', basis: 'voluntary' }
  await record(hold)
  assert.equal(await funds(), null)
  const refund = {
    ...base,
    ...bank(),
    kind: 'refund',
    basis: 'voluntary',
    linked: hold.id,
    cumulativeGrossCents: 595,
  }
  await assert.rejects(record({ ...refund, linked: null }))
  await assert.rejects(record({ ...refund, cumulativeGrossCents: 1190 }))
  await record(refund)
  await record(refund)
  assert.equal(await funds(), 500)
  const sale = await reserve()
  await assert.rejects(record({ ...hold, ...bank() }))
  const loss = {
    ...base,
    ...bank(),
    kind: 'chargeback',
    basis: 'dispute',
    cumulativeGrossCents: 1190,
    feeCents: 1500,
  }
  await record(loss)
  assert.equal(await funds(), null)
  assert.deepEqual(await wallet(), { balance: 400, reserved: 400, debt: 400 })
  await db.query("SELECT billing.wallet_settle($1,'connect',$2,300,$3)", [org, sale, Date.now()])
  assert.deepEqual(await wallet(), { balance: 0, reserved: 0, debt: 300 })
  assert.equal(await funds(), null)
  const won = { ...base, ...bank(), kind: 'reinstate', basis: 'dispute', linked: loss.id }
  await assert.rejects(record({ ...won, linked: refund.id }))
  await record(won)
  await assert.rejects(record({ ...won, ...bank() }))
  assert.deepEqual(await wallet(), { balance: 200, reserved: 0, debt: 0 })
  assert.equal(await funds(), 200)
  const before = await wallet()
  const statement = await read('connect')
  assert.ok('entries' in statement)
  assert.equal(statement.entries.length, 4)
  assert.ok(statement.entries.every((e) => e.valid === true))
  assert.deepEqual(await read('connect'), statement)
  assert.deepEqual(await wallet(), before)
  assert.deepEqual(await read('cloud'), cloudRead)
  await assert.rejects(db.query('UPDATE billing.bank_entry SET tax=1'), { code: '55000' })
  await assert.rejects(db.query('DELETE FROM billing.bank_entry'), { code: '55000' })
  // The shared book is open here. Pausing the installation closes it, and no service role opens it.
  await db.query('SELECT billing.lock_book($1)', [org])
  await db.query('BEGIN')
  await db.query('UPDATE app.installation SET paused=true')
  await assert.rejects(db.query('SELECT billing.lock_book($1)', [org]), { code: '42501' })
  await db.query('ROLLBACK')
  for (const url of [urls.app, urls.worker]) {
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      await assert.rejects(client.query('SELECT * FROM billing.bank_entry'), { code: '42501' })
      await assert.rejects(client.query('SELECT * FROM billing.connect_handoff'), { code: '42501' })
      await assert.rejects(client.query('SELECT * FROM billing.connect_continuation'), { code: '42501' })
      for (const internal of ['connect_book_hash', 'lock_book', 'lock_wallet'])
        await assert.rejects(client.query(`SELECT billing.${internal}($1)`, [org]), { code: '42501' })
      await assert.rejects(client.query('SELECT billing.record_bank_entry(NULL,NULL)'), {
        code: '42501',
      })
    } finally {
      await client.end()
    }
  }
})
