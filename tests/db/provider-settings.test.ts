// Installation providers on a real RLS database: the upgrade of an existing
// installation, the operator-paid AI meter and its race between requests.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import {
  installationMeter,
  installationVisibility,
  providerHub,
  providerKey,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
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
  const hub = providerHub(t.app, key)
  const service = providerSettingsService(t.app, key, hub)
  const ai = (kind: string, monthlyLimitCents: number) => ({
    kind,
    version: 0,
    settings: { models: ['model-one'], eurPerUsd: '0.92', monthlyLimitCents },
    secret: 'sk-test-' + kind + '-0000000000',
  })
  assert.ok((await service.save(owner, ai('openai', 10))).ok)
  assert.ok((await service.save(owner, ai('gemini', 10))).ok)
  await hub.refresh()
  const config = installationVisibility(hub.profile())
  const openai = config.openai?.binding
  const gemini = config.gemini?.binding
  assert.ok(openai && gemini)
  assert.equal(openai.priceVersion, openai.version)
  assert.equal(openai.validUntil, null)
  const meter = installationMeter(t.app)
  const available = (amount: number) =>
    t.app.entry((tx) => providerSettings.available('openai', amount, openai, tx))
  assert.equal(await available(10), true)
  assert.equal(await available(11), false)
  const worker = await t.worker()
  try {
    // The worker meters requests as well, because keyword discovery runs
    // there. Both processes share one allowance per provider.
    assert.equal(await providerSettings.reserve(worker, 'anthropic', randomUUID(), 1), 'not_configured')
    const first = randomUUID()
    assert.equal(await meter.reserve('openai', first, 6), 'conflict')
    assert.equal(await meter.reserve('openai', first, 6, gemini), 'conflict')
    assert.equal(
      await meter.reserve('openai', first, 6, { ...openai, version: openai.version + 1 }),
      'conflict',
    )
    assert.equal(
      await meter.reserve('openai', first, 6, { ...openai, priceVersion: openai.priceVersion + 1 }),
      'conflict',
    )
    assert.equal(
      await meter.reserve('openai', first, 6, { ...openai, validUntil: Date.now() + 10000 }),
      'conflict',
    )
    assert.equal(await meter.reserve('openai', first, 6, openai), 'ok')
    assert.equal(await meter.current?.('openai', first, 6, openai), true)
    assert.equal(await meter.current?.('openai', first, 7, openai), false)
    assert.equal(await meter.current?.('openai', randomUUID(), 6, openai), false)
    assert.equal(await meter.current?.('openai', first, 6, gemini), false)
    assert.equal(await available(5), false)
    // A retried request is not reserved twice.
    assert.equal(await meter.reserve('openai', first, 6, openai), 'ok')
    assert.equal(await meter.reserve('openai', first, 5, openai), 'conflict')
    assert.equal(await meter.reserve('gemini', first, 1, gemini), 'conflict')
    const second = randomUUID()
    assert.equal(await meter.reserve('openai', second, 5, openai), 'limit')
    assert.equal(await providerSettings.settle(t.app, first, 7), false)
    assert.equal(await available(5), false)
    assert.equal(await providerSettings.settle(t.app, first, 2), true)
    assert.equal(await meter.current?.('openai', first, 6, openai), false)
    assert.equal(await meter.reserve('openai', first, 6, openai), 'conflict')
    assert.equal(await providerSettings.settle(t.app, first, 1), false)
    assert.equal(await available(5), true)
    assert.equal(await meter.reserve('openai', second, 5, openai), 'ok')
    await assert.rejects(
      t.admin.query('UPDATE app.provider_usage SET maximum_cents=7 WHERE id=$1', [second]),
    )
    assert.deepEqual(
      (await t.admin.query('SELECT visibility_binding FROM app.provider_usage WHERE id=$1', [second]))
        .rows,
      [{ visibility_binding: openai }],
    )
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
      meter.reserve('gemini', randomUUID(), 6, gemini),
      providerSettings.reserve(worker, 'gemini', randomUUID(), 6, gemini),
    ])
    assert.deepEqual(raced.sort(), ['limit', 'ok'])
    assert.equal((await t.admin.query("SELECT FROM app.provider_usage WHERE kind='gemini'")).rowCount, 1)
    assert.ok((await service.save(owner, { ...ai('openai', 20), version: 1 })).ok)
    assert.equal(await available(1), false)
    assert.equal(await meter.current?.('openai', second, 5, openai), false)
    assert.equal(await meter.reserve('openai', randomUUID(), 1, openai), 'conflict')
    assert.equal(await meter.reserve('openai', second, 5, openai), 'conflict')
    assert.equal(await providerSettings.settle(t.app, second, 3), true)
    const raw = new Client({ connectionString: t.urls.app })
    await raw.connect()
    try {
      await assert.rejects(
        raw.query("SELECT app.reserve_provider_usage('openai',gen_random_uuid(),1)"),
        { code: '42501' },
      )
    } finally {
      await raw.end()
    }
  } finally {
    await worker.close()
  }
})

await test('AI search price binding rejects disabled, expired and replaced grants and shares a daily ceiling', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const service = providerSettingsService(t.app, key, hub)
  const save = async (version: number, aiSearch: boolean) => {
    const result = await service.save(owner, {
      kind: 'dataforseo',
      version,
      settings: {
        login: 'test@studio.example',
        eurPerUsd: '1',
        keywords: true,
        domainRows: null,
        linkRows: null,
        aiSearch,
        dailyLimitCents: 10,
        monthlyLimitCents: 1000,
      },
      secret: 'test-fixture-credential',
    })
    assert.ok(result.ok)
    await hub.refresh()
    const current = hub.profile().dataforseo
    assert.ok(current)
    return providerSettings.priceBinding(current)
  }
  const meter = installationMeter(t.app)
  const capacity = (amount: number, grant: ReturnType<typeof providerSettings.priceBinding>) =>
    t.app.entry((tx) => providerSettings.available('dataforseo', amount, grant, tx))
  const disabled = await save(0, false)
  assert.equal(installationVisibility(hub.profile()).dataforseo, undefined)
  assert.equal(await capacity(1, disabled), false)
  assert.equal(await meter.reserve('dataforseo', randomUUID(), 1, disabled), 'conflict')
  const active = await save(1, true)
  assert.deepEqual(installationVisibility(hub.profile()).dataforseo?.binding, active)
  assert.ok(active.validUntil && active.validUntil > Date.now())
  assert.equal(await capacity(10, active), true)
  assert.equal(await capacity(11, active), false)
  assert.equal(await meter.reserve('dataforseo', randomUUID(), 1, disabled), 'conflict')
  const ref = randomUUID()
  assert.equal(await meter.reserve('dataforseo', ref, 6, active), 'ok')
  assert.equal(await meter.current?.('dataforseo', ref, 6, active), true)
  assert.equal(await meter.reserve('dataforseo', randomUUID(), 5, active), 'limit')
  assert.equal(await capacity(5, active), false)
  await t.admin.query("UPDATE app.provider_setting SET valid_until=1 WHERE kind='dataforseo'")
  const expired = { ...active, validUntil: 1 }
  assert.equal(await capacity(1, expired), false)
  assert.equal(await meter.current?.('dataforseo', ref, 6, active), false)
  assert.equal(await meter.reserve('dataforseo', randomUUID(), 1, expired), 'conflict')
  assert.equal(await meter.reserve('dataforseo', ref, 6, active), 'conflict')
  assert.equal(await meter.settle(ref, 3), true)
  assert.ok((await service.remove(owner, { kind: 'dataforseo', version: 2, confirmed: true })).ok)
  const recreated = await save(0, true)
  assert.notEqual(recreated.grantId, active.grantId)
  const forged = { ...recreated, grantId: active.grantId }
  assert.equal(await meter.reserve('dataforseo', randomUUID(), 1, forged), 'conflict')
  assert.equal(await capacity(7, recreated), true)
  assert.equal(await capacity(8, recreated), false)
})
