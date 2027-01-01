// Installation providers on a real RLS database: the upgrade of an existing
// installation, the operator-paid AI meter and its race between requests.
import assert from 'node:assert/strict'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { chatAvailability, chatSettings, policy } from '@crawlfoundry/core'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import {
  standardModels,
  installationMeter,
  installationVisibility,
  providerHub,
  providerKey,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { organizations, providerSettings } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { setup } from '../setup.ts'
import { modelProbe } from '../visibility-model.ts'
import { platformGateway, platformModels } from '../../packages/core/src/providers/agent-models.ts'
import { AiProviderKind, ProviderKind, ProviderSetups } from '@crawlfoundry/contracts/provider-settings'

await test('the provider upgrade keeps every workspace allowance until the operator sets a limit', async () => {
  await using pg = await sharedPostgres()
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
  const service = providerSettingsService(t.app, key, hub, ({ url }) =>
    Promise.resolve(
      JSON.stringify(
        url.includes('googleapis.com')
          ? { models: [{ name: 'models/gemini-2.5-flash-lite' }] }
          : { data: [{ id: 'gpt-6-luna' }] },
      ),
    ),
  )
  const ai = (kind: string, monthlyLimitCents: number) => ({
    kind,
    version: 0,
    settings: {
      models: [kind === 'openai' ? 'gpt-6-luna' : 'gemini-2.5-flash-lite'],
      eurPerUsd: '0.92',
      monthlyLimitCents,
    },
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
    const report = await operatorBoardService(t.app).figures(owner, {
      from: Date.now() - 86400000,
      until: Date.now() + 86400000,
    })
    assert.partialDeepStrictEqual(
      report.products.find((row) => row.product === 'openai'),
      {
        channel: 'selfhost',
        supplierCents: 2,
        openMaximumCents: 5,
        revenueCents: 0,
        marginCents: -2,
      },
    )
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
  const service = providerSettingsService(t.app, key, hub, () =>
    Promise.resolve(JSON.stringify({ status_code: 20000 })),
  )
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

await test('operator-only local Google preflight and sealed, versioned storage', async () => {
  await using t = await setup()
  const { owner, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const secret = 'never-echo-this-value'
  const kind = 'google'
  const clientId = 'first.apps.googleusercontent.com'
  const settings = { clientId, testing: true }
  const input = { kind, version: 0, settings, secret }
  const hub = providerHub(t.app, key, { origin: 'http://localhost:3101' })
  let probes = 0
  let response = new ProviderResponse(400, '{"error":"invalid_grant"}')
  const service = providerSettingsService(
    t.app,
    key,
    hub,
    () => assert.fail('Unexpected provider check'),
    ({ url, body }) => {
      probes++
      assert.equal(url, 'https://oauth2.googleapis.com/token')
      const form = new URLSearchParams(body)
      assert.equal(form.get('grant_type'), 'authorization_code')
      assert.equal(form.get('client_id'), clientId)
      assert.equal(form.get('code'), 'invalid-authorization-code')
      assert.equal(form.get('redirect_uri'), 'http://localhost:3101/api/v1/google/callback')
      assert.ok(form.get('client_secret') === (probes === 1 ? secret : 'never-echo-replacement'))
      return Promise.reject(response)
    },
  )
  for (const actor of [
    other,
    { kind: 'api', client: 'fixture', digest: 'f'.repeat(64), resource: 'fixture' },
  ] as const) {
    await assert.rejects(service.setup(actor, kind), { code: 'forbidden' })
    await assert.rejects(service.preview(actor, { kind, clientId }), { code: 'forbidden' })
    await assert.rejects(service.save(actor, input), { code: 'forbidden' })
  }
  const preview = await service.preview(owner, { kind, clientId: 'client.example' })
  assert.equal(preview.setup.steps.find((s) => s.id === 'client')?.reason, 'invalid_client')
  assert.deepEqual(preview.setup.steps.find((s) => s.id === 'callback')?.copy[0], {
    id: 'callback',
    value: 'http://localhost:3101/api/v1/google/callback',
  })
  const unsafe = providerSettingsService(
    t.app,
    key,
    providerHub(t.app, key, { origin: 'http://app.example' }),
  )
  assert.equal((await unsafe.setup(owner, kind)).steps[0]?.reason, 'redirect_mismatch')
  assert.deepEqual(await unsafe.save(owner, input), { ok: false, issue: 'invalid' })
  const offline = providerSettingsService(
    t.app,
    key,
    providerHub(t.app, key, { origin: 'https://app.example', external: false }),
  )
  assert.equal(
    (await offline.setup(owner, kind)).steps.find((step) => step.id === 'external')?.reason,
    'external_disabled',
  )
  await assert.rejects(offline.save(owner, input), { code: 'not_configured' })
  const callback = 'https://localhost:9876/custom'
  const local = providerSettingsService(
    t.app,
    key,
    providerHub(t.app, key, { origin: 'http://127.0.0.1:3101', localGoogle: { callback } }),
  )
  assert.equal((await local.setup(owner, kind)).steps[0]?.copy[0]?.value, callback)
  assert.equal(probes, 0)
  const result = await service.save(owner, input)
  assert.ok(result.ok)
  assert.equal(probes, 1)
  assert.equal(result.settings.items[0]?.hint, null)
  assert.equal(hub.profile().google?.testing, true)
  const worker = await t.worker()
  try {
    assert.equal(
      (await providerSettings.runtime(worker)).some((row) => row.kind === kind),
      false,
    )
  } finally {
    await worker.close()
  }
  const status = await service.setup(owner, kind)
  assert.equal(status.steps.find((s) => s.id === 'login')?.state, 'open')
  assert.deepEqual(status.steps.find((s) => s.id === 'client')?.copy, [
    { id: 'source', value: 'stored' },
  ])
  assert.equal(status.steps.filter((s) => s.copy.some((x) => x.id === 'library')).length, 3)
  assert.doesNotMatch(
    JSON.stringify([result, status, await service.view(owner)]),
    /never-echo|"alue"|sealed|clientSecret/,
  )
  const row = (
    await t.admin.query<{ sealed: string }>(
      "SELECT sealed FROM app.provider_setting WHERE kind='google'",
    )
  ).rows[0]
  assert.ok(row?.sealed && !row.sealed.includes(secret))
  const unchanged = async (sealed: string) =>
    (
      await t.admin.query<{ same: boolean }>(
        "SELECT sealed=$1 AND version=1 AS same FROM app.provider_setting WHERE kind='google'",
        [sealed],
      )
    ).rows[0]?.same
  for (const [failure, issue] of [
    [
      new ProviderResponse(401, '{"error":"invalid_client","error_description":"never-echo"}'),
      'invalid_client',
    ],
    [new ProviderResponse(503), 'check_unavailable'],
    [new ProviderResponse(400, '{"error":"unknown"}'), 'check_inconclusive'],
  ] as const) {
    response = failure
    const denied = await service.save(owner, { ...input, version: 1, secret: 'never-echo-replacement' })
    assert.deepEqual(denied, { ok: false, issue })
    const after = await service.setup(owner, kind)
    assert.doesNotMatch(JSON.stringify(after), /never-echo/)
    const client = after.steps.find((step) => step.id === 'client')
    assert.equal(client?.state, 'failed')
    assert.equal(client?.reason, issue)
    assert.ok(client?.checkedAt)
    assert.ok(hub.profile().google?.clientSecret === secret)
    assert.equal(await unchanged(row.sealed), true)
  }
  assert.equal(probes, 4)
  assert.deepEqual(
    await service.save(owner, {
      kind,
      version: 1,
      settings: { ...settings, clientId: 'second.apps.googleusercontent.com' },
    }),
    { ok: false, issue: 'secret_required' },
  )
  assert.equal(probes, 4)
  await assert.rejects(service.remove(other, { kind, version: 1, confirmed: true }), {
    code: 'forbidden',
  })
  assert.ok((await service.remove(owner, { kind, version: 1, confirmed: true })).ok)
  assert.equal(hub.profile().google, undefined)
  const rights = await t.admin.query<{ readable: boolean; writable: boolean }>(
    "SELECT has_table_privilege('cf_app','app.oauth_check','SELECT') readable,has_function_privilege('cf_worker','app.observe_oauth(text,text,text,uuid,int,text,text)','EXECUTE') writable",
  )
  assert.deepEqual(rights.rows, [{ readable: false, writable: false }])
})

await test('a free account check is part of saving and a rejected key never replaces working access', async () => {
  await using t = await setup()
  const { owner, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  let calls = 0
  const service = providerSettingsService(t.app, key, hub, ({ url }) => {
    calls++
    assert.equal(url, 'https://api.seranking.com/v1/account/subscription')
    if (calls > 1) return Promise.reject(new ProviderResponse(401))
    return Promise.resolve(JSON.stringify({ subscription_info: { status: 'active', units_left: 1 } }))
  })
  const input = {
    kind: 'seranking',
    version: 0,
    secret: randomUUID(),
    settings: { eurPer1000Units: '0.18', dailyLimitCents: 100, monthlyLimitCents: 1000 },
  }
  await assert.rejects(service.save(other, input), { code: 'forbidden' })
  assert.equal(calls, 0)
  const result = await service.save(owner, input)
  assert.ok(result.ok)
  const item = result.settings.items.find((row) => row.kind === 'seranking')
  assert.ok(item?.testedAt)
  assert.equal(item.testOutcome, 'ok')
  assert.equal(calls, 1)
  await assert.rejects(service.save(owner, { ...input, version: 1, secret: randomUUID() }), {
    code: 'invalid_request',
  })
  assert.deepEqual((await service.view(owner)).items, result.settings.items)
  await hub.refresh()
  assert.equal(hub.profile().seranking?.apiKey, input.secret)
  const before = await service.setup(owner, 'seranking')
  assert.deepEqual(
    before.steps.map((s) => s.state),
    ['done', 'done', 'done'],
  )
  assert.ok(
    (
      await service.save(owner, {
        ...input,
        version: 1,
        secret: undefined,
        settings: { ...input.settings, dailyLimitCents: 0 },
      })
    ).ok,
  )
  const after = await service.setup(owner, 'seranking')
  assert.equal(after.steps[0]?.checkedAt, before.steps[0]?.checkedAt)
  assert.deepEqual(
    after.steps.map((s) => s.state),
    ['done', 'done', 'open'],
  )
  assert.equal(calls, 2)
})

await test('operator setup reads saved evidence for every provider without making requests', async () => {
  await using t = await setup()
  const { owner, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  let calls = 0
  let status = 0
  let answer: string | undefined
  let balance = 20
  let reply = 20000
  let management = false
  let reads = 0
  let during: (() => Promise<void>) | undefined
  const db = {
    ...t.app,
    read: ((actor, run) => {
      reads++
      return t.app.read(actor, run)
    }) as typeof t.app.read,
  }
  const hub = providerHub(db, key)
  const service = providerSettingsService(db, key, hub, async ({ url }) => {
    calls++
    await during?.()
    if (status) throw new ProviderResponse(status, answer)
    if (url.endsWith('/appendix/user_data'))
      return JSON.stringify({ status_code: reply, tasks: [{ result: [{ money: { balance } }] }] })
    if (url.endsWith('/account/subscription'))
      return JSON.stringify({ subscription_info: { status: 'active', units_left: balance } })
    if (url.endsWith('/key'))
      return JSON.stringify({
        data: { limit: 20, limit_remaining: balance, is_management_key: management },
      })
    if (url.startsWith('https://api.anthropic.com/'))
      return JSON.stringify({ data: [{ id: standardModels.anthropic }], has_more: false })
    if (url.startsWith('https://api.perplexity.ai/')) throw new ProviderResponse(422)
    if (url.includes('chromeuxreport')) throw new ProviderResponse(404)
    return modelProbe({ url })
  })
  const machine = { client: 'fixture', digest: 'f'.repeat(64), resource: 'fixture' }
  for (const actor of [other, { kind: 'api', ...machine }, { kind: 'mcp', ...machine }] as const) {
    await assert.rejects(service.setups(actor), { code: 'forbidden' })
    await assert.rejects(service.setup(actor, 'openai'), { code: 'forbidden' })
    await assert.rejects(
      service.github(actor, () => assert.fail('Unexpected broker call')),
      { code: 'forbidden' },
    )
  }
  const empty = ProviderSetups.parse(await service.setups(owner))
  assert.deepEqual(empty.map((s) => s.provider).sort(), [...ProviderKind.options].sort())
  assert.ok(empty.every((s) => s.checkedAt === null))
  assert.equal(calls, 0)
  const limits = { dailyLimitCents: 20, monthlyLimitCents: 200 }
  const inputs = [
    {
      kind: 'dataforseo',
      settings: {
        ...limits,
        login: 'user@example.com',
        eurPerUsd: '1',
        keywords: true,
        domainRows: null,
        linkRows: null,
        aiSearch: false,
      },
    },
    { kind: 'seranking', settings: { ...limits, eurPer1000Units: '1' } },
    { kind: 'crux', settings: {} },
    ...AiProviderKind.options.map((kind) => ({
      kind,
      settings: { models: [standardModels[kind]], monthlyLimitCents: 200, eurPerUsd: '1' },
    })),
  ]
  for (const { kind, settings } of inputs) {
    const start: number = calls
    assert.ok((await service.setup(owner, kind)).steps.every((s) => s.state === 'open'))
    assert.equal(calls, start)
    const secret = randomUUID()
    assert.ok((await service.save(owner, { kind, settings, version: 0, secret })).ok, kind)
    const checked: number = calls
    const good = await service.setup(owner, kind)
    assert.equal(good.steps.find((s) => s.id === 'key')?.state, 'done', kind)
    assert.ok(good.steps.find((s) => s.id === 'key')?.checkedAt)
    assert.equal(good.steps.find((s) => s.id === 'limits')?.state, kind === 'crux' ? undefined : 'done')
    if (AiProviderKind.safeParse(kind).success) {
      assert.equal(good.steps.find((s) => s.id === 'models')?.state, 'done', kind)
      // Nobody can complete a balance that the provider does not tell.
      assert.equal(good.steps[0]?.state, 'skipped')
      assert.equal(good.steps[0]?.reason, null)
    } else if (kind !== 'crux') assert.equal(good.steps[0]?.state, 'done')
    assert.equal(calls, checked)
    status = 401
    await assert.rejects(service.save(owner, { kind, settings, version: 1, secret: randomUUID() }), {
      code: 'invalid_request',
      details: { fields: [{ path: 'secret', issue: 'invalid_key' }] },
    })
    assert.deepEqual(await service.setup(owner, kind), good)
    for (const [code, reason, raw] of [
      [401, 'invalid_key'],
      [403, 'blocked'],
      [429, 'unavailable'],
      [429, 'key_limit', '{"error":{"code":"insufficient_quota"}}'],
      [503, 'unavailable'],
    ] as const) {
      status = code
      answer = raw
      await service.test(owner, { kind, version: 1 })
      const before: number = calls
      const failed = await service.setup(owner, kind)
      assert.equal(failed.steps.find((s) => s.state === 'failed')?.reason, reason, kind)
      assert.equal(calls, before)
    }
    status = 0
    await service.test(owner, { kind, version: 1 })
  }
  balance = 0
  for (const kind of ['dataforseo', 'seranking', 'openrouter'])
    await service.test(owner, { kind, version: 1 })
  const before: number = calls
  reads = 0
  const overview = ProviderSetups.parse(await service.setups(owner))
  assert.equal(reads, 2)
  assert.equal(calls, before)
  for (const kind of ['dataforseo', 'seranking']) {
    const row = overview.find((s) => s.provider === kind)
    assert.equal(row?.reason, 'balance')
    assert.equal(row?.next, 'account')
    assert.equal(row?.open, 1)
    assert.equal(row?.done, 2)
  }
  assert.equal(overview.find((s) => s.provider === 'openrouter')?.reason, 'key_limit')
  reply = 40104
  await service.test(owner, { kind: 'dataforseo', version: 1 })
  assert.equal((await service.setup(owner, 'dataforseo')).steps[0]?.reason, 'blocked')
  management = true
  await service.test(owner, { kind: 'openrouter', version: 1 })
  assert.equal((await service.setup(owner, 'openrouter')).steps[0]?.reason, 'wrong_organization')
  const github = await service.github(owner, () => Promise.resolve('ready'))
  assert.deepEqual(
    github.steps.map((s) => s.state),
    ['done', 'done', 'open', 'skipped'],
  )
  assert.equal((await service.github(owner)).steps[0]?.reason, 'unavailable')
  assert.equal((await service.github(owner, () => Promise.resolve('setup'))).steps[0]?.state, 'open')
  assert.equal(
    (await service.github(owner, () => Promise.resolve('file'))).steps[0]?.copy[0]?.value,
    'file',
  )
  // An account from before the browser setup has no date.
  await t.admin.query(
    'INSERT INTO app.repository_installation(installation_id,organization_id) VALUES(23,$1)',
    [t.fixture.org],
  )
  const connected = (await service.github(owner, () => Promise.resolve('ready'))).steps[2]
  assert.deepEqual([connected?.state, connected?.checkedAt], ['done', null])
  // A result never reaches a key that was added again with the same version number meanwhile.
  const crux = { kind: 'crux', version: 1 } as const
  during = async () => {
    during = undefined
    assert.ok((await service.remove(owner, { ...crux, confirmed: true })).ok)
    const again = { ...crux, version: 0, settings: {}, secret: randomUUID() }
    assert.ok((await service.save(owner, again)).ok)
    status = 401
  }
  await assert.rejects(service.test(owner, crux), { code: 'conflict' })
  assert.equal((await service.setup(owner, 'crux')).steps[0]?.state, 'done')
})

await test('a limit is stored whatever the provider answers, and a key without credit is never ready', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  let status = 0
  let left = 0
  let during: (() => Promise<void>) | undefined
  const service = providerSettingsService(t.app, key, hub, async ({ url }) => {
    await during?.()
    if (status) throw new ProviderResponse(status)
    if (url.endsWith('/appendix/user_data'))
      return JSON.stringify({ status_code: 20000, tasks: [{ result: [{ money: { balance: left } }] }] })
    if (url.endsWith('/account/subscription'))
      return JSON.stringify({ subscription_info: { status: 'active', units_left: left } })
    if (url.endsWith('/key')) return JSON.stringify({ data: { limit: 20, limit_remaining: left } })
    return modelProbe({ url })
  })
  const ai = { models: [standardModels.openrouter], eurPerUsd: '1' }
  const market = {
    ...{ login: 'user@example.com', eurPerUsd: '1', keywords: true },
    ...{ domainRows: null, linkRows: null, aiSearch: false, dailyLimitCents: 5 },
  }
  for (const [kind, rest, drained] of [
    ['openrouter', ai, 'key_limit'],
    ['dataforseo', market, 'balance'],
    ['seranking', { eurPer1000Units: '1', dailyLimitCents: 5 }, 'balance'],
  ] as const) {
    let version = 0
    let limit = 900
    const save = (secret?: string) =>
      service.save(owner, {
        ...{ kind, version, settings: { ...rest, monthlyLimitCents: limit } },
        ...(secret && { secret }),
      })
    const stored = async () => {
      const item = (await service.view(owner)).items.find((entry) => entry.kind === kind)
      assert.ok(item)
      assert.equal(item.settings.monthlyLimitCents, limit, kind)
      return [item.version, item.testOutcome, item.testReason ?? null]
    }
    const opened = () => {
      const { dataforseo, seranking, ai: models } = hub.profile()
      return kind === 'dataforseo'
        ? dataforseo?.password
        : (kind === 'seranking' ? seranking : models.openrouter)?.apiKey
    }
    // The key is right, only its account is empty.
    ;[status, left] = [0, 0]
    const first = randomUUID()
    assert.ok((await save(first)).ok, kind)
    version = 1
    assert.deepEqual(await stored(), [1, 'unavailable', drained])
    assert.equal(opened(), first)
    const setupOf = async () => (await service.setup(owner, kind)).steps
    assert.ok((await setupOf()).some((step) => step.state === 'failed' && step.reason === drained))
    if (kind === 'openrouter') {
      assert.equal(hub.profile().ai.openrouter?.agentReady, false)
      const gateway = platformGateway(hub.profile, () => assert.fail('Unexpected inference'))
      assert.equal(gateway.eurPerUsd?.(), null)
      assert.equal(gateway.open({ provider: 'crawlfoundry', model: platformModels[1].model }), null)
    }
    // The lower limit counts before the provider answers.
    for (const [code, reason] of [
      [0, drained],
      [503, 'unavailable'],
      [401, 'invalid_key'],
    ] as const) {
      status = code
      limit -= 100
      during = async () => {
        during = undefined
        const { rows } = await t.admin.query<{ cents: number }>(
          "SELECT (settings->>'monthlyLimitCents')::int AS cents FROM app.provider_setting WHERE kind=$1",
          [kind],
        )
        assert.equal(rows[0]?.cents, limit)
      }
      assert.ok((await save()).ok, kind + ' ' + code)
      assert.equal(during, undefined)
      version++
      assert.deepEqual(await stored(), [version, code === 401 ? 'auth' : 'unavailable', reason])
      assert.equal(opened(), first)
    }
    // Only a new key can be refused. The old one stays with everything known about it.
    const before = await stored()
    for (const [code, error, reason] of [
      [401, 'invalid_request', 'invalid_key'],
      [403, 'invalid_request', 'blocked'],
      [503, 'unavailable', 'unavailable'],
    ] as const) {
      status = code
      const fields = [{ path: 'secret', issue: reason }]
      await assert.rejects(save(randomUUID()), { code: error, details: { fields } })
      assert.deepEqual(await stored(), before)
      assert.equal(opened(), first)
    }
    ;[status, left] = [0, 20]
    assert.ok((await save()).ok)
    version++
    assert.deepEqual(await stored(), [version, 'ok', null])
    // A key that works is not asked again.
    status = 503
    limit = 0
    assert.ok((await save()).ok)
    version++
    assert.deepEqual(await stored(), [version, 'ok', null])
  }
  // The source without a key is stored as well while it cannot be reached.
  const direct = { kind: 'autocomplete', version: 0, settings: { mode: 'direct' } }
  const answer = await service.save(owner, direct)
  assert.ok(answer.ok)
  assert.equal(answer.settings.items.find((i) => i.kind === 'autocomplete')?.testReason, 'unavailable')
})

await test('only a self-hosted operator can probe and replace a local chat endpoint', async () => {
  await using t = await setup()
  const { owner, editor } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key, { origin: 'http://localhost:3101' })
  const endpoint = { host: '192.168.10.8', port: 11434, model: 'own' }
  const input = { version: 0, endpoint }
  let probes = 0
  let tools = false
  const service = providerSettingsService(t.app, key, hub, (request) => {
    probes++
    if (request.method === 'GET')
      return Promise.resolve('{"data":[{"id":"own","max_model_len":128000}]}')
    const call = { index: 0, id: 'tool', type: 'function', function: { name: 'check', arguments: '{}' } }
    const delta = tools ? { tool_calls: [call] } : { content: 'no tools' }
    const event = JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'stop' }] })
    return new Promise<string>((resolve) => {
      request.onChunk!(Buffer.from('data: ' + event + '\n\ndata: [DONE]\n\n'))
      resolve('')
    })
  })
  const cloud = providerSettingsService({ ...t.app, serviceMode: 'cloud' }, key, hub, () =>
    Promise.reject(new Error('Unexpected cloud probe')),
  )
  await assert.rejects(cloud.localChat(owner, input), { code: 'forbidden' })
  await assert.rejects(service.localChat(editor, input), { code: 'forbidden' })
  await assert.rejects(service.localChat(editor), { code: 'forbidden' })
  assert.equal(probes, 0)
  await assert.rejects(service.localChat(owner, input), { code: 'not_configured' })
  assert.equal((await service.localChat(owner)).endpoint, null)
  tools = true
  const result = await service.localChat(owner, input)
  assert.deepEqual(result, { version: 1, endpoint, contextTokens: 128000 })
  assert.deepEqual(await service.localChat(owner), result)
  const { a, org } = t.fixture
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const actor = { ...owner, expectedAccess: info.accessRevision }
  const available = await chatSettings(t.app, actor, org)
  assert.ok(available.models.includes('local'))
  assert.ok(!JSON.stringify(available).includes(endpoint.host))
  const saved = await chatSettings(t.app, actor, org, {
    enabled: true,
    revision: info.revision,
    fast: 'local',
    deep: 'local',
    retentionDays: 90,
    conversationCents: 10,
    organizationMonthlyCents: 50,
  })
  assert.deepEqual(saved.ready, { fast: true, deep: true })
  assert.deepEqual(await chatAvailability(t.app, editor, a), {
    workspaceId: a,
    fast: 'local',
    deep: 'local',
  })
  await assert.rejects(service.localChat(owner, input), { code: 'conflict' })
  assert.equal(probes, 3)
  assert.deepEqual(await service.localChat(owner, { version: 1, endpoint: null }), {
    version: 2,
    endpoint: null,
    contextTokens: null,
  })
  assert.deepEqual(await chatAvailability(t.app, editor, a), { workspaceId: a, fast: null, deep: null })
})
