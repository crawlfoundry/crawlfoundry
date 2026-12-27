import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  openRouterChat,
  platformModels,
  platformPrice,
} from '../../packages/core/src/providers/agent-models.ts'
import { AgentId } from '@crawlfoundry/contracts/agents'
import type {
  AgentModelCatalog,
  AgentModelPrice,
  ModelProbe,
  ModelRules,
  ModelSelection,
} from '@crawlfoundry/contracts/agent-model-catalog'
import {
  maximumRequestUsd,
  deskModels,
  modelOptions,
  modelState,
  orderedPrice,
  orderModel,
  pickModel,
  priceProof,
  ratesAt,
  typicalRunMilliCents,
  usedRequestUsd,
} from '@crawlfoundry/core/agent-model-catalog'
import {
  buildCatalog,
  catalogEvery,
  catalogRules,
  catalogSources,
  reviewedSource,
  refreshCatalog,
  seriesOf,
  usableModels,
  type CatalogData,
  type CatalogStore,
} from '@crawlfoundry/core/agent-model-catalog-source'

// A reduced copy of the public answer of 23 December 2026.
type Row = {
  id: string
  model_id: string
  tag: string
  safety_retention?: boolean
  canonical_slug: string
  created: number
  expiration_date?: string | null
  pricing: { prompt: string; completion: string }
}
type Sample = Record<keyof CatalogData, { data: Row[] }>
const file = new URL('./agent-model-catalog-fixture.json', import.meta.url)
const sample = (): Sample => JSON.parse(readFileSync(file, 'utf8')) as Sample
const now = Date.UTC(2026, 11, 23)
const pass = (release: string): ModelProbe => ({
  release,
  passed: true,
  costUsd: '0.001',
  testedAt: now,
})
const allPassed = sample().models.data.map((m) => pass(m.canonical_slug))
const build = (data: CatalogData = sample(), previous: AgentModelCatalog | null = null, at = now) =>
  buildCatalog(data, allPassed, previous, at, ['anthropic/claude-opus-5.5'])!
const rules: ModelRules = { revision: 0, blocked: [], maximumRunCents: null, allowStorage: true }
const sale = { rules, eurPerUsd: '0.9', channel: 'cloud' as const }
const ids = (catalog: AgentModelCatalog) => catalog.models.map((m) => m.model).sort()
const without = (data: Sample, id: string): Sample => ({
  ...data,
  models: { data: data.models.data.filter((m) => m.id !== id) },
})

await test('the real answer becomes a short list of current models', () => {
  const { catalog } = build()
  assert.deepEqual(ids(catalog), [
    'anthropic/claude-haiku-5.5',
    'anthropic/claude-opus-5.6',
    'anthropic/claude-sonnet-5.6',
    'deepseek/deepseek-v4.1-flash-1214',
    'google/gemini-4-neon',
    'google/gemini-helium',
    'minimax/minimax-m4',
    'mistralai/mistral-5-flash',
    'mistralai/mistral-5-nano',
    'openai/gpt-6-luna',
    'openai/gpt-6.1-terra',
    'openai/gpt-6.2-sol',
    'openai/gpt-6.3-astra',
  ])
  for (const models of Map.groupBy(catalog.models, (m) => m.maker).values())
    assert.ok(models.length <= catalogRules.perMaker)
  const flash = catalog.models.find((m) => m.maker === 'DeepSeek')!
  assert.equal(flash.name, 'DeepSeek V4.1 Flash')
  assert.equal(flash.tier, 'cheap')
})

await test('series ignore versions and dates', () => {
  assert.equal(seriesOf('openai/gpt-6.3-astra'), seriesOf('openai/gpt-6-astra'))
  assert.equal(seriesOf('moonshotai/kimi-k3.1-pro'), 'moonshotai/kimi-k-pro')
  assert.equal(seriesOf('deepseek/deepseek-v4.1-flash-1214'), seriesOf('deepseek/deepseek-v4-flash'))
  assert.notEqual(seriesOf('openai/gpt-6.2-sol'), seriesOf('openai/gpt-6.2-astra'))
})

await test('special, free and expiring models stay out', () => {
  const usable = usableModels(sample()).map((m) => m.model)
  assert.ok(!usable.some((id) => id.includes(':') || id.startsWith('~') || id.includes('preview')))
  const data = sample()
  data.models.data.find((m) => m.id === 'openai/gpt-6.3-astra')!.expiration_date = '2027-01-31'
  assert.ok(!ids(build(data).catalog).includes('openai/gpt-6.3-astra'))
  const open = sample()
  open.endpoints.data = open.endpoints.data.filter((e) => e.model_id !== 'minimax/minimax-m4')
  assert.ok(!ids(build(open).catalog).includes('minimax/minimax-m4'))
})

await test('an untested model is invisible and keeps its predecessor on offer', () => {
  const release = sample().models.data.find(
    (m) => m.id === 'anthropic/claude-sonnet-5.6',
  )!.canonical_slug
  const probes = allPassed.filter((p) => p.release !== release)
  const { catalog, untested } = buildCatalog(sample(), probes, null, now)!
  assert.ok(!ids(catalog).includes('anthropic/claude-sonnet-5.6'))
  assert.ok(ids(catalog).includes('anthropic/claude-sonnet-5.5'))
  assert.deepEqual(
    untested.map((m) => m.model),
    ['anthropic/claude-sonnet-5.6'],
  )
  const failed: ModelProbe = {
    release,
    passed: false,
    failure: 'no_tool_call',
    costUsd: '0',
    testedAt: now,
  }
  const second = buildCatalog(sample(), [...probes, failed], null, now)!
  assert.equal(second.untested.length, 0, 'a failed model is not tested every day')
  assert.ok(!ids(second.catalog).includes('anthropic/claude-sonnet-5.6'))
})

await test('a superseded model proposes its successor and never switches by itself', () => {
  const { catalog } = build()
  const model = 'anthropic/claude-opus-5.5'
  assert.equal(modelState(catalog, model, sale), 'superseded')
  const option = modelOptions(catalog, sale, [model]).find((o) => o.model === model)
  assert.equal(option?.successor, 'anthropic/claude-sonnet-5.6')
  const fixed = pickModel({ catalog, sale, selection: { policy: 'auto' }, role: 'maker', fixed: model })
  assert.ok(typeof fixed === 'object')
  assert.equal(fixed.entry.model, model)
  assert.ok(!modelOptions(catalog, sale).some((o) => o.model === model), 'nobody else is offered it')
})

await test('a withdrawn model blocks new runs until somebody chooses again', () => {
  const first = build().catalog
  const model = 'minimax/minimax-m4'
  const next = build(without(sample(), model), first, now + catalogEvery).catalog
  assert.equal(modelState(next, model, sale), 'withdrawn')
  const base = { catalog: next, sale, role: 'maker' as const }
  assert.equal(pickModel({ ...base, selection: { policy: 'auto' }, fixed: model }), 'model_missing')
  const only = { policy: 'chosen' as const, models: [model] }
  assert.equal(pickModel({ ...base, selection: only }), 'model_missing')
  assert.equal(modelState(build(sample(), next, now + 2 * catalogEvery).catalog, model, sale), 'offered')
})

await test('automatic stays inside the selection', () => {
  const { catalog } = build()
  const models = ['openai/gpt-6-luna', 'openai/gpt-6.1-terra']
  const selection = { policy: 'chosen' as const, models }
  const of = (role: 'strategist' | 'watcher', assigned?: string) => {
    const picked = pickModel({ catalog, sale, selection, role, assigned })
    return typeof picked === 'string' ? picked : picked.entry.model
  }
  assert.equal(of('strategist'), 'openai/gpt-6.1-terra')
  assert.equal(of('watcher'), 'openai/gpt-6-luna')
  assert.equal(of('watcher', 'openai/gpt-6.1-terra'), 'openai/gpt-6.1-terra')
  assert.equal(of('watcher', 'openai/gpt-6.3-astra'), 'openai/gpt-6-luna')
})

await test('a model takes the most private operators it has', () => {
  const { catalog } = build()
  const of = (model: string) => catalog.models.find((m) => m.model === model)!
  const opus = of('anthropic/claude-opus-5.6')
  assert.deepEqual(opus.storage, { kind: 'kept', days: 30 })
  assert.deepEqual(opus.price.route, { storage: 'kept', operators: ['anthropic', 'claude-on-aws'] })
  assert.deepEqual(of('google/gemini-helium').storage, { kind: 'abuse' })
  // This one has operators of both kinds. Only those without storage count.
  const terra = of('openai/gpt-6.1-terra')
  assert.deepEqual(terra.storage, { kind: 'none' })
  const guarded = sample().endpoints.data.filter((e) => e.model_id === terra.model && e.safety_retention)
  assert.ok(guarded.length)
  for (const e of guarded) assert.ok(!terra.price.route!.operators.some((o) => e.tag.startsWith(o)))
  // An operator nobody read about, or one without a statement, is never private.
  const data = sample()
  for (const e of data.reviewed.data) e.tag = 'new-operator'
  for (const e of data.endpoints.data) if (e.model_id === 'minimax/minimax-m4') delete e.safety_retention
  const next = build(data).catalog
  assert.ok(!ids(next).includes('anthropic/claude-opus-5.6'))
  assert.deepEqual(next.models.find((m) => m.maker === 'MiniMax')?.storage, { kind: 'abuse' })
})

await test('a model with storage never replaces one without', () => {
  const { catalog } = build()
  const free = { ...sample(), reviewed: { data: [] } }
  free.endpoints.data = free.endpoints.data.filter((e) => e.safety_retention === false)
  const alone = build(free).catalog
  const kept = catalog.models.filter((m) => m.storage.kind === 'none').map((m) => m.model)
  assert.deepEqual(kept.sort(), ids(alone))
  assert.equal(
    modelOptions(catalog, sale, ['anthropic/claude-opus-5.5']).find((o) => o.state === 'superseded')
      ?.successor,
    'anthropic/claude-sonnet-5.6',
  )
})

await test('storage needs the choice of a person and is never automatic', () => {
  const { catalog } = build()
  const [opus, luna] = ['anthropic/claude-opus-5.6', 'openai/gpt-6-luna']
  const pick = (selection: ModelSelection, fixed?: string, assigned?: string, on = sale) => {
    const role = 'strategist'
    const picked = pickModel({ ...{ catalog, sale: on, selection, role, fixed, assigned } })
    return typeof picked === 'string' ? picked : picked.entry.model
  }
  const auto: ModelSelection = { policy: 'auto' }
  assert.equal(pick(auto), 'anthropic/claude-sonnet-5.6')
  assert.equal(pick(auto, opus), 'model_blocked')
  const silent: ModelSelection = { policy: 'chosen', models: [opus, luna] }
  assert.equal(pick(silent, opus), 'model_blocked', 'chosen before it stored anything')
  const stateIn = (selection: ModelSelection) =>
    modelOptions(catalog, sale, [], selection).find((o) => o.model === opus)?.state
  assert.deepEqual([stateIn(auto), stateIn(silent)], ['offered', 'storage_changed'])
  const agreed: ModelSelection = { ...silent, stored: [opus] }
  assert.equal(stateIn(agreed), 'offered')
  assert.equal(pick(agreed, opus), opus)
  assert.equal(pick(agreed), luna)
  assert.equal(pick(agreed, undefined, opus), luna, 'an agent never assigns it')
  assert.equal(pick({ policy: 'chosen', models: [opus], stored: [opus] }), 'model_missing')
  const offered = deskModels({ catalog, rules, selection: agreed }, sale).map((m) => m.model)
  assert.deepEqual(offered, [luna])
  const strict = { ...sale, rules: { ...rules, allowStorage: false } }
  assert.equal(pick(agreed, opus, undefined, strict), 'model_blocked')
  assert.ok(modelOptions(catalog, strict).every((o) => o.storage.kind === 'none'))
})

await test('a price without storage ends when the model starts to store', () => {
  const model = 'minimax/minimax-m4'
  const first = build().catalog
  const { hash } = priceProof(first.models.find((m) => m.model === model)!.price)
  const data = sample()
  for (const e of data.endpoints.data) if (e.model_id === model) e.safety_retention = true
  const day = now + catalogEvery
  const next = build(data, first, day).catalog
  assert.equal(orderedPrice(next, { model, hash }, day), null)
  assert.equal(next.held.length, 0, 'the price itself did not jump')
})

await test('the operator blocks models and sets a ceiling', () => {
  const { catalog } = build()
  const limited = {
    ...sale,
    rules: { revision: 1, blocked: ['google/gemini-helium'], maximumRunCents: 40, allowStorage: true },
  }
  assert.equal(modelState(catalog, 'google/gemini-helium', limited), 'blocked')
  assert.equal(modelState(catalog, 'openai/gpt-6.3-astra', limited), 'too_expensive')
  const shown = modelOptions(catalog, limited).map((o) => o.model)
  assert.ok(!shown.includes('google/gemini-helium') && !shown.includes('openai/gpt-6.3-astra'))
  const picked = pickModel({
    catalog,
    sale: limited,
    selection: { policy: 'auto' },
    role: 'maker',
    fixed: 'google/gemini-helium',
  })
  assert.equal(picked, 'model_blocked')
})

await test('a sudden price rise stops orders until it stays for two days', () => {
  const model = 'mistralai/mistral-5-flash'
  const first = build().catalog
  const dearer = sample()
  for (const e of dearer.endpoints.data)
    if (e.model_id === model) e.pricing = { prompt: '0.0000004', completion: '0.0000012' }
  const second = build(dearer, first, now + catalogEvery).catalog
  assert.equal(modelState(second, model, sale), 'price_changed')
  const input = { sale, selection: { policy: 'auto' as const }, role: 'maker' as const, fixed: model }
  assert.equal(pickModel({ catalog: second, ...input }), 'model_price_changed')
  const third = build(dearer, second, now + 2 * catalogEvery).catalog
  assert.equal(modelState(third, model, sale), 'price_changed')
  const fourth = build(dearer, third, now + 3 * catalogEvery).catalog
  assert.equal(modelState(fourth, model, sale), 'offered')
  assert.equal(build(sample(), second, now + 2 * catalogEvery).catalog.held.length, 0, 'back to normal')
})

await test('a seller still knows the prices of the previous list, but no other', () => {
  const model = 'mistralai/mistral-5-flash'
  const first = build().catalog
  const proofIn = (list: AgentModelCatalog) =>
    priceProof(list.models.find((m) => m.model === model)!.price)
  const old = proofIn(first)
  const order = { model, hash: old.hash }
  assert.deepEqual(orderedPrice(first, order, now), old)
  const changed = sample()
  for (const e of changed.endpoints.data)
    if (e.model_id === model) e.pricing = { prompt: '0.00000012', completion: '0.0000003' }
  const day = now + catalogEvery
  const second = build(changed, first, day).catalog
  const fresh = proofIn(second)
  assert.notEqual(fresh.hash, old.hash)
  assert.deepEqual(orderedPrice(second, order, day), old)
  assert.deepEqual(orderedPrice(second, { model, hash: fresh.hash }, day), fresh)
  assert.equal(orderedPrice(second, { model: 'openai/gpt-6-luna', hash: old.hash }, day), null)
  assert.equal(orderedPrice(second, { model, hash: 'a'.repeat(64) }, day), null)
  assert.equal(orderedPrice(second, order, day + catalogRules.earlierMs), null)
  // The next list keeps the first end and drops it afterwards.
  const third = build(changed, second, day + catalogEvery).catalog
  assert.deepEqual(third.earlier, second.earlier)
  assert.equal(build(changed, third, day + catalogRules.earlierMs).catalog.earlier.length, 0)
  // A jump is refused, an order from just before it is not.
  for (const e of changed.endpoints.data)
    if (e.model_id === model) e.pricing = { prompt: '0.000004', completion: '0.000012' }
  const jumped = build(changed, first, day).catalog
  assert.equal(orderedPrice(jumped, { model, hash: proofIn(jumped).hash }, day), null)
  assert.deepEqual(orderedPrice(jumped, order, day), old)
})

await test('prices are exact, include steps and are bound by their hash', () => {
  const price: AgentModelPrice = {
    version: 1,
    model: 'maker/model',
    release: 'maker/model-1',
    route: { storage: 'none', operators: ['one', 'two/eu'] },
    inputUsdPer1M: '2',
    outputUsdPer1M: '10',
    cacheReadUsdPer1M: '0.2',
    cacheWriteUsdPer1M: '2.5',
    steps: [
      {
        fromTokens: 200_000,
        inputUsdPer1M: '4',
        outputUsdPer1M: '15',
        cacheReadUsdPer1M: '0.4',
        cacheWriteUsdPer1M: '5',
      },
    ],
  }
  assert.equal(ratesAt(price, 199_999).inputUsdPer1M, '2')
  assert.equal(ratesAt(price, 200_000).inputUsdPer1M, '4')
  assert.equal(usedRequestUsd(price, { inputTokens: 1000, outputTokens: 100 }), '0.003')
  assert.equal(
    usedRequestUsd(price, { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 900 }),
    '0.00138',
  )
  assert.equal(maximumRequestUsd(price, 1000, 100), '0.0035')
  assert.equal(maximumRequestUsd(price, 200_000, 100), '1.0015')
  // 0.28 USD x 0.9 x 1.5 = 37.8 cents
  assert.equal(typicalRunMilliCents(price, '0.9', 'cloud'), 37_800)
  assert.equal(typicalRunMilliCents(price, '0.9', 'selfhost'), 25_200)
  const { hash } = priceProof(price)
  assert.equal(priceProof(structuredClone(price)).hash, hash)
  assert.notEqual(priceProof({ ...price, cacheReadUsdPer1M: '0.3' }).hash, hash)
  assert.notEqual(priceProof({ ...price, steps: [] }).hash, hash)
  const route = { storage: 'kept' as const, operators: ['one', 'two/eu'] }
  assert.notEqual(priceProof({ ...price, route }).hash, hash)
})

await test('the dearest hour of a day-time tariff counts', () => {
  const data = sample()
  const row = data.endpoints.data.find((e) => e.model_id === 'minimax/minimax-m4')!
  data.endpoints.data = data.endpoints.data.filter((e) => e.model_id !== row.model_id || e === row)
  Object.assign(row.pricing, {
    overrides: [{ utc_start: 100, utc_end: 1500, prompt: '0.000003', completion: '0.000009' }],
  })
  const model = usableModels(data).find((m) => m.model === row.model_id)!
  assert.equal(model.price.inputUsdPer1M, '3')
  assert.equal(model.price.outputUsdPer1M, '9')
})

function memory(saved: AgentModelCatalog | null) {
  const state = { saved }
  const store: CatalogStore = {
    state: () => Promise.resolve({ catalog: state.saved, probes: allPassed, used: [] }),
    save(catalog, expected) {
      if ((state.saved?.fetchedAt ?? null) !== expected) return Promise.resolve(false)
      state.saved = catalog
      return Promise.resolve(true)
    },
  }
  return { state, store }
}
await test('the refresh runs once a day, sends no key and keeps the last good list', async () => {
  const { state, store } = memory(null)
  const data = sample()
  const requests: unknown[] = []
  const send = (request: { url: string }) => {
    requests.push(request)
    const [name] = Object.entries(catalogSources).find(([, url]) => url === request.url) ?? []
    if (name) return Promise.resolve(JSON.stringify(data[name as keyof Sample]))
    const endpoints = data.reviewed.data.filter((e) => reviewedSource(e.model_id) === request.url)
    return Promise.resolve(JSON.stringify({ data: { endpoints } }))
  }
  assert.equal((await refreshCatalog({ store, send, now })).status, 'updated')
  assert.equal(requests.length, 5)
  assert.ok(state.saved?.models.some((m) => m.model === 'anthropic/claude-opus-5.6'))
  for (const request of requests)
    assert.deepEqual(request, {
      url: (request as { url: string }).url,
      method: 'GET',
      headers: { accept: 'application/json' },
    })
  assert.equal((await refreshCatalog({ store, send, now: now + 1000 })).status, 'current')
  assert.equal(requests.length, 5)
  const good = state.saved
  const later = now + catalogEvery
  const broken = () => Promise.reject(new Error('offline'))
  assert.equal((await refreshCatalog({ store, send: broken, now: later })).status, 'unavailable')
  const empty = () => Promise.resolve('{"data":[]}')
  assert.equal((await refreshCatalog({ store, send: empty, now: later })).status, 'invalid')
  data.models.data = data.models.data.slice(0, 5)
  assert.equal((await refreshCatalog({ store, send, now: later })).status, 'invalid', 'most models lost')
  assert.equal(state.saved, good)
})

await test('a request goes out only at the ordered price and to the ordered operators', async () => {
  assert.equal(platformPrice('made/up'), null)
  const price = {
    ...platformPrice(platformModels[0].model)!,
    ...{ model: 'maker/large', release: 'maker/large-1' },
  }
  const long = {
    inputUsdPer1M: '8',
    outputUsdPer1M: '40',
    cacheReadUsdPer1M: '1',
    cacheWriteUsdPer1M: '9',
  }
  const stepped = { ...price, steps: [{ fromTokens: 10_000, ...long }] }
  const bodies: { provider: Record<string, unknown> }[] = []
  const chat = openRouterChat({ apiKey: 'synthetic', price: stepped }, (request) => {
    bodies.push(JSON.parse(request.body!) as (typeof bodies)[number])
    return Promise.resolve('{}')
  })
  const send = (model: string, content: string) =>
    chat.chat({ model, messages: [{ role: 'user', content }], tools: [], maxOutputTokens: 5 }, () =>
      Promise.resolve(true),
    )
  assert.deepEqual(await send('maker/other', 'x'), { ok: false, confirmedUnbilled: true })
  assert.equal(bodies.length, 0)
  await send('maker/large', 'x')
  await send('maker/large', 'x'.repeat(60_000))
  const fixed = { require_parameters: true, zdr: true, data_collection: 'deny' }
  assert.deepEqual(
    bodies.map((b) => b.provider),
    [
      { ...fixed, max_price: { prompt: 4, completion: 20 } },
      { ...fixed, max_price: { prompt: 8, completion: 40 } },
    ],
  )
  // Training stays forbidden for every kind of storage. Only an order that
  // names it may reach operators that keep the input, and only those.
  const operators = ['one', 'two/eu']
  for (const storage of ['none', 'abuse', 'kept'] as const) {
    let provider: unknown
    const routed = { ...price, route: { storage, operators } }
    const client = openRouterChat({ apiKey: 'synthetic', price: routed }, (request) => {
      ;({ provider } = JSON.parse(request.body!) as (typeof bodies)[number])
      return Promise.resolve('{}')
    })
    const request = { model: 'maker/large', messages: [], tools: [], maxOutputTokens: 5 }
    await client.chat(request, () => Promise.resolve(true))
    assert.deepEqual(provider, {
      ...{ require_parameters: true, data_collection: 'deny', only: operators },
      ...(storage !== 'kept' && { zdr: true }),
      max_price: { prompt: 4, completion: 20 },
    })
  }
})

await test('automatic follows a tested series on the next order even when its price rose', () => {
  const data = sample()
  const old = 'anthropic/claude-sonnet-5.6'
  const first = build(data).catalog
  const source = data.models.data.find((m) => m.id === old)!
  const id = 'anthropic/claude-sonnet-9.1'
  const release = id + '-20300101'
  data.models.data.push({ ...source, id, canonical_slug: release, created: source.created + 100 })
  const endpoint = data.endpoints.data.find((e) => e.model_id === old && !e.safety_retention)!
  const pricing = { ...endpoint.pricing, prompt: '0.0000022' }
  data.endpoints.data.push({ ...endpoint, model_id: id, pricing })
  const pending = build(data, first, now + catalogEvery)
  assert.ok(pending.untested.some((m) => m.release === release))
  assert.ok(ids(pending.catalog).includes(old))
  const probes = [...allPassed, pass(release)]
  const update = () => buildCatalog(data, probes, first, now + catalogEvery, [old])!.catalog
  const catalog = update()
  const base = { catalog, sale, role: 'maker' as const, selection: { policy: 'auto' as const } }
  const next = pickModel({ ...base, assigned: old })
  assert.ok(typeof next === 'object')
  assert.equal(next.price.model, id)
  assert.equal(next.price.inputUsdPer1M, '2.2')
  const pinned = pickModel({ ...base, fixed: old })
  assert.ok(typeof pinned === 'object')
  assert.equal(pinned.price.model, old)
  pricing.prompt = '0.00001'
  assert.equal(modelState(update(), id, sale), 'price_changed')
  pricing.prompt = ''
  assert.ok(!ids(update()).includes(id))
})

await test('built-in models cost what OpenRouter charges and none of them stores input', () => {
  const recorded = usableModels(sample())
  for (const { model } of platformModels) {
    const { price, storage } = recorded.find((m) => m.model === model)!
    assert.equal(storage.kind, 'none', model)
    const { release, route } = price
    assert.deepEqual({ ...platformPrice(model)!, release, route }, price)
  }
})

await test('a model a person assigned to a task stays, one of the strategist follows its series', () => {
  const old = 'anthropic/claude-sonnet-5.5'
  const { catalog } = buildCatalog(sample(), allPassed, null, now, [old])!
  const desk = { catalog, rules, selection: { policy: 'auto' as const } }
  const agentId = AgentId.parse('2b1d6f0e-6c1b-4a57-8f0e-0d9a4f1c7e55')
  const order = (chosenBy: 'user' | 'strategist') => {
    const assignment = {
      ...{ agent: agentId, provider: 'crawlfoundry' as const, model: old },
      ...{ chosenBy, reason: 'Writes well', decidedAt: now, briefVersion: 1 },
    }
    const picked = orderModel({
      ...{ desk, sale, role: 'maker', agentId, policy: { policy: 'auto' }, assignment },
    })
    return typeof picked === 'string' ? picked : [picked.price.model, picked.chosenBy]
  }
  assert.deepEqual(order('user'), [old, 'user'])
  assert.deepEqual(order('strategist'), ['anthropic/claude-sonnet-5.6', 'strategist'])
})

await test('self-hosted task defaults respect the selection and price ceiling', () => {
  const { catalog } = build()
  const model = 'anthropic/claude-sonnet-5.6'
  const local = { ...sale, channel: 'selfhost' as const, rules: { ...rules, byRole: { maker: model } } }
  const base = { catalog, sale: local, role: 'maker' as const, selection: { policy: 'auto' as const } }
  const picked = pickModel(base)
  assert.ok(typeof picked === 'object')
  assert.equal(picked.price.model, model)
  const limited = { ...local, rules: { ...local.rules, maximumRunCents: 1 } }
  assert.equal(pickModel({ ...base, sale: limited }), 'model_blocked')
  const only = 'anthropic/claude-haiku-5.5'
  const restricted = pickModel({ ...base, selection: { policy: 'chosen', models: [only] } })
  assert.ok(typeof restricted === 'object')
  assert.equal(restricted.price.model, only)
})
