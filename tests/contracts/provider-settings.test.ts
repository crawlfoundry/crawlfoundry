// Installation providers saved by the operator. Secrets stay sealed and never
// reach a browser, a log or the application role. The DataForSEO account
// funds every workspace through derived grants under the installation limits.
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  ProviderResult,
  ProviderSettings,
  SuggestionSetting,
  ProviderSetups,
  ProviderSetup,
  GithubSetup,
} from '@crawlfoundry/contracts/provider-settings'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { Stored } from '@crawlfoundry/contracts/documents'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { featureClient, ok } from '../features.ts'

const password = 'dfs-secret-password-7f3e'
const apiKey = 'sk-openai-secret-0000-9c1d'

async function operatorClient(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1'
  const { identity } = Dashboard.parse(
    await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
  )
  const headers = {
    origin: t.origin,
    cookie,
    'X-Crawl-Session': identity.session,
    'content-type': 'application/json',
  }
  const get = (suffix: '' | '/suggestions' = '') =>
    fetch(root + '/operator/providers' + suffix, { headers })
  const post = (suffix: '' | '/test' | '/remove' | '/suggestions', body: unknown) =>
    fetch(root + '/operator/providers' + suffix, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  const save = async (body: unknown) => ProviderResult.parse(await (await post('', body)).json())
  const setup = (path: string) => fetch(root + '/operator/' + path + '/setup', { headers })
  const steps = (kind: string) => fetch(root + '/operator/providers/setup/' + kind, { headers })
  return { get, post, save, steps, setup }
}

function captureLogs() {
  const lines: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const saved = methods.map((name) => console[name].bind(console))
  for (const name of methods)
    console[name] = (...args: unknown[]) => {
      lines.push(args.map((value) => (value instanceof Error ? value.stack : String(value))).join(' '))
    }
  return {
    lines,
    [Symbol.dispose]: () => methods.forEach((name, i) => (console[name] = saved[i] as never)),
  }
}

const dataforseo = (version: number, limits: { day: number; month: number }, rate = '1') => ({
  kind: 'dataforseo',
  version,
  settings: {
    login: 'api@studio.example',
    eurPerUsd: rate,
    keywords: true,
    domainRows: null,
    linkRows: null,
    aiSearch: false,
    dailyLimitCents: limits.day,
    monthlyLimitCents: limits.month,
  },
})

await test('only the operator manages providers and no secret leaves the server', async () => {
  using logs = captureLogs()
  await using t = await local({ worker: false, providers: { externalSend: modelProbe } })
  const db = new Client({ connectionString: t.urls.migrate })
  await db.connect()
  try {
    const owner = await operatorClient(t, 'owner')
    const editor = await operatorClient(t, 'editor')
    const openai = {
      kind: 'openai',
      version: 0,
      settings: {
        models: ['gpt-6-luna', 'gpt-6.2-sol'],
        eurPerUsd: '0.92',
        monthlyLimitCents: 2000,
      },
      secret: apiKey,
    }
    // Owning an organization does not make anyone the installation operator.
    await expectProblem(await owner.get(), 403)
    await expectProblem(await owner.post('', openai), 403)
    await expectProblem(await owner.get('/suggestions'), 403)
    await expectProblem(await owner.post('/suggestions', { enabled: false }), 403)
    await expectProblem(
      await fetch(t.origin + '/api/v1/operator/providers', {
        headers: readHeaders(t.fixture.grant),
      }),
      403,
    )
    await db.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
    await expectProblem(await editor.get(), 403)
    await expectProblem(await editor.post('', openai), 403)
    await expectProblem(await editor.post('/test', { kind: 'openai', version: 1 }), 403)
    await expectProblem(await editor.post('/suggestions', { enabled: false }), 403)
    await expectProblem(await owner.post('/suggestions', { enabled: false, direct: 'google-web' }), 400)
    const setting = async () => SuggestionSetting.parse(await (await owner.get('/suggestions')).json())
    assert.deepEqual(await setting(), { enabled: true, configured: false })
    for (const enabled of [false, true]) {
      const saved = await owner.post('/suggestions', { enabled })
      assert.deepEqual(await saved.json(), { enabled, configured: false })
      assert.deepEqual(await setting(), { enabled, configured: false })
    }

    await expectProblem(await editor.setup('providers'), 403)
    await expectProblem(await editor.steps('openrouter'), 403)
    await expectProblem(await editor.setup('github'), 403)
    const github = GithubSetup.parse(await (await owner.setup('github')).json())
    assert.equal(github.steps.find((s) => s.id === 'webhook')?.state, 'skipped')
    const empty = ProviderSettings.parse(await (await owner.get()).json())
    assert.deepEqual(empty.items, [])
    const saved = await owner.save(openai)
    assert.ok(saved.ok)
    const item = saved.settings.items[0]
    assert.equal(item?.secretSet, true)
    assert.equal(item?.hint, '9c1d')
    const steps = ProviderSetup.parse(await (await owner.steps('openai')).json())
    const overview = ProviderSetups.parse(await (await owner.setup('providers')).json())
    const summary = overview.find((s) => s.provider === 'openai')
    assert.deepEqual(
      steps.steps.map((s) => s.state),
      ['skipped', 'done', 'done', 'done'],
    )
    assert.equal(summary?.done, 3)
    assert.equal(summary?.open, 0)
    assert.equal(summary?.next, null)
    assert.equal(JSON.stringify([overview, steps]).includes('9c1d'), false)
    assert.deepEqual(await owner.save(openai), { ok: false, issue: 'conflict' })
    // Keeping the key needs no secret. A query string is refused.
    const kept = await owner.save({ ...openai, version: 1, secret: undefined })
    assert.ok(kept.ok && kept.settings.items[0]?.version === 2)
    await expectProblem(await fetch(t.origin + '/api/v1/operator/providers?x=1'), 400)

    // A changed DataForSEO login needs the password again.
    assert.ok((await owner.save({ ...dataforseo(0, { day: 500, month: 5000 }), secret: password })).ok)
    const moved = dataforseo(1, { day: 500, month: 5000 })
    assert.deepEqual(
      await owner.save({ ...moved, settings: { ...moved.settings, login: 'evil@other.example' } }),
      { ok: false, issue: 'secret_required' },
    )
    // Invalid input never reaches the database.
    await expectProblem(await owner.post('', { ...openai, version: 2, secret: 'short' }), 400)
    await expectProblem(await owner.post('/remove', { kind: 'openai', version: 2 }), 400)

    // Neither the application nor the worker role can read the sealed values.
    for (const url of [t.urls.app, t.urls.worker]) {
      const role = new Client({ connectionString: url })
      await role.connect()
      try {
        await assert.rejects(role.query('SELECT sealed FROM app.provider_setting'))
        await assert.rejects(role.query('SELECT app.provider_settings()'))
      } finally {
        await role.end()
      }
    }
    const stored = await db.query<{ sealed: string; settings: unknown }>(
      'SELECT sealed,settings FROM app.provider_setting',
    )
    const events = await db.query("SELECT * FROM app.system_event WHERE event LIKE 'provider_%'")
    assert.ok(events.rowCount && events.rowCount >= 3)
    const view = await (await owner.get()).text()
    for (const text of [
      view,
      JSON.stringify(stored.rows),
      JSON.stringify(events.rows),
      logs.lines.join('\n'),
    ]) {
      assert.equal(text.includes(apiKey), false)
      assert.equal(text.includes(password), false)
    }

    const removed = await owner.post('/remove', { kind: 'openai', version: 2, confirmed: true })
    const result = ProviderResult.parse(await removed.json())
    assert.ok(result.ok && result.settings.items.every((row) => row.kind !== 'openai'))
  } finally {
    await db.end()
  }
})

await test('the installation account funds workspaces only within the operator limits', async () => {
  await using site = await local({ worker: false, providers: { externalSend: modelProbe } })
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    const operator = await operatorClient(site, 'owner')
    const first = await operator.save({
      ...dataforseo(0, { day: 100000, month: 100000 }),
      secret: password,
    })
    assert.ok(first.ok)
    const priceVersion = first.settings.items[0]?.priceVersion
    await using t = await orderFixture(exampleRates({ channel: 'selfhost' }), site)
    const spent = async () =>
      Number(
        (await db.query<{ n: string }>('SELECT billing.installation_direct_spent(0) AS n')).rows[0]?.n,
      )

    const q1 = await t.offer(await t.add(['Apfel']))
    assert.equal(q1.maximumCents, 0)
    assert.equal(q1.channel, 'selfhost')
    // A purchase needs an explicit confirmation.
    await expectProblem(
      await t.user.call('keywords/orders', { ...confirmation(q1), confirmed: false }, site.fixture.a, {
        'Idempotency-Key': crypto.randomUUID(),
      }),
      400,
    )
    assert.equal((await t.order(q1)).status, 202)
    const one = await spent()
    assert.ok(one > 0)

    // Changing only a limit keeps open quotes and approvals valid.
    const q2 = await t.offer(await t.add(['Birne']))
    const q3 = await t.offer(await t.add(['Kirsche']))
    const limited = await operator.save(
      dataforseo(1, { day: 2 * one + Math.floor(one / 2), month: 100000 }),
    )
    assert.ok(limited.ok && limited.settings.items[0]?.priceVersion === priceVersion)
    // Two members race for the last allowance. Exactly one purchase fits.
    const statuses = (await Promise.all([t.order(q2), t.order(q3)])).map((r) => r.status).sort()
    assert.deepEqual(statuses, [202, 409])
    assert.equal(await spent(), 2 * one)
    const q4 = await t.offer(await t.add(['Pflaume']))
    assert.equal(q4.availability?.reason, 'limit')
    await expectProblem(await t.order(q4), 409)

    // The monthly limit applies across all days.
    assert.ok((await operator.save(dataforseo(2, { day: 100000, month: 2 * one }))).ok)
    assert.equal((await t.offer(await t.add(['Quitte']))).availability?.reason, 'limit')

    // A changed tariff starts a new price version. An older approval no longer buys.
    const raised = await operator.save(dataforseo(3, { day: 100000, month: 100000 }, '0.9'))
    assert.ok(raised.ok && raised.settings.items[0]?.priceVersion !== priceVersion)
    await expectProblem(await t.order(q4), 409)
    const fresh = await t.offer(await t.add(['Zwetschge']))
    assert.equal(fresh.priceVersion, raised.settings.items[0]?.priceVersion)
    assert.equal((await t.order(fresh)).status, 202)

    // A local search result is bought through the same path. Keyword data stays national.
    const imported = MutationResult.parse(
      await ok(
        await t.user.call('keywords/import', {
          market: 'DE',
          language: 'de',
          device: 'mobile',
          engine: 'google',
          location: 'Munich,Bavaria,Germany',
          source: 'manual',
          list: null,
          maximumCents: 0,
          tracked: true,
          entries: [{ phrase: 'Zahnarzt', topic: null }],
        }),
      ),
    )
    const local = imported.ids.map((id) => ({ id, version: 0 }))
    const localQuote = await t.offer(local, { kind: 'serp', depth: 10, fresh: true })
    assert.equal((await t.order(localQuote)).status, 202)
    await expectProblem(
      await t.user.call('keywords/quotes', {
        kind: 'metrics',
        depth: null,
        fresh: false,
        targets: local,
      }),
      400,
    )

    // Removing the account stops new purchases at once.
    assert.ok((await operator.post('/remove', { kind: 'dataforseo', version: 4, confirmed: true })).ok)
    await expectProblem(
      await t.user.call('keywords/quotes', {
        kind: 'metrics',
        depth: null,
        fresh: false,
        targets: await t.add(['Mirabelle']),
      }),
      409,
      'not_configured',
    )
  } finally {
    await db.end()
  }
})

await test('an operator-paid AI provider runs the Prompt Explorer without a wallet and keeps a receipt', async () => {
  const calls: string[] = []
  const openaiReply = {
    id: 'resp_oai',
    model: 'gpt-6-luna',
    status: 'completed',
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: 'Für Balkone empfehlen wir **GartenHaus**.',
            annotations: [],
          },
        ],
      },
    ],
    usage: { input_tokens: 2000, output_tokens: 300 },
  }
  const visibility = {
    transports: {
      openai: () => {
        calls.push('openai')
        return Promise.resolve(JSON.stringify(openaiReply))
      },
    },
  }
  // The visibility settings accept test transports that the public type leaves out.
  const providers: Record<string, unknown> = { visibility, externalSend: modelProbe }
  await using site = await local({
    worker: false,
    providers,
  })
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    const operator = await operatorClient(site, 'owner')
    const settings = { models: ['gpt-6-luna'], eurPerUsd: '0.92', monthlyLimitCents: 500 }
    assert.ok((await operator.save({ kind: 'openai', version: 0, settings, secret: apiKey })).ok)
    const owner = await featureClient(site, 'owner')
    const call = async (body: unknown) =>
      VisibilityState.parse(await ok(await owner.call('documents/visibility-runs', body)))
    const question = {
      text: 'Welche Gartenmöbel passen auf kleine Balkone?',
      brand: 'GartenHaus',
      market: 'DE',
      language: 'de',
    }
    const quoted = await call({ action: 'explorer-quote', ...question, providers: ['openai'] })
    const quote = quoted.explorationQuote
    assert.ok(quote)
    assert.equal(quoted.wallet.availableCents, 0)
    assert.equal(quote.totalMaximumCents, 0)
    const offer = quoted.offers.find((item) => item.provider === 'openai')
    assert.equal(offer?.payer, 'operator')
    assert.ok((offer?.externalMaximumCents ?? 0) > 0)
    assert.equal(quote.approval.externalMaximumCents, offer?.externalMaximumCents)
    assert.equal(quote.lines[0]?.payer, 'operator')
    assert.equal(quote.affordable, true)
    const run = (preview: typeof quote) => ({
      action: 'explorer-run',
      request: preview.approval.request,
      approval: preview.approval,
      ...question,
      providers: ['openai'],
      profiles: preview.lines.map((l) => l.profile),
      maximumCents: preview.totalMaximumCents,
      priceVersion: preview.priceVersion,
      confirmed: true,
    })
    const buy = run(quote)
    for (const change of [
      { text: 'Andere Anfrage?' },
      { brand: 'Andere Marke' },
      { market: 'AT' },
      { request: crypto.randomUUID() },
      { priceVersion: null },
      { approval: undefined },
      { approval: { ...quote.approval, externalMaximumCents: 0 } },
      { approval: { ...quote.approval, expiresAt: Date.now() + 1_000_000 } },
      { approval: { ...quote.approval, expiresAt: 1 } },
    ])
      await expectProblem(
        await owner.call('documents/visibility-runs', { ...buy, ...change }),
        409,
        'conflict',
      )
    assert.equal(calls.length, 0)
    const executed = await call(buy)
    const replay = await call(buy)
    assert.equal(replay.exploration?.id, executed.exploration?.id)
    assert.equal(calls.length, 1)
    assert.equal(executed.exploration?.state, 'completed')
    assert.equal(executed.exploration?.chargedCents, 0)
    assert.equal(executed.wallet.availableCents, 0)
    const usage = await db.query<{ kind: string; cost_cents: number }>(
      'SELECT kind,cost_cents FROM app.provider_usage',
    )
    assert.equal(usage.rows.length, 1)
    assert.equal(usage.rows[0]?.kind, 'openai')
    assert.ok((usage.rows[0]?.cost_cents ?? 0) > 0)

    // A tracking plan of the operator-paid provider holds no wallet funds.
    const prompt = Stored.parse(
      await ok(
        await owner.call('documents/save', {
          id: crypto.randomUUID(),
          version: null,
          title: 'Balkon',
          maximumCents: 0,
          body: { kind: 'prompt', ...question, tracked: true },
        }),
      ),
    )
    const schedule = {
      action: 'schedule',
      prompt: prompt.id,
      version: prompt.version,
      provider: 'openai',
      previous: null,
      days: 7,
      runs: 3,
    }
    const planQuote = (await call({ action: 'quote', target: schedule })).quote
    assert.ok(planQuote)
    assert.equal(planQuote.approval.externalMaximumCents, quote.approval.externalMaximumCents * 3)
    const planned = await call({
      ...schedule,
      approval: planQuote.approval,
      profile: offer?.profile,
      maximumCents: 0,
      priceVersion: offer?.priceVersion,
      confirmed: true,
    })
    const plan = planned.plans.find((item) => item.provider === 'openai')
    assert.equal(plan?.active, true)
    assert.equal(plan.maximumCents, 0)

    // At the monthly limit the request is never sent.
    const view = ProviderSettings.parse(await (await operator.get()).json())
    const version = view.items.find((item) => item.kind === 'openai')?.version ?? 0
    assert.ok(
      (
        await operator.save({
          kind: 'openai',
          version,
          settings: { ...settings, monthlyLimitCents: 0 },
        })
      ).ok,
    )
    await expectProblem(await owner.call('documents/visibility-runs', buy), 409, 'conflict')
    const refreshed = (await call({ action: 'explorer-quote', ...question, providers: ['openai'] }))
      .explorationQuote
    assert.ok(refreshed && !refreshed.affordable)
    const blocked = await call(run(refreshed))
    assert.equal(calls.length, 1)
    assert.notEqual(blocked.exploration?.state, 'completed')
  } finally {
    await db.end()
  }
})
