// What the operator sees of bought checks: open orders, the proof for a recovery, the invoice.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { recoveryCheckSql, requireRecoveryReady } from '../../deploy/backup-readiness.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { setup } from '../setup.ts'

const email = 'owner@demo.example'
type Db = Pick<Client, 'query'>

// A real check over the supplier account of the operator, accepted now, for at most 17 cents.
async function order(db: Db, org: string, actor: string, site: string | null = null) {
  const id = randomUUID()
  await db.query(
    `INSERT INTO jobs.check_order(id,organization_id,workspace_id,customer_id,epoch,actor,kind,input,payer,channel,scope_key,
       price_version,eur_per_usd,external_usd,external_cents,maximum_cents,daily_cents,simulated,state,created_at,expires_at,accepted_at)
     SELECT $1,$2,$3::uuid,(SELECT customer_id FROM app.workspace WHERE id=$3::uuid),i.epoch,$4,'links','{}','operator','selfhost',$5,
       1,0.92,0.18,17,0,500,false,'accepted',$6,$6::bigint+600000,$6 FROM app.installation i`,
    [id, org, site, actor, 'a'.repeat(64), Date.now()],
  )
  return id
}
const call = (db: Db, id: string, step: number, usd: string, task: string, state = 'stored') =>
  db.query(
    `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,task,closed_at)
     VALUES($1,'links',$2,0.06,$3,$4,$5,$6,$3)`,
    [id, step, Date.now(), state, usd, task],
  )
const settle = (db: Db, id: string) =>
  db.query(
    `UPDATE jobs.check_order o SET state='settled',settled_at=$2,charged_cents=0,
       supplier_usd=(SELECT coalesce(sum(k.actual_usd),0) FROM jobs.check_call k WHERE k.order_id=o.id) WHERE o.id=$1`,
    [id, Date.now()],
  )

await test('an open check stops a handoff, and a settled one changes its proof', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch } = await testDatabase(pg)
  const f = await seed(urls.migrate, epoch, { passwordHash: secret() })
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    await db.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
    const targetEpoch = randomUUID()
    const roles = async () =>
      (await maintain(urls.migrate, epoch, { action: 'recovery-roles', targetEpoch })) as {
        fingerprint: string
      }
    const pending = async () =>
      (await maintain(urls.migrate, epoch, { action: 'status' })) as {
        pending: number
        checkPending?: number
      }
    // The replay of a backup has no app. It reads one word from a read-only connection.
    const replay = async () => {
      const [row] = (await db.query<{ recovery: string }>(recoveryCheckSql)).rows
      assert.ok(row)
      return row.recovery
    }
    assert.equal(await replay(), 'ok')
    const before = await roles()
    const idle = await pending()
    assert.equal(idle.checkPending, undefined)
    const id = await order(db, f.org, f.owner.subject)
    const open = await pending()
    assert.deepEqual([open.checkPending, open.pending], [1, idle.pending + 1])
    await assert.rejects(roles(), /domain checks/)
    await db.query('BEGIN READ ONLY')
    assert.equal(await replay(), 'check')
    await db.query('ROLLBACK')
    assert.throws(() => requireRecoveryReady('check'), /Reconcile pending domain checks/)
    // A backup from before the checks has no such table and is read all the same.
    await db.query('BEGIN')
    await db.query('ALTER TABLE jobs.check_order RENAME TO check_order_later')
    assert.equal(await replay(), 'ok')
    await db.query('ROLLBACK')
    assert.partialDeepStrictEqual(
      await maintain(urls.migrate, epoch, {
        action: 'retire',
        targetEpoch,
        fingerprint: before.fingerprint,
      }),
      { retired: false },
    )
    await call(db, id, 1, '0.06', randomUUID())
    await settle(db, id)
    assert.equal(await replay(), 'ok')
    const settled = await roles()
    assert.notEqual(settled.fingerprint, before.fingerprint)
    // A late receipt changes the cost of the operator, so an older proof no longer counts.
    await db.query('UPDATE jobs.check_call SET actual_usd=0.05 WHERE order_id=$1', [id])
    assert.notEqual((await roles()).fingerprint, settled.fingerprint)
  } finally {
    await db.end()
  }
})

await test('the invoice check compares every request, for a website or for the organization', async () => {
  await using t = await setup()
  const { owner, org, a } = t.fixture
  const now = Date.now()
  const scope = { organization: org, workspace: a, fromMs: now - 60000, untilMs: now + 3600000 }
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const check = async (items: { id: string; usd: string }[], extra: { checks?: true } = {}) => {
    const total = items.reduce((sum, item) => sum + Math.round(Number(item.usd) * 100), 0) / 100
    return compareInvoice(
      Invoice.parse({
        ...scope,
        ...extra,
        currency: 'USD',
        totalUsd: String(total),
        items: items.map(({ id, usd }) => ({
          provider: 'dataforseo',
          externalId: id,
          amountUsd: usd,
        })),
      }),
      await maintain(t.urls.migrate, t.epoch, { action: 'check-invoice', email, ...scope, ...extra }),
    )
  }
  const [first, second, refused, unbilled] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const site = await order(t.admin, org, owner.subject, a)
  await call(t.admin, site, 1, '0.06', first)
  await settle(t.admin, site)
  const free = await order(t.admin, org, owner.subject)
  await call(t.admin, free, 1, '0.06', second)
  await call(t.admin, free, 2, '0.02', refused, 'refused')
  // Stated at zero cost, so no invoice names it.
  await call(t.admin, free, 3, '0', unbilled, 'refused')
  assert.ok(
    (await check([{ id: second, usd: '0.06' }], { checks: true })).findings.some(
      (finding) => finding.issue === 'pending',
    ),
  )
  await settle(t.admin, free)

  const bySite = await check([{ id: first, usd: '0.06' }])
  assert.deepEqual(bySite.findings, [])
  // 0.06 USD × 0.92 = 5.52 cents, rounded up.
  assert.deepEqual(
    bySite.orders.map((row) => [
      row.source,
      row.operatorCents,
      row.invoicedUsd,
      row.walletCapturedCents,
    ]),
    [['check', 6, '0.06', 0]],
  )
  const byTeam = await check(
    [
      { id: second, usd: '0.06' },
      { id: refused, usd: '0.02' },
    ],
    { checks: true },
  )
  assert.deepEqual(byTeam.findings, [])
  assert.deepEqual(
    byTeam.orders.map((row) => [row.source, row.operatorCents, row.invoicedUsd]),
    [['check', 8, '0.08']],
  )
  // A line of the other scope belongs to no order here.
  const mixed = await check([{ id: first, usd: '0.06' }], { checks: true })
  const hash = createHash('sha256').update(first).digest('hex')
  assert.ok(
    mixed.findings.some((f) => f.issue === 'missing_receipt' && f.receipt === 'dataforseo:' + hash),
  )
  assert.throws(() => Invoice.parse({ ...scope, grant: randomUUID(), checks: true }))
})
