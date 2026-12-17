import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { organizationService, policy } from '@crawlfoundry/core'
import { organizations, spendLimits, type Principal } from '@crawlfoundry/database'
import { Client } from 'pg'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { setup } from '../setup.ts'
import { disposablePostgres } from '../../tools/postgres.ts'

type System = Awaited<ReturnType<typeof setup>>
function people(t: System) {
  const { owner, editor, reader, other, org } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  const session = async (who: Principal) => {
    const info = await t.app.read(who, (tx) => organizations.info(tx, org))
    assert.ok(info)
    return { who: { ...who, expectedAccess: info.accessRevision }, revision: info.revision }
  }
  const set = async (who: Principal, maximumCents: number | null, zone?: string) => {
    const s = await session(who)
    return service.change(s.who, org, {
      revision: s.revision,
      change: { action: 'monthlyLimit', maximumCents, ...(zone ? { zone } : {}) },
    })
  }
  const read = async (who: Principal) => service.spendLimit((await session(who)).who, org)
  return { service, session, set, read, owner, editor, reader, other, org }
}

await test('every organization starts with the default monthly limit of the definition', async () => {
  await using t = await setup()
  const { read, owner, reader } = people(t)
  const now = Date.now()
  const limit = await read(owner)
  assert.equal(limit.maximumCents, 5000)
  assert.equal(limit.defaultCents, 5000)
  assert.equal(limit.usedCents, 0)
  assert.equal(limit.zone, 'UTC')
  const start = new Date(now)
  assert.equal(limit.windowStart, Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1))
  assert.equal(limit.windowEnd, Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
  assert.equal(limit.canChange, true)
  assert.equal((await read(reader)).canChange, false)
  // The migration and the creation trigger never add a second row.
  await t.admin.query('SELECT billing.apply_default_limits(id) FROM app.organization')
  const rows = await t.admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM billing.budget WHERE kind='organization' AND subject=$1 AND period='monthly'`,
    [t.fixture.org],
  )
  assert.equal(rows.rows[0]?.n, 1)
})

await test('owners and admins raise, lower and lift the monthly limit, members and strangers cannot', async () => {
  await using t = await setup()
  const { service, session, set, read, owner, editor, reader, other, org } = people(t)
  await set(owner, 12000)
  assert.equal((await read(owner)).maximumCents, 12000)
  await assert.rejects(set(reader, 99999), { code: 'forbidden' })
  await assert.rejects(set(editor, 99999), { code: 'forbidden' })
  // Another organization's person neither reads nor changes it.
  await assert.rejects(read(other))
  await assert.rejects(set(other, 99999))
  // The database refuses members even without the service check.
  const member = await t.app.read(reader, (tx) => organizations.info(tx, org))
  assert.ok(member)
  await assert.rejects(
    t.app.write(reader, (tx) =>
      organizations.change(
        tx,
        member,
        { action: 'monthlyLimit', maximumCents: 99999 },
        null,
        () => ({}),
        org,
      ),
    ),
  )
  await t.admin.query(
    "UPDATE app.membership SET role='admin',scope='all',level='manage',billing=true WHERE organization_id=$1 AND user_id=$2",
    [org, editor.subject],
  )
  await set(editor, 3000, 'Europe/Berlin')
  const berlin = await read(editor)
  assert.equal(berlin.maximumCents, 3000)
  assert.equal(berlin.zone, 'Europe/Berlin')
  assert.equal(berlin.canChange, true)
  // Midnight in Berlin is 22:00 or 23:00 UTC of the previous day.
  assert.ok([22, 23].includes(new Date(berlin.windowStart).getUTCHours()))
  assert.equal(new Date(berlin.windowStart + 3 * 3600000).getUTCDate(), 1)
  await set(owner, null)
  assert.equal((await read(owner)).maximumCents, null)
  await assert.rejects(set(owner, 100, 'Mars/Olympus'))
  const changes = (await service.activity((await session(owner)).who, org, 1)).events
    .filter((e) => e.action === 'monthlyLimit')
    .map((e) => [e.before, e.after])
  assert.deepEqual(changes.sort(), [
    ['12000', '3000'],
    ['3000', 'none'],
    ['5000', '12000'],
  ])
})

await test('a new month closes the old one and starts from open reservations only', async () => {
  await using t = await setup()
  const { read, owner, org } = people(t)
  const budget = await t.admin.query<{ id: string }>(
    `SELECT id FROM billing.budget WHERE kind='organization' AND subject=$1 AND period='monthly'`,
    [org],
  )
  const id = budget.rows[0]!.id
  const now = new Date()
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
  const previous = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)
  await t.admin.query(
    `INSERT INTO billing.counter(budget,"window",reserved,consumed) VALUES($1,'monthly',300,4200)`,
    [id],
  )
  await t.admin.query('UPDATE billing.period_state SET started_at=$2 WHERE budget=$1', [id, previous])
  // Readers see the new month before the worker rolled it.
  assert.equal((await read(owner)).usedCents, 300)
  const worker = await t.worker()
  try {
    assert.ok((await spendLimits.rollPeriods(worker)) >= 1)
    assert.equal(await spendLimits.rollPeriods(worker), 0)
  } finally {
    await worker.close()
  }
  const counter = await t.admin.query(
    `SELECT reserved,consumed FROM billing.counter WHERE budget=$1 AND "window"='monthly'`,
    [id],
  )
  assert.deepEqual(counter.rows, [{ reserved: 300, consumed: 0 }])
  const closed = await t.admin.query(
    'SELECT started_at::bigint AS s,ended_at::bigint AS e,consumed::int AS c FROM billing.period_close WHERE budget=$1',
    [id],
  )
  assert.deepEqual(closed.rows, [{ s: String(previous), e: String(start), c: 4200 }])
  assert.equal((await read(owner)).usedCents, 300)
})

await test('the monthly limit upgrade keeps stored limits and adds the default once', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes("'daily','monthly','lifetime'"))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    const daily = randomUUID()
    await db.query(
      `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES ($1,'organization',$2,'cents','daily',700)`,
      [daily, f.org],
    )
    await db.query(
      `INSERT INTO billing.counter(budget,"window",reserved,consumed) VALUES ($1,$2,20,30)`,
      [daily, String(Math.floor(Date.now() / 86400000))],
    )
    await db.query('COMMIT')
    const { pending: rest } = await validateHistory(db)
    await db.query('BEGIN')
    for (const { id, source, digest } of rest) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query('COMMIT')
    const budgets = await db.query<{ period: string; maximum: number; state: boolean }>(
      `SELECT b.period,b.maximum,p.budget IS NOT NULL AS state FROM billing.budget b
       LEFT JOIN billing.period_state p ON p.budget=b.id
       WHERE b.kind='organization' AND b.subject=$1 ORDER BY b.period`,
      [f.org],
    )
    assert.deepEqual(budgets.rows, [
      { period: 'daily', maximum: 700, state: false },
      { period: 'monthly', maximum: 5000, state: true },
    ])
    const counter = await db.query(`SELECT reserved,consumed FROM billing.counter WHERE budget=$1`, [
      daily,
    ])
    assert.deepEqual(counter.rows, [{ reserved: 20, consumed: 30 }])
    const orgs = await db.query<{ missing: number }>(
      `SELECT count(*)::int AS missing FROM app.organization o WHERE NOT EXISTS(SELECT FROM billing.budget b
         WHERE b.kind='organization' AND b.subject=o.id::text AND b.period='monthly')`,
    )
    assert.equal(orgs.rows[0]?.missing, 0)
  } finally {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
  }
})
