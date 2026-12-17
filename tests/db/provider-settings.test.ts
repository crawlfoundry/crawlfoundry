// Installation providers on a real RLS database: the upgrade of an existing
// installation, the operator-paid AI meter and its race between requests.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { providerHub, providerKey, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { providerSettings } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'

await test('the provider upgrade keeps every workspace allowance until the operator sets a limit', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('CREATE TABLE app.provider_setting'))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query('COMMIT')
    const now = Date.now()
    const workspaces = [
      [f.a, f.org, f.customerA],
      [f.b, f.org, f.customerB],
    ] as const
    const remaining = async () => {
      const values = []
      for (const [w, team, customer] of workspaces)
        values.push(
          Number(
            (
              await db.query<{ n: string }>('SELECT billing.direct_remaining($1,$2,$3,5000,$4) AS n', [
                w,
                team,
                customer,
                now,
              ])
            ).rows[0]?.n,
          ),
        )
      return values
    }
    const before = await remaining()

    const mine = (await validateHistory(db)).pending[0]
    assert.ok(mine && mine.source.includes('CREATE TABLE app.provider_setting'))
    await db.query('BEGIN')
    await db.query(mine.source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [mine.id, mine.digest])
    await db.query('COMMIT')

    // Without a provider setting nothing changes for any workspace.
    assert.deepEqual(await remaining(), before)
    assert.deepEqual((await db.query<{ v: unknown }>('SELECT app.provider_view() AS v')).rows[0]?.v, {
      items: [],
    })
    // An installation limit caps every workspace together.
    await db.query(
      `INSERT INTO app.provider_setting(kind,settings,sealed,version,price_version,valid_until,updated_at)
       VALUES('dataforseo',$1,'sealed',1,1,$2,$3)`,
      [JSON.stringify({ dailyLimitCents: 70, monthlyLimitCents: 900 }), now + 86400000, now],
    )
    assert.deepEqual(
      await remaining(),
      before.map((value) => Math.min(value, 70)),
    )
  } finally {
    await db.end()
  }
})

await test('operator-paid AI requests reserve their maximum once and never pass the monthly limit', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const service = providerSettingsService(t.app, key, providerHub(t.app, key))
  const ai = (kind: string, monthlyLimitCents: number) => ({
    kind,
    version: 0,
    settings: { models: ['model-one'], eurPerUsd: '0.92', monthlyLimitCents },
    secret: 'sk-test-' + kind + '-0000000000',
  })
  assert.ok((await service.save(owner, ai('openai', 10))).ok)
  assert.ok((await service.save(owner, ai('gemini', 10))).ok)
  const worker = await t.worker()
  try {
    // The worker meters requests as well, because keyword discovery runs
    // there. Both processes share one allowance per provider.
    assert.equal(await providerSettings.reserve(worker, 'anthropic', randomUUID(), 1), 'not_configured')
    const first = randomUUID()
    assert.equal(await providerSettings.reserve(t.app, 'openai', first, 6), 'ok')
    // A retried request is not reserved twice.
    assert.equal(await providerSettings.reserve(t.app, 'openai', first, 6), 'ok')
    assert.equal(await providerSettings.reserve(t.app, 'gemini', first, 1), 'conflict')
    const second = randomUUID()
    assert.equal(await providerSettings.reserve(t.app, 'openai', second, 5), 'limit')
    assert.equal(await providerSettings.settle(t.app, first, 2), true)
    assert.equal(await providerSettings.settle(t.app, first, 1), false)
    assert.equal(await providerSettings.reserve(t.app, 'openai', second, 5), 'ok')
    assert.equal(await providerSettings.reserve(t.app, 'anthropic', randomUUID(), 1), 'not_configured')
    assert.equal(await providerSettings.reserve(t.app, 'openai', randomUUID(), -1), 'conflict')
    const view = await service.view(owner)
    assert.equal(view.items.find((item) => item.kind === 'openai')?.usage.monthCents, 7)
    // The market worker holds only the derived provider key and opens no AI secret.
    const full = providerHub(t.app, key)
    const market = providerHub(worker, { providerKey: providerKey(key) })
    await Promise.all([full.refresh(), market.refresh()])
    assert.ok(full.profile().ai.openai)
    assert.deepEqual(market.profile().ai, {})

    // Two requests race for the last allowance. Exactly one is admitted.
    const raced = await Promise.all([
      providerSettings.reserve(t.app, 'gemini', randomUUID(), 6),
      providerSettings.reserve(t.app, 'gemini', randomUUID(), 6),
    ])
    assert.deepEqual(raced.sort(), ['limit', 'ok'])
    assert.equal((await t.admin.query("SELECT FROM app.provider_usage WHERE kind='gemini'")).rowCount, 1)
  } finally {
    await worker.close()
  }
})
