import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ProviderModelList, type AiProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { routerSample } from '../visibility-model.ts'
import {
  fetchModels,
  measurementRefresh,
} from '../../packages/core/src/providers/provider-model-lists.ts'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { distantTime } from '../visibility-suppliers.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility.ts'
import { logOutput } from '@crawlfoundry/core/log'
import { ProviderResponse, type ProviderRequest } from '@crawlfoundry/core/providers'
import {
  installationMeter,
  installationVisibility,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { setup, type TestSystem } from '../setup.ts'

const week = 7 * 86400000
function input(kind: AiProviderKind, model: string) {
  return {
    kind,
    version: 0,
    secret: randomUUID(),
    settings: { models: [model], eurPerUsd: '1', monthlyLimitCents: 100 },
  }
}
async function fixture(t: TestSystem, send: (request: ProviderRequest) => Promise<string>) {
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const service = providerSettingsService(t.app, key, hub, send)
  const allow = () => t.admin.query('UPDATE app.provider_model_list SET attempted_at=1')
  return { service, hub, owner, allow }
}
function routing(request: ProviderRequest) {
  const { provider } = JSON.parse(request.body!) as {
    provider: { only: string[]; max_price: { prompt: number } }
  }
  return provider
}

await test('only an operator can get or refresh a list, and free checks never copy provider data into logs', async (ctx) => {
  await using t = await setup()
  const records: string[] = []
  ctx.mock.method(logOutput, 'write', (line: string) => records.push(line))
  const candidate = input('openai', 'gpt-6-luna')
  const seen: ProviderRequest[] = []
  const publicRequests: ProviderRequest[] = []
  let rejected = false
  const { service, owner, hub, allow } = await fixture(t, (request) => {
    if (request.url.startsWith('https://openrouter.ai/')) {
      publicRequests.push(request)
      return Promise.resolve('{"data":[]}')
    }
    seen.push(request)
    if (rejected) return Promise.reject(new ProviderResponse(401, candidate.secret))
    return Promise.resolve(
      JSON.stringify({
        data: [
          { id: 'gpt-6-luna', created: 1786000000, name: candidate.secret },
          { id: 'unknown', created: 1790000000 },
          { id: candidate.secret },
        ],
      }),
    )
  })
  for (const manual of [false, true]) {
    await assert.rejects(service.models(t.fixture.other, 'openai', manual), { code: 'forbidden' })
    await assert.rejects(
      service.models({ kind: 'api', client: 'client', digest: 'x', resource: 'x' }, 'openai', manual),
      { code: 'forbidden' },
    )
  }
  await assert.rejects(service.save(owner, input('openai', 'unknown')), { code: 'invalid_request' })
  assert.equal(seen.length, 0)
  const saved = await service.save(owner, candidate)
  assert.ok(saved.ok)
  assert.equal(saved.settings.items[0]?.testOutcome, 'ok')
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.headers?.authorization, 'Bearer ' + candidate.secret)
  assert.equal(seen[0]?.method, 'GET')
  const list = await service.models(owner, 'openai')
  assert.ok(list.fetchedAt)
  assert.equal(list.nextAt, list.fetchedAt + week)
  assert.deepEqual(
    list.models.map((m) => m.model),
    ['gpt-6-luna'],
  )
  assert.equal(list.models[0]?.createdAt, 1786000000000)
  assert.equal(list.models[0]?.typicalEur, '0.01035')
  assert.equal(list.models[0]?.recommended, true)
  assert.equal(ProviderModelList.safeParse({ ...list, sealed: 'private' }).success, false)
  assert.equal(
    ProviderModelList.safeParse({ ...list, models: [{ ...list.models[0], sealed: 'private' }] }).success,
    false,
  )
  await service.dueModels()
  await assert.rejects(service.models(owner, 'openai', true), { code: 'rate_limited' })
  assert.equal(seen.length, 1)
  await t.admin.query(
    'UPDATE app.provider_model_list SET attempted_at=1,fetched_at=fetched_at-$1::bigint,next_at=next_at-$1::bigint',
    [week],
  )
  await Promise.all([service.dueModels(), service.dueModels()])
  assert.equal(seen.length, 2)
  assert.deepEqual(
    publicRequests,
    Array(2).fill({ url: 'https://openrouter.ai/api/v1/models', method: 'GET' }),
  )
  rejected = true
  await allow()
  const failed = await service.models(owner, 'openai', true)
  assert.equal(failed.problem, 'auth')
  assert.deepEqual(failed.models, list.models)
  await assert.rejects(service.models(owner, 'openai', true), { code: 'rate_limited' })
  await assert.rejects(service.save(owner, { ...candidate, version: 1, secret: randomUUID() }), {
    code: 'invalid_request',
  })
  assert.equal(hub.profile().ai.openai?.apiKey, candidate.secret)
  assert.equal(
    JSON.stringify([saved, list, failed, records, seen.map((r) => r.url)]).includes(candidate.secret),
    false,
  )
})

await test('only complete lists count absences, a successor is suggested and settings are never switched', async () => {
  await using t = await setup()
  const older = 'claude-sonnet-5-5'
  const newer = 'claude-sonnet-5-6'
  const candidate = input('anthropic', older)
  let data = [{ id: older }, { id: newer }, { id: 'claude-haiku-5-5' }]
  let incomplete = false
  const { service, owner, allow, hub } = await fixture(t, () =>
    Promise.resolve(JSON.stringify({ data, has_more: incomplete })),
  )
  assert.ok((await service.save(owner, candidate)).ok)
  const refresh = async () => {
    await allow()
    return service.models(owner, 'anthropic', true)
  }
  const first = await service.models(owner, 'anthropic')
  assert.deepEqual(
    first.models.filter((m) => m.recommended).map((m) => m.model),
    [newer],
  )
  assert.equal(first.models.find((m) => m.model === older)?.state, 'superseded')
  const selection = async () =>
    (await service.setup(owner, 'anthropic')).steps.find((s) => s.id === 'models')
  assert.equal((await selection())?.state, 'done')
  data = [{ id: newer }]
  const once = await refresh()
  assert.notEqual(once.models.find((m) => m.model === older)?.state, 'gone')
  incomplete = true
  const failed = await refresh()
  assert.equal(failed.problem, 'invalid')
  assert.equal(failed.fetchedAt, once.fetchedAt)
  assert.deepEqual(failed.models, once.models)
  incomplete = false
  const gone = (await refresh()).models.find((m) => m.model === older)
  assert.equal(gone?.state, 'gone')
  assert.equal((await selection())?.state, 'open')
  assert.equal(gone?.successor, newer)
  assert.deepEqual(hub.profile().ai.anthropic?.settings.models, [older])
  assert.ok((await service.save(owner, { ...candidate, version: 1, secret: undefined })).ok)
  data = [{ id: older }]
  const back = await refresh()
  assert.equal(back.models[0]?.state, 'offered')
  assert.equal((await selection())?.state, 'done')
  assert.equal(back.models[0]?.recommended, true)
  await t.admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{models}','[\"legacy\"]') WHERE kind='anthropic'",
  )
  const legacy = {
    ...candidate,
    version: 2,
    secret: undefined,
    settings: { ...candidate.settings, models: ['legacy'] },
  }
  assert.ok((await service.save(owner, legacy)).ok)
  await assert.rejects(
    service.save(owner, {
      ...legacy,
      version: 3,
      settings: { ...legacy.settings, models: ['legacy', 'unknown'] },
    }),
    { code: 'invalid_request' },
  )
})

await test('OpenRouter checks the key separately, Gemini reads every page and Perplexity lists locally', async () => {
  await using t = await setup()
  const seen: ProviderRequest[] = []
  const { service, owner, allow } = await fixture(t, (request) => {
    seen.push(request)
    const { url } = request
    if (url.endsWith('/key')) return Promise.resolve('{"data":{"limit":5}}')
    if (url.startsWith('https://openrouter.ai/'))
      return Promise.resolve(
        JSON.stringify({
          data: [
            { id: 'openai/gpt-6-luna' },
            { id: 'unknown/model', pricing: { prompt: '0.000001', completion: '0.000001' } },
          ],
        }),
      )
    if (url.startsWith('https://api.perplexity.ai/')) return Promise.reject(new ProviderResponse(422))
    return Promise.resolve(
      JSON.stringify(
        url.includes('pageToken=two')
          ? { models: [{ name: 'models/gemini-2.5-flash-lite' }] }
          : { models: [{ name: 'models/gemini-3.8-flash' }], nextPageToken: 'two' },
      ),
    )
  })
  const router = input('openrouter', 'openai/gpt-6-luna')
  assert.ok((await service.save(owner, router)).ok)
  assert.equal(seen[0]?.headers?.authorization, 'Bearer ' + router.secret)
  assert.deepEqual(seen[1], { method: 'GET', url: 'https://openrouter.ai/api/v1/models' })
  assert.deepEqual(
    (await service.models(owner, 'openrouter')).models.map((m) => m.model),
    router.settings.models,
  )
  const gemini = input('gemini', 'gemini-2.5-flash-lite')
  await assert.rejects(
    service.save(owner, { ...input('openrouter', 'unknown/model'), version: 1, secret: undefined }),
    { code: 'invalid_request' },
  )
  assert.ok((await service.save(owner, gemini)).ok)
  assert.equal(seen[3]?.headers?.['x-goog-api-key'], gemini.secret)
  assert.deepEqual(
    (await service.models(owner, 'gemini')).models.map((m) => m.model),
    gemini.settings.models,
  )
  await assert.rejects(service.save(owner, { ...input('gemini', 'gemini-3.8-flash'), version: 1 }), {
    code: 'invalid_request',
  })
  assert.ok((await service.save(owner, input('perplexity', 'perplexity/sonar'))).ok)
  await allow()
  const local = await service.models(owner, 'perplexity', true)
  assert.equal(local.via, 'openrouter')
  assert.deepEqual(
    local.models.map((m) => m.model),
    ['perplexity/sonar'],
  )
  assert.deepEqual(seen[4], { method: 'GET', url: 'https://openrouter.ai/api/v1/models' })
  assert.equal(seen.length, 6)
})

await test('a late refresh cannot overwrite the list of a recreated account at the same version', async () => {
  await using t = await setup()
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<string>()
  let calls = 0
  const { service, owner, allow } = await fixture(t, ({ url }) => {
    if (url.startsWith('https://openrouter.ai/')) return Promise.resolve('{"data":[]}')
    if (++calls === 2) {
      started.resolve()
      return pending.promise
    }
    return Promise.resolve('{"data":[{"id":"gpt-6-luna"}]}')
  })
  const setting = input('openai', 'gpt-6-luna')
  assert.ok((await service.save(owner, setting)).ok)
  await allow()
  const refresh = service.models(owner, 'openai', true)
  await started.promise
  assert.ok((await service.remove(owner, { kind: 'openai', version: 1, confirmed: true })).ok)
  assert.ok((await service.save(owner, { ...setting, secret: randomUUID() })).ok)
  pending.resolve('{"data":[{"id":"gpt-6.2-sol"}]}')
  await assert.rejects(refresh, { code: 'conflict' })
  assert.deepEqual(
    (await service.models(owner, 'openai')).models.map((m) => m.model),
    ['gpt-6-luna'],
  )
})
const publicUrl = 'https://openrouter.ai/api/v1/models'
const question = Prompt.parse({
  kind: 'prompt',
  text: 'Welche Möbel passen auf den Balkon?',
  market: 'DE',
  language: 'de',
  brand: 'Garten',
  tracked: true,
})
function publicRow(id: string, name: string, created = 1800000000) {
  return {
    id,
    name,
    created,
    canonical_slug: id + '-20261224',
    architecture: { output_modalities: ['text'] },
    pricing: { prompt: '0.0000001', completion: '0.0000005' },
    context_length: 100000,
    supported_parameters: ['max_tokens', 'tools'],
  }
}
function endpoint(model_id: string, tag: string, prompt = '0.000001') {
  return {
    model_id,
    tag,
    provider_name: tag,
    context_length: 100000,
    supported_parameters: ['max_tokens', 'tools'],
    pricing: {
      prompt,
      completion: '0.000004',
      overrides: [
        {
          min_prompt_tokens: 50000,
          prompt: '0.000002',
          input_cache_write: '0.0000025',
          completion: '0.000008',
        },
      ],
    },
  }
}
const reply = (data: unknown) => Promise.resolve(JSON.stringify({ data }))

await test('a weekly list binds the maker price, tiers and receipt to the approved answer', async () => {
  await using t = await setup()
  const id = 'openai/gpt-7-luna'
  const next = publicRow(id, 'OpenAI: Luna Next')
  let published = false
  let prompt = '0.000001'
  const { service, owner, hub, allow } = await fixture(t, (req) => {
    if (req.url.endsWith('/key')) return reply({ limit: null })
    assert.equal(req.headers, undefined)
    assert.equal(req.method, 'GET')
    if (req.url === publicUrl) return reply([{ id: 'openai/gpt-6-luna' }, ...(published ? [next] : [])])
    assert.equal(req.url, publicUrl + '/' + id + '/endpoints')
    return reply({
      endpoints: [
        endpoint(id, 'azure', '0.0000001'),
        endpoint(id, 'openai/fast', '0.000003'),
        endpoint(id, 'openai', prompt),
      ],
    })
  })
  const initial = input('openrouter', 'openai/gpt-6-luna')
  assert.ok((await service.save(owner, initial)).ok)
  assert.equal((await service.models(owner, 'openrouter')).models.length, 1)
  published = true
  await t.admin.query('UPDATE app.provider_model_list SET attempted_at=1,next_at=1')
  await service.dueModels()
  const list = await service.models(owner, 'openrouter')
  assert.deepEqual(
    list.models.find((m) => m.recommended),
    {
      model: id,
      name: 'Luna Next',
      maker: 'OpenAI',
      createdAt: next.created * 1000,
      typicalEur: '0.01',
      maximumEur: '0.48',
      state: 'offered',
      successor: null,
      recommended: true,
    },
  )
  const selected = {
    ...initial,
    version: 1,
    secret: undefined,
    settings: { ...initial.settings, models: [id], monthlyLimitCents: 1000 },
  }
  assert.ok((await service.save(owner, selected)).ok)
  let calls = 0
  let cost = 0.01
  const registry = createVisibilityRegistry({
    transports: {
      openrouter: (req) => {
        ++calls
        assert.deepEqual(routing(req), {
          only: ['openai'],
          allow_fallbacks: false,
          require_parameters: true,
          max_price: { prompt: 1, completion: 4, request: 0 },
        })
        return Promise.resolve(
          JSON.stringify({
            id: 'gen-123',
            model: next.canonical_slug,
            provider: 'OpenAI',
            choices: [{ finish_reason: 'stop', message: { content: 'Garten hat passende Stühle.' } }],
            usage: { is_byok: false, cost, prompt_tokens: 900, completion_tokens: 50 },
          }),
        )
      },
    },
  })
  const meter = installationMeter(t.app)
  const configure = () => registry.configure(installationVisibility(hub.profile()), meter)
  configure()
  const current = (at = Date.now()) =>
    registry.offersForScope(undefined, 1, at).find((o) => o.provider === 'openrouter')
  const approved = current()!
  assert.equal(approved.maximumUsd, '0.473384')
  assert.equal(approved.unitFeeUsd, '0.007')
  assert.equal(approved.externalMaximumCents, 48)
  assert.equal(current(Date.now() + week * 2 + 1), undefined)
  const ask = () =>
    registry.ask(
      'openrouter',
      question,
      randomUUID(),
      () => Promise.resolve(true),
      undefined,
      approved.profile,
    )
  const answer = await ask()
  assert.equal(answer.kind, 'completed')
  assert.equal(answer.receipt?.costCents, 1)
  cost = 0.48
  assert.partialDeepStrictEqual(await ask(), { kind: 'failed', confirmedUnbilled: false })
  await allow()
  await service.models(owner, 'openrouter', true)
  configure()
  assert.equal(current()?.profile, approved.profile)
  prompt = '0.0000015'
  await allow()
  await service.models(owner, 'openrouter', true)
  // Even an old process must lose its database authorization.
  assert.partialDeepStrictEqual(await ask(), { kind: 'failed', confirmedUnbilled: true })
  configure()
  assert.equal(current()?.maximumUsd, approved.maximumUsd)
  assert.notEqual(current()?.profile, approved.profile)
  assert.partialDeepStrictEqual(await ask(), { kind: 'failed', confirmedUnbilled: true })
  assert.equal(calls, 2)
})

await test('scheduled answers stay within consent across price changes and an expired list', () =>
  scheduledPrices(false))
await test('a fixed fallback keeps a schedule running when the public list is down', () =>
  scheduledPrices(true))

async function scheduledPrices(fixed: boolean) {
  await using t = await setup()
  const { a } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const id = fixed ? 'openai/gpt-6-luna' : 'openai/gpt-7-luna'
  const model = publicRow(id, 'OpenAI: Luna Next')
  let prompt = fixed ? '0.000005' : '0.000002'
  let tag = 'openai'
  let safety = false
  let offline = false
  let lists = 0
  const publicPrices = (req: ProviderRequest) => {
    if (req.url.endsWith('/key')) return reply({ limit: null })
    assert.deepEqual(req, { method: 'GET', url: req.url })
    if (req.url === publicUrl) {
      lists++
      if (offline) return Promise.reject(new ProviderResponse(503))
      return reply([model])
    }
    assert.equal(req.url, publicUrl + '/' + id + '/endpoints')
    const entry = endpoint(id, tag, prompt)
    return reply({
      endpoints: [{ ...entry, safety_retention: safety, pricing: { prompt, completion: '0.000004' } }],
    })
  }
  const { owner, service, hub, allow } = await fixture(t, publicPrices)
  const setting = input('openrouter', id)
  setting.settings.monthlyLimitCents = 1000
  assert.ok((await service.save(owner, setting)).ok)
  let calls = 0
  const ai = visibilityService(t.app, {
    transports: {
      openrouter(req) {
        calls++
        const route = routing(req)
        assert.deepEqual(route.only, [tag])
        assert.equal(route.max_price.prompt, fixed ? 0.1 : Number(prompt) * 1_000_000)
        return Promise.resolve(
          JSON.stringify({
            id: 'gen-' + randomUUID(),
            model: id,
            provider: tag,
            choices: [{ finish_reason: 'stop', message: { content: 'Garten hat passende Stühle.' } }],
            usage: { is_byok: false, cost: 0.01, prompt_tokens: 900, completion_tokens: 50 },
          }),
        )
      },
    },
  })
  const configure = () => ai.configure(installationVisibility(hub.profile()), installationMeter(t.app))
  configure()
  await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Balkon',
    body: question,
  })
  const plans = automationService(t.app, undefined, ai.schedulePrices, undefined, ai.scheduleTerms)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const plan = await plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
    name: 'Balkon',
    toolKind: 'visibility',
    scope: { kind: 'visibility', prompts: 'tracked', providers: ['openrouter'] },
    rhythm: {
      frequency: 'daily',
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
      endDate: new Date(Date.now() + 10 * week).toISOString().slice(0, 10),
    },
    capPerRunCents: Cents.parse(60),
    capPerMonthCents: Cents.parse(1500),
  })
  const refresh = async () => {
    await allow()
    assert.equal((await service.models(owner, 'openrouter', true)).problem, null)
    configure()
  }
  const expire = async () => {
    await t.admin.query('UPDATE app.provider_model_list SET fetched_at=1')
    await hub.refresh()
    configure()
  }
  let slot = Date.now() - 3_600_000
  async function run(expectedLists = 0) {
    slot += 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      plan.id,
      slot,
    ])
    const before = lists
    await runAutomationPlannerTick(worker, undefined, Date.now, undefined, publicPrices)
    assert.equal(lists - before, expectedLists)
    await hub.refresh()
    configure()
    for (let n = 0; n < 40; n++) {
      if (!(await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")).rowCount)
        break
      await ai.runBatches(new AbortController().signal)
      await ai.batchesIdle()
    }
    await reconcileAutomationCompletions(worker)
    const result = await t.admin.query<Record<string, string | number | null>>(
      `SELECT r.reason,r.cost_cents,b.maximum_cents,v.receipt#>>'{tariff,endpoint}' AS endpoint,
        v.receipt#>>'{tariff,fixed}' AS fixed,
        v.receipt#>>'{tariff,price,inputUsdPer1M}' AS price
       FROM jobs.automation_run r LEFT JOIN jobs.visibility_batch b ON b.automation_run_id=r.id
       LEFT JOIN data.visibility_run v ON v.plan=b.id WHERE r.schedule_id=$1 AND r.slot_at=$2`,
      [plan.id, slot],
    )
    assert.equal(result.rowCount, 1)
    return result.rows[0]!
  }
  if (fixed) {
    await expire()
    offline = true
    assert.partialDeepStrictEqual(await run(1), { maximum_cents: 49, fixed: 'true', cost_cents: 1 })
    assert.equal(calls, 1)
    return
  }
  prompt = '0.000001'
  await refresh()
  const cheap = { maximum_cents: 12, price: '1', cost_cents: 1 }
  assert.partialDeepStrictEqual(await run(), cheap)
  // Saving the settings again needs no new approval.
  const saved = { ...setting, version: 1, secret: undefined }
  assert.ok(
    (await service.save(owner, { ...saved, settings: { ...setting.settings, monthlyLimitCents: 900 } }))
      .ok,
  )
  assert.partialDeepStrictEqual(await run(), cheap)
  // Neither does an approval from before the first list.
  const { rows } = await t.admin.query<{ scope: unknown }>(
    'SELECT scope FROM jobs.automation_schedule WHERE id=$1',
    [plan.id],
  )
  await t.admin.query(
    `UPDATE jobs.automation_schedule SET scope=jsonb_set(scope #- '{agreed,lines,0,profile}',
      '{agreed,agreedAt}','1') WHERE id=$1`,
    [plan.id],
  )
  assert.partialDeepStrictEqual(await run(), cheap)
  await t.admin.query('UPDATE jobs.automation_schedule SET scope=$2 WHERE id=$1', [
    plan.id,
    rows[0]!.scope,
  ])
  // The original ceiling still applies after a cheaper run.
  prompt = '0.000002'
  tag = 'azure'
  await refresh()
  assert.partialDeepStrictEqual(await run(), {
    maximum_cents: 22,
    price: '2',
    endpoint: tag,
    cost_cents: 1,
  })
  prompt = '0.000003'
  await refresh()
  assert.partialDeepStrictEqual(await run(), {
    maximum_cents: null,
    reason: 'price_changed',
    cost_cents: 0,
  })
  assert.equal(calls, 4)
  const paused = (await ai.schedulePage(owner, a)).schedule
  assert.equal(paused?.state, 'paused')
  const { rows: notes } = await t.admin.query<{ title: string }>(
    'SELECT title FROM app.automation_notification ORDER BY created_at DESC,id LIMIT 1',
  )
  assert.equal(notes[0]?.title, 'Balkon: Zeitplan pausiert')
  assert.equal(
    (await ai.schedulePage(owner, a)).offers.find((o) => o.provider === 'openrouter')?.maximumMicros,
    315192,
  )
  // Resume the original terms to exercise the outage and recovery independently.
  await t.admin.query("UPDATE jobs.automation_schedule SET state='active' WHERE id=$1", [plan.id])
  await expire()
  offline = true
  assert.partialDeepStrictEqual(await run(1), {
    maximum_cents: null,
    reason: 'prices_unavailable',
    cost_cents: 0,
  })
  assert.equal(calls, 4)
  offline = false
  prompt = '0.000001'
  assert.partialDeepStrictEqual(await run(1), cheap)
  await t.admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{models}',jsonb_build_array('openai/gpt-6-luna'::text)) WHERE kind='openrouter'",
  )
  assert.partialDeepStrictEqual(await run(), {
    reason: 'price_changed',
    maximum_cents: null,
    cost_cents: 0,
  })
  assert.equal((await ai.schedulePage(owner, a)).schedule?.state, 'paused')
  await t.admin.query("UPDATE jobs.automation_schedule SET state='active' WHERE id=$1", [plan.id])
  await t.admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{models}',jsonb_build_array($1::text)) WHERE kind='openrouter'",
    [id],
  )
  safety = true
  await refresh()
  assert.partialDeepStrictEqual(await run(), {
    maximum_cents: null,
    reason: 'price_changed',
    cost_cents: 0,
  })
  assert.equal((await ai.schedulePage(owner, a)).schedule?.state, 'paused')
  await t.admin.query("UPDATE jobs.automation_schedule SET state='active' WHERE id=$1", [plan.id])
  // Another account needs a new approval, even at the same price.
  assert.ok((await service.remove(owner, { kind: 'openrouter', version: 2, confirmed: true })).ok)
  assert.ok((await service.save(owner, setting)).ok)
  assert.partialDeepStrictEqual(await run(), { cost_cents: 0 })
  assert.equal(calls, 5)
}

await test('a direct model needs a unique public name, the maker and bounded web search', async () => {
  await using t = await setup()
  const id = 'anthropic/claude-sonnet-5.7'
  const alias = 'anthropic/claude-sonnet-5-7'
  const model = 'claude-sonnet-5-7'
  let ambiguous = true
  let tag = 'azure'
  let endpoints = 0
  const { service, owner, hub, allow } = await fixture(t, (req) => {
    if (req.url.startsWith('https://api.anthropic.com/'))
      return Promise.resolve(
        JSON.stringify({
          data: [{ id: model }, { id: 'claude-sonnet-5-6' }, { id: 'claude-opus-9-9' }],
          has_more: false,
        }),
      )
    assert.equal(req.headers, undefined)
    if (req.url === publicUrl)
      return reply([
        publicRow(id, 'Anthropic: New Sonnet'),
        ...(ambiguous ? [publicRow(alias, 'Anthropic: Other')] : []),
      ])
    ++endpoints
    assert.equal(req.url, publicUrl + '/' + id + '/endpoints')
    return reply({ endpoints: [endpoint(id, tag)] })
  })
  const initial = input('anthropic', 'claude-sonnet-5-6')
  assert.ok((await service.save(owner, initial)).ok)
  assert.equal(endpoints, 0)
  ambiguous = false
  await allow()
  assert.deepEqual(
    (await service.models(owner, 'anthropic', true)).models.map((m) => m.model),
    initial.settings.models,
  )
  tag = 'anthropic'
  await allow()
  const list = await service.models(owner, 'anthropic', true)
  assert.equal(endpoints, 2)
  assert.equal(list.models.find((m) => m.recommended)?.model, model)
  assert.equal(list.models.find((m) => m.recommended)?.typicalEur, '0.013')
  assert.ok(
    (
      await service.save(owner, {
        ...initial,
        secret: undefined,
        version: 1,
        settings: { ...initial.settings, models: [model] },
      })
    ).ok,
  )
  const registry = createVisibilityRegistry()
  registry.configure(installationVisibility(hub.profile()))
  const offer = registry.offersForScope().find((o) => o.provider === 'anthropic')
  assert.equal(offer?.model, model)
  assert.equal(offer?.maximumUsd, '27.710224')
  const maximum = list.models.find((m) => m.model === model)?.maximumEur
  assert.equal(maximum, '27.72')
  assert.equal(Math.round(Number(maximum) * 100), offer.externalMaximumCents)
})
await test('public requests are keyless and bounded across makers, releases and series', async () => {
  const makers = [
    'openai',
    'anthropic',
    'google',
    'perplexity',
    'x-ai',
    'deepseek',
    'mistralai',
    'meta-llama',
  ]
  const rows = makers.flatMap((maker) =>
    ['a', 'b', 'c'].flatMap((series) =>
      [1, 2, 3].map((version) =>
        publicRow(
          maker + '/' + series + '-' + version,
          maker + ': Public ' + series,
          1800000000 + version,
        ),
      ),
    ),
  )
  const luna = publicRow('openai/gpt-6-luna', 'OpenAI: Luna', 1700000000)
  const seen: string[] = []
  const result = await fetchModels('openrouter', randomUUID(), (req) => {
    assert.equal(req.headers, undefined)
    if (req.url === publicUrl)
      return reply([
        ...rows,
        luna,
        ...['gpt:free', 'gpt:batch', 'gpt~test', 'gpt-6-codex', 'gpt-6-audio', 'gpt-6-image'].map((id) =>
          publicRow('openai/' + id, 'OpenAI: Other', 1900000000),
        ),
        publicRow('other/unknown', 'Other: Unknown'),
        publicRow('openai/test-preview', 'OpenAI: Preview', 1900000000),
        {
          ...publicRow('google/test-image', 'Google: Image', 1900000000),
          architecture: { output_modalities: ['image'] },
        },
        {
          ...publicRow('anthropic/expired', 'Anthropic: Expired', 1900000000),
          expiration_date: '2027-01-01',
        },
      ])
    const id = req.url.slice(publicUrl.length + 1, -'/endpoints'.length)
    seen.push(id)
    return reply({ endpoints: [endpoint(id, id.split('/')[0]!)] })
  })
  assert.equal(result.problem, null)
  assert.ok(result.models?.some((m) => m.model === luna.id))
  assert.ok(seen.length <= 40)
  assert.equal(new Set(seen).size, seen.length)
  assert.ok(seen.every((id) => id === luna.id || /^[a-z0-9-]+\/[abc]-[23]$/.test(id)))
  for (const maker of makers) assert.ok(seen.filter((id) => id.startsWith(maker + '/')).length <= 5)
  assert.equal(seen.filter((id) => id.startsWith('openai/')).length, 5)
})

await test('only direct models with bounded search costs and a matching key are offered', async () => {
  for (const [kind, maker, model] of [
    ['openai', 'openai', 'gpt-7-luna'],
    ['gemini', 'google', 'gemini-2.5-flash'],
  ] as const) {
    const id = maker + '/' + model
    const key = randomUUID()
    const result = await fetchModels(kind, key, (req) => {
      if (!req.url.startsWith(publicUrl)) {
        assert.ok(JSON.stringify(req.headers).includes(key))
        if (kind === 'gemini')
          return Promise.resolve(
            JSON.stringify({ models: [{ name: 'models/' + model }, { name: 'models/gemini-4-flash' }] }),
          )
        return reply([{ id: model }])
      }
      assert.equal(req.headers, undefined)
      if (req.url === publicUrl)
        return reply([
          publicRow(id, maker + ': Direct'),
          publicRow(maker + '/gpt-8-luna', maker + ': Other'),
          publicRow('google/gemini-4-flash', 'Google: Flash'),
        ])
      assert.equal(req.url, publicUrl + '/' + id + '/endpoints')
      return reply({ endpoints: [endpoint(id, maker)] })
    })
    assert.deepEqual(
      result.models?.map((m) => m.model),
      [model],
    )
    assert.equal(result.models?.[0]?.tariff?.searchUsd, kind === 'gemini' ? '0.035' : '0.01')
  }
})
await test('public names lose control characters and halves of a character', async () => {
  const id = 'deepseek/deepseek-v9'
  const cut = 'V'.repeat(119)
  const raw = publicRow(id, 'Deep\u0000Seek: ' + cut + '\u{1F600}')
  const read = (host: string) =>
    fetchModels('openrouter', randomUUID(), (req) =>
      req.url === publicUrl
        ? reply([raw])
        : reply({ endpoints: [{ ...endpoint(id, 'deepseek'), provider_name: host }] }),
    )
  const [row] = (await read('DeepSeek')).models ?? []
  assert.partialDeepStrictEqual(row, { model: id, name: cut, maker: 'DeepSeek' })
  assert.deepEqual(await read('Deep\u0000Seek'), { problem: null, models: [] })
})
await test('unpriced extras and oversized endpoint replies cannot create a usable offer', async () => {
  const model = 'deepseek/deepseek-v9'
  const raw = publicRow(model, 'DeepSeek: DeepSeek V9')
  const base = endpoint(model, 'deepseek')
  const fetch = (detail: string) =>
    fetchModels('openrouter', randomUUID(), (req) =>
      req.url === publicUrl ? reply([raw]) : Promise.resolve(detail),
    )
  const extra = {
    ...base,
    pricing: { ...base.pricing, overrides: [{ min_prompt_tokens: 1, request: '0.3' }] },
  }
  assert.deepEqual(await fetch(JSON.stringify({ data: { endpoints: [extra] } })), {
    problem: null,
    models: [],
  })
  for (const [internal_reasoning, max_completion_tokens] of [
    ['0.000004', null],
    ['0.000005', 65536],
  ] as const) {
    const unbounded = {
      ...base,
      max_completion_tokens,
      pricing: { ...base.pricing, internal_reasoning },
    }
    assert.deepEqual(await fetch(JSON.stringify({ data: { endpoints: [unbounded] } })), {
      problem: null,
      models: [],
    })
  }
  const expensive = {
    ...base,
    context_length: 100_000_000,
    pricing: { ...base.pricing, prompt: '0.00002' },
  }
  assert.deepEqual(await fetch(JSON.stringify({ data: { endpoints: [expensive] } })), {
    problem: null,
    models: [],
  })
  const oversized = ' '.repeat(512 * 1024) + JSON.stringify({ data: { endpoints: [base] } })
  assert.deepEqual(await fetch(oversized), { problem: 'invalid', models: null })
})

await test('public December offers use the standard endpoint, price tiers and one search', async () => {
  const { models } = await fetchModels('openrouter', randomUUID(), ({ url }) => {
    if (url === publicUrl)
      return reply(routerSample.map((row) => ({ ...publicRow(row.id, row.name), ...row })))
    const row = routerSample.find((r) => url === publicUrl + '/' + r.id + '/endpoints')!
    return reply({
      endpoints: row.endpoints.map((e) => ({
        ...e,
        model_id: row.id,
        context_length: row.context_length,
        supported_parameters: ['max_tokens'],
      })),
    })
  })
  assert.equal(models?.length, 5)
  for (const [model, tag, input, output, typical, search] of [
    ['openai/gpt-6-luna', 'amazon-bedrock/global', '0.1', '0.5', '0.00735', '0.481036'],
    ['anthropic/claude-haiku-5.5', 'anthropic', '0.1', '0.5', '0.00735', '1.13712'],
    ['anthropic/claude-opus-5.6', 'anthropic', '4', '20', '0.021', '9.04796'],
    ['google/gemini-3.8-flash', 'google-ai-studio', '0.75', '3.75', '0.009625', '1.090562666667016192'],
    ['perplexity/sonar', 'perplexity', '1', '1', '0.0065', '0.13412'],
  ] as const) {
    const row = models?.find((r) => r.model === model)
    assert.partialDeepStrictEqual(row, {
      tariff: { endpoint: tag, price: { inputUsdPer1M: input, outputUsdPer1M: output } },
      prices: { typical, search },
    })
  }
})

await test('Sonar uses the current native fee for both the estimate and the ceiling', async () => {
  const id = 'perplexity/sonar'
  const send = ({ url }: ProviderRequest) =>
    url === publicUrl
      ? reply([publicRow(id, 'Perplexity: Sonar')])
      : reply({
          endpoints: [
            {
              ...endpoint(id, 'perplexity'),
              pricing: { prompt: '0.000001', completion: '0.000001', web_search: '0.009' },
            },
          ],
        })
  const { models } = await fetchModels('openrouter', randomUUID(), send)
  assert.deepEqual(models?.[0]?.prices, { typical: '0.0105', search: '0.111048', plain: '0.111048' })
  await using t = await setup()
  const { service, owner, hub } = await fixture(t, (req) =>
    req.url.endsWith('/key') ? reply({ limit: null }) : send(req),
  )
  const router = input('openrouter', id)
  router.settings.eurPerUsd = '0.9'
  assert.ok((await service.save(owner, router)).ok)
  const sonar = (await service.models(owner, 'perplexity')).models[0]
  assert.equal(sonar?.maximumEur, '0.1')
  const registry = createVisibilityRegistry()
  registry.configure(installationVisibility(hub.profile()))
  const offer = registry.offersForScope().find((o) => o.provider === 'perplexity')
  assert.equal(offer?.externalMaximumCents, 10)
})

await test('direct keys survive a public outage, only priced models can answer', async () => {
  await using t = await setup()
  let offline = true
  const { service, owner, hub, allow } = await fixture(t, ({ url }) => {
    if (url.startsWith(publicUrl)) {
      if (offline) return Promise.reject(new ProviderResponse(503))
      const id = 'openai/gpt-7-luna'
      return url === publicUrl
        ? reply([publicRow(id, 'OpenAI: Luna')])
        : reply({ endpoints: [endpoint(id, 'openai')] })
    }
    if (url.includes('anthropic.com'))
      return Promise.resolve(
        JSON.stringify({
          data: [{ id: 'claude-sonnet-5-6' }],
          has_more: false,
        }),
      )
    if (url.includes('googleapis.com'))
      return Promise.resolve(
        JSON.stringify({
          models: [{ name: 'models/gemini-2.5-flash-lite' }],
        }),
      )
    return reply([{ id: 'gpt-7-luna' }, { id: 'gpt-6-luna' }])
  })
  for (const [kind, model] of [
    ['openai', 'gpt-7-luna'],
    ['anthropic', 'claude-sonnet-5-6'],
    ['gemini', 'gemini-2.5-flash-lite'],
  ] as const) {
    assert.ok((await service.save(owner, input(kind, model))).ok)
    const list = await service.models(owner, kind)
    const entry = list.models.find((m) => m.model === model)
    assert.ok(entry)
    assert.equal(entry.typicalEur === null, kind === 'openai')
    assert.equal(entry.maximumEur === null, kind === 'openai')
  }
  const registry = createVisibilityRegistry()
  registry.configure(installationVisibility(hub.profile()))
  assert.ok(!registry.offersForScope().some((o) => o.provider === 'openai'))
  offline = false
  await allow()
  const price = async () =>
    (await service.models(owner, 'openai', true)).models.find((m) => m.model === 'gpt-7-luna')
      ?.typicalEur
  assert.equal(await price(), '0.013')
  offline = true
  await allow()
  assert.equal(await price(), '0.013')
  registry.configure(installationVisibility(hub.profile()))
  assert.equal(registry.offersForScope().find((o) => o.provider === 'openai')?.model, 'gpt-7-luna')
})

await test('one public attempt per planner cycle even after a failure', async () => {
  let calls = 0
  const refresh = measurementRefresh(() => {
    calls++
    return Promise.reject(new ProviderResponse(503))
  })
  const stale = {
    kind: 'openrouter' as const,
    model: 'openai/gpt-6-luna',
    grant: randomUUID(),
    version: 1,
    fetched: 1,
  }
  await refresh(randomUUID(), 1, [stale])
  await refresh(randomUUID(), 2, [stale])
  assert.equal(calls, 1)
})
