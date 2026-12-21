import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { dashboard, policy, importKeywords } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { hashPassword } from '@crawlfoundry/server/auth'
import { recoveryProofs, RoleEvidence } from '../deploy/recovery-roles.ts'
import { configuredConnect } from '../packages/core/src/connect-live.ts'
import { recordSupplierContract } from '../packages/database/src/supplier-contract.ts'
import { disposablePostgres } from '../tools/postgres.ts'

type Command = Parameters<typeof maintain>[2]
const email = 'owner@demo.example'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

export function profile<T extends { id: string; origin: string; epoch: string }>(
  raw: T,
  send?: Transport,
) {
  return configuredConnect(raw, raw.id, raw.origin, raw.epoch, send)
}

export async function installation(
  resources: AsyncDisposableStack,
  serviceMode: 'connect-local' | 'connect-cloud',
  password?: string,
) {
  // Non-sample databases on two independent, disposable loopback clusters.
  const pg = resources.use(await disposablePostgres())
  const connections = resources.use(new AsyncDisposableStack())
  const urls = await pg.developer(true)
  const epoch = randomUUID()
  // Upgrade the empty predecessor in place. The populated source is later
  // restored into a separate database through the actual recovery flow.
  if (process.env.CF_TEST_UPGRADE === '1') await migrate(urls.migrate, epoch, policy, { baseline: true })
  await migrate(urls.migrate, epoch, policy, { serviceMode })
  const fixture = await seed(
    urls.migrate,
    epoch,
    password ? { passwordHash: await hashPassword(password) } : {},
  )
  const db = await openDatabase({ url: urls.app, role: 'app', epoch, policy, serviceMode })
  connections.defer(() => db.close())
  const sql = new Client({ connectionString: urls.migrate })
  await sql.connect()
  connections.defer(() => sql.end())
  assert.equal(
    (await sql.query<{ sample: boolean }>('SELECT billing.test_profile() AS sample')).rows[0]?.sample,
    false,
  )
  const data = await dashboard(db, fixture.owner)
  const { org, owner, a } = fixture
  const team = data.directory?.organizations.find((row) => row.organizationId === org)
  const workspace = data.sites.find((row) => row.workspaceId === a)
  assert.ok(team && workspace)
  const actor = { ...owner, expectedAccess: workspace.accessRevision }
  async function worker() {
    const instance = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy, serviceMode })
    connections.defer(() => instance.close())
    return instance
  }
  async function add(phrases: string[], member = actor, workspaceId = a) {
    const { ids } = await importKeywords(db, member, workspaceId, {
      market: 'DE',
      language: 'de',
      device: 'mobile',
      engine: 'google',
      location: null,
      source: 'manual',
      list: null,
      maximumCents: 0,
      tracked: true,
      entries: phrases.map((phrase) => ({ phrase, topic: null })),
    })
    return ids.map((id) => ({ id, version: 0 }))
  }
  const call = (command: Command) => maintain(urls.migrate, epoch, command)
  // TEMPLATE needs a quiescent source. Only these private loopback databases
  // can be cloned. Restore invalidates the copied sessions and pairings.
  async function copy(name: 'cf_stale' | 'cf_successor' | 'cf_lost' = 'cf_successor') {
    await connections.disposeAsync()
    const backupAt = Date.now()
    const admin = new URL(urls.migrate)
    assert.equal(admin.hostname, '127.0.0.1')
    assert.equal(admin.pathname, '/cf_development')
    admin.pathname = '/postgres'
    admin.username = 'test_admin'
    admin.password = pg.ownerPassword
    const root = new Client({ connectionString: admin.href })
    await root.connect()
    try {
      await root.query('CREATE DATABASE ' + name + ' OWNER cf_migrate TEMPLATE cf_development')
      await root.query('REVOKE ALL ON DATABASE ' + name + ' FROM PUBLIC')
      await root.query('GRANT CONNECT ON DATABASE ' + name + ' TO cf_auth, cf_app, cf_worker')
    } finally {
      await root.end()
    }
    const destination = (source: string) => {
      const url = new URL(source)
      url.pathname = '/' + name
      return url.href
    }
    const target = {
      app: destination(urls.app),
      worker: destination(urls.worker),
      auth: destination(urls.auth),
      migrate: destination(urls.migrate),
    }
    const targetEpoch = await restore(target.migrate, policy, serviceMode)
    const run = (command: Command) => maintain(target.migrate, targetEpoch, command)
    const cash = new Client({ connectionString: target.migrate })
    await cash.connect()
    resources.defer(() => cash.end())
    const roles = async () => {
      const snapshot = RoleEvidence.parse({
        mode: 'source',
        sourceEpoch: epoch,
        roles: await call({ action: 'recovery-roles', targetEpoch }),
      })
      assert.equal(snapshot.mode, 'source')
      return snapshot
    }
    const prepare = async (password: string) => {
      const snapshot = await roles()
      const proof = { email, ...recoveryProofs(snapshot, org) }
      const resume = {
        action: 'resume',
        backupAt,
        reconciled: true,
        hash: await hashPassword(password),
        ...proof,
      } as const
      const retire = { action: 'retire', targetEpoch, fingerprint: snapshot.roles.fingerprint } as const
      await run({ action: 'preflight', ...proof })
      return { resume, retire }
    }
    return { epoch: targetEpoch, urls: target, sql: cash, call: run, roles, prepare, fixture }
  }
  return {
    call,
    copy,
    urls,
    db,
    sql,
    epoch,
    fixture,
    worker,
    actor,
    add,
    admin: { ...owner, expectedAccess: team.accessRevision },
  }
}

export async function connectDeposit(
  db: Client,
  scope: {
    org: string
    epoch: string
    accountHash: string
    actor: string
    at: number
    agreement?: string
    installation?: string
  },
) {
  const {
    org,
    epoch,
    accountHash,
    actor,
    at,
    agreement = randomUUID(),
    installation = randomUUID(),
  } = scope
  const grant = randomUUID()
  const paymentId = randomUUID()
  await db.query(
    `INSERT INTO billing.connect_grant(id,agreement_id,account_hash,agreement_until,side,organization_id,
   approver,incarnation,epoch,installation,key_hash,price_version,daily_limit,issued_at,expires_at,redeemed_at)
  SELECT $1,$2,$3,$4,'cloud',$5,user_id,incarnation,$6,$7,$8,2,500,$9,$4,$9 FROM app.membership
   WHERE user_id=$10 AND organization_id=$5`,
    [
      grant,
      agreement,
      accountHash,
      at + 3600000,
      org,
      epoch,
      installation,
      createHash('sha256').update(grant).digest('hex'),
      at,
      actor,
    ],
  )
  const credit = (reference: string) =>
    db.query('SELECT billing.connect_credit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)', [
      org,
      epoch,
      grant,
      agreement,
      paymentId,
      reference,
      createHash('sha256').update(paymentId).digest('hex'),
      'EUR',
      1000,
      1190,
      190,
      23,
      'manual-1',
      at,
    ])
  async function reserve() {
    await licenseConnect(db, { epoch, fixture: { org } }, grant, agreement)
    const sale = randomUUID()
    await db.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state)
   VALUES($1,$2,$3,$4,400,400,$5,'sent')`,
      [sale, grant, randomUUID(), hash('sale'), at + 10],
    )
    const reservation = await db.query<{ ok: boolean }>(
      "SELECT billing.wallet_reserve($1,'connect',$2,$3,400,400,2,$4) AS ok",
      [org, sale, actor, at + 10],
    )
    assert.equal(reservation.rows[0]?.ok, true)
    return sale
  }
  return { grant, agreement, installation, paymentId, credit, reserve }
}

export function connectPayment() {
  const id = randomUUID()
  const receipt = {
    id,
    paymentId: id,
    kind: 'payment',
    reference: randomUUID(),
    netCents: 100,
    grossCents: 119,
    taxCents: 19,
    feeCents: 3,
    taxVersion: 'manual-1',
    bookedAtMs: Date.now(),
  }
  return { ...receipt, evidenceHash: hash(JSON.stringify(receipt)) }
}

export async function fund(
  cash: Client,
  cloud: Awaited<ReturnType<typeof installation>>,
  grant: string,
  agreement: string,
  payment = connectPayment(),
) {
  const command = 'SELECT billing.connect_credit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS id'
  const args = [
    cloud.fixture.org,
    cloud.epoch,
    grant,
    agreement,
    payment.id,
    hash(payment.reference),
    payment.evidenceHash,
    'EUR',
    payment.netCents,
    payment.grossCents,
    payment.taxCents,
    payment.feeCents,
    payment.taxVersion,
    payment.bookedAtMs,
  ]
  const insert = (values = args) => cash.query<{ id: string }>(command, values)
  const changed = (index: number, value: string | number) =>
    args.map((item, i) => (index === i ? value : item))
  const app = new Client({ connectionString: cloud.urls.app })
  await app.connect()
  try {
    await assert.rejects(app.query(command, args), { code: '42501' })
  } finally {
    await app.end()
  }
  await assert.rejects(insert(changed(1, randomUUID())), { code: '42501' })
  await assert.rejects(insert(changed(7, 'USD')), { code: '42501' })
  await assert.rejects(insert(changed(10, 18)), { code: '42501' })
  await cash.query('BEGIN')
  try {
    await cash.query('SELECT billing.opening($1,100,1,$2)', [cloud.fixture.org, Date.now()])
    await cash.query('SELECT billing.adjust_wallet($1,100)', [cloud.fixture.org])
    await assert.rejects(insert(), { code: '23514' })
  } finally {
    await cash.query('ROLLBACK')
  }
  const paid = await insert()
  assert.deepEqual((await insert()).rows, paid.rows)
  await assert.rejects(insert(changed(4, randomUUID())), { code: '23505' })
  await assert.rejects(insert(changed(6, 'c'.repeat(64))), { code: '23505' })
  assert.equal((await cash.query('SELECT FROM billing.connect_payment')).rowCount, 1)
  await assert.rejects(
    cash.query('UPDATE billing.connect_payment SET bank_reference=$1', ['9'.repeat(64)]),
    { code: '55000' },
  )
  await assert.rejects(
    cash.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,1,1,1,$4)", [
      cloud.fixture.org,
      randomUUID(),
      cloud.fixture.owner.subject,
      Date.now(),
    ]),
    { code: '42501' },
  )
  const postings = await cash.query(
    "SELECT debit,credit,t.cents,e.gross,e.tax,e.fee,e.currency FROM billing.ledger_transfer t JOIN billing.ledger_event e ON t.event_id=e.id WHERE e.kind='paid'",
  )
  assert.deepEqual(postings.rows, [
    { debit: 'source', credit: 'available', cents: 100, gross: 119, tax: 19, fee: 3, currency: 'EUR' },
  ])
  return licenseConnect(cash, cloud, grant, agreement)
}

export async function licenseConnect(
  cash: Client,
  cloud: { epoch: string; fixture: { org: string } },
  grant: string,
  agreement: string,
) {
  const {
    rows: [binding],
  } = await cash.query<{ account_hash: string; installation: string }>(
    'SELECT account_hash,installation FROM billing.connect_grant WHERE id=$1',
    [grant],
  )
  assert.ok(binding)
  const licensed = async () => {
    await cash.query('BEGIN')
    try {
      await cash.query("SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',$2,true)", [
        cloud.epoch,
        policy,
      ])
      return (
        await cash.query<{ ok: boolean }>(
          'SELECT billing.connect_licensed(g) AS ok FROM billing.connect_grant g WHERE g.id=$1',
          [grant],
        )
      ).rows[0]?.ok
    } finally {
      await cash.query('ROLLBACK')
    }
  }
  assert.equal(await licensed(), false)
  let contract = ''
  for (const channel of ['wallet', 'connect'] as const) {
    contract = await recordSupplierContract(
      cash,
      {
        mode: 'connect-cloud',
        epoch: cloud.epoch,
        organizationId: cloud.fixture.org,
        workspaceId: null,
        accountHash: binding.account_hash,
        recipient: binding.installation,
        channel,
        product: 'keywordMetrics',
        supplier: 'dataforseo',
        reference: agreement,
        expiresAt: Date.now() + 3600000,
      },
      hash('Local Connect fixture ' + cloud.epoch + channel),
    )
    assert.equal(await licensed(), channel === 'connect')
  }
  return contract
}
