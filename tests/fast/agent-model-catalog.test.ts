import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  openRouterChat,
  platformModels,
  platformPrice,
} from '../../packages/core/src/providers/agent-models.ts'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { Fault } from '@crawlfoundry/core'
import {
  connectAgents,
  playbookVersion,
  runAgent,
  type ConnectAgents,
} from '@crawlfoundry/core/agent-loop'
import { startPass, type StartStore } from '@crawlfoundry/core/agent-starts'
import { agentLine, profileHash } from '../../packages/core/src/connect-relay/agents.ts'
import { agentRelay } from '@crawlfoundry/core/connect-agent'
import {
  modelTariff,
  platformOrder,
  publishCatalog,
  readOffer,
  strategistModel,
} from '@crawlfoundry/core/platform-catalog'
import { PackageId } from '@crawlfoundry/contracts/access'
import { AgentId, type WorkBrief } from '@crawlfoundry/contracts/agents'
import {
  ModelSelection,
  type AgentModelCatalog,
  type AgentModelPrice,
  type ModelRules,
  type ReadPlatformCatalog,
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
import { agentCard, call, fakeModels, fakeStore, id, reply, site, task } from './agent-loop-fixture.ts'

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
const build = (data: CatalogData = sample(), previous: AgentModelCatalog | null = null, at = now) =>
  buildCatalog(data, [], previous, at, ['anthropic/claude-opus-5.5'])!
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
  assert.equal(seriesOf('example/guide2.1.3-pro'), 'example/guide-pro')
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
  // The short name of a preview may hide what it is.
  for (const hint of [
    { canonical_slug: 'openai/gpt-6.3-astra-preview-20261211' },
    { name: 'OpenAI: GPT-6.3 Astra (Beta)' },
  ]) {
    const early = sample()
    const astra = early.models.data.find((m) => m.id === 'openai/gpt-6.3-astra')!
    Object.assign(astra, hint)
    assert.ok(!usableModels(early).some((m) => m.model === 'openai/gpt-6.3-astra'))
  }
  const open = sample()
  open.endpoints.data = open.endpoints.data.filter((e) => e.model_id !== 'minimax/minimax-m4')
  assert.ok(!ids(build(open).catalog).includes('minimax/minimax-m4'))
})

await test('a previously failed release stays out of offers and orders', () => {
  const model = 'anthropic/claude-sonnet-5.6'
  const first = build().catalog
  const { release, price } = first.models.find((m) => m.model === model)!
  const { catalog } = buildCatalog(sample(), [release], first, now + catalogEvery, [model])!
  assert.ok(!ids(catalog).includes(model))
  assert.ok(ids(catalog).includes('anthropic/claude-sonnet-5.5'))
  assert.equal(modelState(catalog, model, sale), 'withdrawn')
  assert.equal(orderedPrice(catalog, { model, hash: priceProof(price).hash }, now + catalogEvery), null)
})

await test('unfamiliar makers require a deliberate choice, even inside a selection', () => {
  const { catalog } = build()
  const model = 'minimax/minimax-m4'
  const selection = { policy: 'chosen' as const, models: [model] }
  const base = { catalog, sale, selection, role: 'watcher' as const }
  assert.ok(modelOptions(catalog, sale).some((o) => o.model === model))
  assert.equal(pickModel(base), 'model_missing')
  assert.equal(pickModel({ ...base, assigned: model }), 'model_missing')
  assert.deepEqual(deskModels({ catalog, rules, selection }, sale), [])
  const fixed = pickModel({ ...base, fixed: model })
  assert.ok(typeof fixed !== 'string' && fixed.entry.model === model)
})

await test('a superseded model proposes its successor and never switches by itself', () => {
  const { catalog } = build()
  const model = 'anthropic/claude-opus-5.5'
  assert.equal(modelState(catalog, model, sale), 'superseded')
  const option = modelOptions(catalog, sale, [model]).find((o) => o.model === model)
  assert.equal(option?.successor, 'anthropic/claude-opus-5.6')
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

await test('Opus and Sonnet 5.6 supersede 5.5 even when only the new Opus stores input', () => {
  const data = sample()
  const older = ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5']
  const newer = older.map((id) => id.replace('5.5', '5.6'))
  data.models.data = data.models.data.filter((m) => [...older, ...newer].includes(m.id))
  const previous = build(without(without(data, newer[0]!), newer[1]!)).catalog
  for (const before of [null, previous]) {
    const { catalog } = buildCatalog(data, [], before, now + catalogEvery, older)!
    assert.deepEqual(ids(catalog), newer)
    const choices = modelOptions(catalog, sale, older)
    for (const [i, id] of older.entries()) {
      const old = choices.find((o) => o.model === id)
      assert.equal(old?.state, 'superseded')
      assert.equal(old?.successor, newer[i])
      assert.equal(choices.find((o) => o.model === newer[i])?.state, 'offered')
    }
    const opus = choices.find((o) => o.model === newer[0])!
    assert.deepEqual(opus.storage, { kind: 'kept', days: 30 })
    assert.deepEqual(
      opus.operators,
      catalog.models.find((m) => m.model === opus.model)!.hosts.map((h) => h.name),
    )
  }
})

await test('Connect and Cloud follow the series and keep explicit choices per organization', () => {
  const agentId = AgentId.parse('2b1d6f0e-6c1b-4a57-8f0e-0d9a4f1c7e55')
  const latest = 'anthropic/claude-opus-5.6'
  const pin = 'anthropic/claude-sonnet-5.6'
  // The newer Sonnet is cheaper and better than the older Opus and replaces it.
  const previous = build(without(without(sample(), latest), pin)).catalog
  const { catalog } = build()
  const lead = { agentId, role: 'strategist' as const, assignment: null }
  const auto = { ...lead, policy: { policy: 'auto' as const } }
  const team = { rules, selection: { policy: 'auto' as const } }
  const fixed = (model: string) => ({
    ...lead,
    policy: { policy: 'fixed' as const, fixedModel: { provider: 'crawlfoundry' as const, model } },
  })
  for (const channel of ['connect', 'cloud'] as const) {
    const before = publishCatalog(previous, '1', channel)
    assert.equal(before.defaultModel, 'anthropic/claude-opus-5.5')
    assert.equal(platformOrder(team, before, channel, auto)?.price.model, before.defaultModel)
    const offer = publishCatalog(catalog, '1', channel)
    assert.equal(offer.defaultModel, latest)
    assert.notEqual(offer.tariff, before.tariff)
    assert.notEqual(offer.tariff, publishCatalog(catalog, '1.1', channel).tariff)
    assert.equal(offer.fetchedAt, catalog.fetchedAt)
    assert.ok(!('earlier' in offer) && !('selection' in offer))
    const consent = { policy: 'chosen' as const, models: [latest], stored: [latest] }
    assert.equal(
      platformOrder({ rules, selection: consent }, offer, channel, fixed(latest))?.price.model,
      latest,
    )
    assert.equal(platformOrder(team, offer, channel, fixed(latest)), null)
    assert.notEqual(platformOrder(team, offer, channel, auto)?.price.model, latest)
    const privateList = structuredClone(catalog)
    const opus = privateList.models.find((m) => m.model === latest)!
    opus.storage = { kind: 'none' }
    opus.price.route!.storage = 'none'
    const updated = publishCatalog(privateList, '1', channel)
    assert.equal(platformOrder(team, updated, channel, auto)?.price.model, latest)
    const order = (list: AgentModelCatalog, fx = '1') =>
      platformOrder(team, publishCatalog(list, fx, channel), channel, auto)
    const approved = order(privateList)
    assert.ok(approved?.tariff)
    assert.notEqual(approved.tariff, updated.tariff)
    const matches = (p: { tariff: string }) => p.tariff === approved.tariff
    const reordered = { ...updated, defaultModel: pin }
    assert.equal(platformOrder(team, reordered, channel, auto)?.price.model, pin)
    assert.deepEqual(platformOrder(team, reordered, channel, auto, matches), approved)
    assert.equal(
      platformOrder(team, offer, channel, auto, (p) => p.price.model === latest),
      null,
    )
    const refreshed = structuredClone(privateList)
    refreshed.fetchedAt++
    refreshed.models.find((m) => m.model === pin)!.price.outputUsdPer1M = '123'
    assert.deepEqual(order(refreshed), approved)
    assert.notEqual(order(refreshed, '1.1')?.tariff, approved.tariff)
    const ordered = refreshed.models.find((m) => m.model === latest)!
    ordered.price.outputUsdPer1M = '123'
    assert.notEqual(order(refreshed)?.tariff, approved.tariff)
    ordered.price = structuredClone(opus.price)
    ordered.price.route!.operators = ['another']
    assert.notEqual(order(refreshed)?.tariff, approved.tariff)
    assert.equal(platformOrder(team, offer, channel, fixed(pin))?.price.model, pin)
    assert.equal(platformOrder(team, offer, channel, fixed('unknown/model')), null)
    assert.equal(platformOrder(team, offer, channel, fixed(before.defaultModel)), null)
    const unpriced = structuredClone(catalog)
    unpriced.models.find((m) => m.model === pin)!.price.outputUsdPer1M = '0'
    assert.ok(!publishCatalog(unpriced, '1', channel).models.some((m) => m.model === pin))
    // Without an offered release of the series the recommendation is what automatic takes.
    const replaced = publishCatalog(build(without(sample(), latest)).catalog, '1', channel)
    assert.ok(!replaced.models.some((m) => m.series === 'anthropic/claude-opus'))
    const barred = publishCatalog(catalog, '1', channel, { ...rules, blocked: [latest] })
    for (const other of [replaced, barred]) {
      assert.equal(other.defaultModel, pin)
      assert.equal(platformOrder(team, other, channel, auto)?.price.model, pin)
    }
  }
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

await test('automatic carries a consent, but only an agent fixed to that model may use it', () => {
  const { catalog } = build()
  const opus = 'anthropic/claude-opus-5.6'
  const other = catalog.models.find((m) => m.storage.kind !== 'none' && m.model !== opus)!.model
  // Rows and answers without the field stay what they were.
  assert.deepEqual(ModelSelection.parse({ policy: 'auto' }), { policy: 'auto' })
  const selection = ModelSelection.parse({ policy: 'auto', stored: [opus] })
  for (const broken of [
    { policy: 'auto', stored: [] },
    { policy: 'auto', stored: [opus, opus] },
    { policy: 'auto', models: [opus] },
  ])
    assert.ok(!ModelSelection.safeParse(broken).success)

  const state = (used: string[], given?: ModelSelection) =>
    modelOptions(catalog, sale, used, given).find((o) => o.model === opus)?.state
  assert.equal(state([opus], { policy: 'auto' }), 'storage_changed', 'in use, but nobody agreed')
  assert.equal(state([opus], selection), 'offered')
  assert.equal(state([], { policy: 'auto' }), 'offered')
  assert.equal(state([opus]), 'offered', 'the operator sees the offer, not one organization')

  const agentId = AgentId.parse('2b1d6f0e-6c1b-4a57-8f0e-0d9a4f1c7e55')
  const strict = { ...rules, allowStorage: false }
  const fixed = (model: string) => ({
    policy: 'fixed' as const,
    fixedModel: { provider: 'crawlfoundry' as const, model },
  })
  const auto = { policy: 'auto' as const }
  const assigned = (chosenBy: 'user' | 'strategist') => ({
    ...{ agent: agentId, provider: 'crawlfoundry' as const, model: opus },
    ...{ chosenBy, reason: 'Probe', decidedAt: now, briefVersion: 1 },
  })
  for (const channel of ['selfhost', 'connect', 'cloud'] as const) {
    const offer = channel === 'selfhost' ? null : publishCatalog(catalog, '1', channel)
    const order = (
      model: ReturnType<typeof fixed> | typeof auto,
      assignment: ReturnType<typeof assigned> | null = null,
      on = rules,
    ) => {
      const desk = { rules: on, selection }
      const input = { role: 'strategist' as const, agentId, policy: model, assignment }
      if (offer && channel !== 'selfhost')
        return platformOrder(desk, offer, channel, input)?.price.model ?? null
      const picked = orderModel({
        ...{ desk: { ...desk, catalog }, sale: { eurPerUsd: '1', channel } },
        ...input,
      })
      return typeof picked === 'string' ? null : picked.price.model
    }
    assert.equal(order(fixed(opus)), opus)
    assert.equal(order(fixed(opus), null, strict), null, 'the operator stays above every consent')
    assert.equal(order(fixed(other)), null, 'another model needs its own consent')
    const taken = order(auto)
    assert.ok(taken && catalog.models.find((m) => m.model === taken)?.storage.kind === 'none')
    for (const by of ['user', 'strategist'] as const)
      assert.notEqual(order(auto, assigned(by)), opus, 'a task cannot use the consent')
    // The page names exactly what the next run takes.
    const sold = { rules, eurPerUsd: '1', channel }
    assert.equal(strategistModel({ catalog, rules, selection }, sold, offer), taken)
    const nothing = { ...sold, rules: { ...rules, blocked: ids(catalog) } }
    const closed = offer && { ...offer, models: [], defaultModel: null }
    assert.equal(strategistModel({ catalog, rules, selection }, nothing, closed), null)
  }
  const offered = deskModels({ catalog, rules, selection }, sale)
  assert.ok(offered.length && !offered.some((m) => m.model === opus))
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

await test('a refused cap is compared with live rates once, without resending the order', async () => {
  const model = 'mistralai/mistral-5-flash'
  const discounted = sample()
  for (const row of discounted.endpoints.data)
    if (row.model_id === model) Object.assign(row.pricing, { discount: 0.5 })
  const before = build(discounted).catalog
  const price = before.models.find((m) => m.model === model)!.price
  assert.equal(price.inputUsdPer1M, '0.105', 'prompt already includes the discount')
  const change = (prompt: string, completion: string) => {
    const data = sample()
    for (const row of data.endpoints.data)
      if (row.model_id === model) row.pricing = { prompt, completion }
    return build(data, before, now + 1).catalog
  }
  const gone = build(without(sample(), model), before, now + 1).catalog
  for (const [catalog, expected] of [
    [change('0.00000021', '0.0000006'), 'model_price'],
    [change('0.000000105', '0.00000031'), 'model_price'],
    [change('0.0000001', '0.0000002'), 'model_unavailable'],
    [build(sample(), before, now + 1).catalog, 'model_unavailable'],
    [gone, 'model_unavailable'],
    [null, 'model_unavailable'],
  ] as const) {
    let checks = 0
    const tools = [{ name: 'read', description: 'Reads.', parameters: {} }]
    const refresh = () => {
      checks++
      return catalog ? Promise.resolve(catalog) : Promise.reject(new Error('Offline'))
    }
    const bodies: unknown[] = []
    const client = openRouterChat({ price, apiKey: 'fixture', refresh }, (input) => {
      bodies.push(JSON.parse(input.body!) as unknown)
      return Promise.reject(new ProviderResponse(404))
    })
    const result = await client.chat(
      { model, messages: [{ role: 'user', content: 'Hello' }], tools, maxOutputTokens: 10 },
      () => Promise.resolve(true),
    )
    assert.ok(!result.ok && result.confirmedUnbilled)
    assert.equal(result.reason, expected)
    assert.equal(checks, 1)
    assert.equal(bodies.length, 1)
    assert.deepEqual((bodies[0] as { provider: { max_price: unknown } }).provider.max_price, {
      prompt: 0.105,
      completion: 0.3,
    })
  }
})

function memory(saved: AgentModelCatalog | null) {
  const state = { saved }
  const store: CatalogStore = {
    state: () => Promise.resolve({ catalog: state.saved, excluded: [], used: [] }),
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
  data.models = sample().models
  assert.equal((await refreshCatalog({ store, send, now: later + 3_600_000 })).status, 'updated')
  const former = memory({ ...good!, models: [] })
  assert.equal((await refreshCatalog({ store: former.store, send, now: now + 1 })).status, 'updated')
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

await test('automatic follows a newer release on the next order even when its price rose', () => {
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
  const update = () => buildCatalog(data, [], first, now + catalogEvery, [old])!.catalog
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
  const { catalog } = buildCatalog(sample(), [], null, now, [old])!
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

await test('a silent relay never holds a page or a transaction for long', async () => {
  const grant = randomUUID()
  const silent = () => Promise.withResolvers<never>().promise
  await assert.rejects(readOffer(silent, grant, 5), { code: 'unavailable' })
  const broken = () => Promise.reject(new Error('Network'))
  await assert.rejects(readOffer(broken, grant), { code: 'unavailable' })
  await assert.rejects(
    readOffer(() => Promise.resolve(null), null),
    { code: 'forbidden' },
  )
  assert.equal(await readOffer(() => Promise.resolve(null), grant), null)
})

await test('a silent relay postpones only the planned starts through Connect', async () => {
  const { catalog } = build()
  const grantId = randomUUID()
  const selection = { policy: 'auto' as const }
  const candidate = {
    ...{ packageId: PackageId.parse(randomUUID()), brief: 1, own: false, role: 'maker' as const },
    ...{ model: selection, capCents: null, assignment: null, models: null },
  }
  const planned = (['connect', 'connect', 'own_key'] as const).map((source) => ({
    source,
    row: {
      ...{ agentId: id(), workspaceId: site, role: 'maker' as const, pace: 'daily' as const },
      ...{ timeZone: 'Europe/Berlin', slot: null, outcome: null, checkedAt: null },
    },
  }))
  const pass = async (answer: ReadPlatformCatalog, failFirst = false) => {
    let asked = 0
    const models: string[] = []
    const sources: string[] = []
    const reasons: string[] = []
    const store: StartStore = {
      planned: () => Promise.resolve(planned.map((p) => p.row)),
      async start(due, _at, choose) {
        if (failFirst) {
          failFirst = false
          throw new Error('Failed to record start')
        }
        const { source } = planned.find((p) => p.row.agentId === due.agentId)!
        await Promise.resolve()
        const desk =
          source === 'connect'
            ? { rules, selection, revision: 0, catalog: null, connectGrant: grantId, approved: null }
            : { rules, selection, revision: 0, catalog, approved: null }
        const choice = choose({ ...candidate, source }, desk)
        if (!choice || choice === 'payer') return choice ?? 'no_model'
        if ('reason' in choice) {
          reasons.push(choice.reason)
          return 'refused'
        }
        sources.push(source)
        models.push(choice.model!)
        return 'started'
      },
    }
    const read: ReadPlatformCatalog = (grant) => {
      asked++
      return answer(grant)
    }
    const connect = { grantId, catalog: read }
    const outcomes = await startPass({
      ...{ store, own: false, connect, eurPerUsd: () => '1', clock: () => now },
    })
    assert.equal(asked, 1)
    return { outcomes: outcomes.toSorted(), models, sources, reasons }
  }
  const offer = publishCatalog(catalog, '1', 'connect')
  const open = await pass(() => Promise.resolve(offer))
  assert.deepEqual(open.outcomes, ['started', 'started', 'started'])
  for (const model of open.models) assert.ok(offer.models.some((m) => m.model === model))
  const silent = await pass(() => Promise.reject(new Error('Network')))
  assert.deepEqual(silent.outcomes, ['refused', 'refused', 'started'])
  assert.deepEqual(silent.reasons, ['relay_unavailable', 'relay_unavailable'])
  assert.deepEqual(silent.sources, ['own_key'])
  assert.equal(silent.models.length, 1)
  const interrupted = await pass(() => Promise.resolve(offer), true)
  assert.deepEqual(interrupted.outcomes, ['started', 'started'])
  const refused = await pass(() => Promise.reject(new Fault('forbidden')))
  assert.deepEqual(refused.outcomes, ['payer', 'payer', 'started'])
})

await test('the strategist of a run through Connect assigns what the relay offers', async () => {
  const offer = publishCatalog(build().catalog, '1', 'connect')
  const grantId = randomUUID()
  const selection = { policy: 'auto' as const }
  const sold = deskModels({ catalog: build().catalog, rules, selection }, sale)
  const wanted = sold.find((m) => !platformModels.some((p) => p.model === m.model))!.model
  const price = priceProof(offer.models.find((m) => m.model === wanted)!.price)
  const lead = agentCard('strategist', 'strategist')
  const maker = agentCard('maker', 'content_maker')
  const assigned = async (catalog: ReadPlatformCatalog, connectGrant = grantId) => {
    const open = task(null)
    const { store, state, runId } = fakeStore({
      agent: lead,
      team: [lead, maker],
      tasks: [open],
      info: { model: wanted, price, connect: { grantId }, priceVersion: 1, maximumCents: 500 },
    })
    store.models = () => Promise.resolve({ rules, selection, connectGrant })
    store.openRemote = () => Promise.resolve(true)
    store.receipt = () => Promise.resolve(true)
    const plan = call('plan_task', {
      packageId: open.packageId,
      goal: 'More clicks for the pricing page',
      rationale: 'Clicks fell by 30 %',
      assignee: maker.agentId,
      model: { provider: 'crawlfoundry', model: wanted },
      reason: 'A shorter writing task',
      acceptance: ['Title under 60 characters'],
      knowledge: [],
      verify: { method: 'observe', windowDays: 28 },
    })
    const base = connectAgents({
      ...{ id: grantId, simulated: true, priceVersion: 1 },
      send: () => Promise.resolve({ kind: 'agent-unknown' }),
    })
    const connect: ConnectAgents = {
      ...base,
      catalog,
      run: (run) => ({
        open: () => Promise.resolve('ready'),
        close: () => base.close(run),
        turn: (round) =>
          Promise.resolve({
            outcome: reply([round === 1 ? plan : call('finish', { summary: 'Planned' })]),
            spentCents: 1,
          }),
      }),
    }
    const { deps } = fakeModels(() => assert.fail('No own model call'))
    const channel = () => Promise.resolve('connect' as const)
    const result = await runAgent(runId, { ...deps, store, connect, channel })
    assert.partialDeepStrictEqual(result, { status: 'settled', state: 'completed' })
    const written = state.writes.findLast((w) => w.op === 'brief')
    return (written?.args[2] as WorkBrief | undefined)?.assignment?.model
  }
  assert.equal(await assigned(() => Promise.resolve(offer)), wanted)
  // An older relay sells the built-in models.
  assert.equal(await assigned(() => Promise.resolve(null)), platformModels[0].model)
  assert.equal(await assigned(() => Promise.reject(new Error('Network'))), undefined)
  assert.equal(await assigned(() => Promise.resolve(offer), randomUUID()), undefined)
})

await test('the relay refuses an old order for a model the operator closed', async () => {
  const { catalog } = build()
  const model = platformModels.find((p) => !catalog.models.some((m) => m.model === p.model))!.model
  const price = platformPrice(model)!
  const entry = { ...catalog.models[0]!, model, release: model, price }
  const retired = { model, name: model, maker: entry.maker, successor: null, entry }
  const reached = new Error('Reached the order')
  const order = async (change: Partial<AgentModelCatalog>, blocked: string[] = []) => {
    const listed = { catalog: { ...catalog, ...change }, rules: { ...rules, blocked }, eurPerUsd: '1' }
    let calls = 0
    // The first question reads the list, the second one would reserve the order.
    const db = {
      serviceMode: 'connect-cloud',
      entry: () => (calls++ ? Promise.reject(reached) : Promise.resolve(listed)),
    } as never
    const relay = agentRelay({
      simulated: true,
      available: () => [],
      open: (choice) => ({
        eurPerUsd: '1',
        price: choice.price ?? price,
        client: { chat: () => assert.fail('No model call') },
      }),
    })
    const profile = {
      ...{ model, priceHash: priceProof(price).hash, playbookVersion, name: null, instructions: '' },
      ...{ type: 'strategist' as const, role: 'strategist' as const, workTypes: [], evidence: [] },
      ...{ knowledge: false, company: false },
    }
    const call = {
      ...{ action: 'agent-open' as const, operation: randomUUID(), priceVersion: 1 },
      ...{ maximumCents: 50, profile },
    }
    await relay(db, { call } as never, 'key')
  }
  const closed = { code: 'forbidden' }
  await assert.rejects(order({ retired: [] }), reached)
  await assert.rejects(order({ retired: [{ ...retired, state: 'superseded' }] }), reached)
  await assert.rejects(order({ retired: [] }, [model]), closed)
  await assert.rejects(order({ retired: [{ ...retired, state: 'superseded' }] }, [model]), closed)
  await assert.rejects(order({ retired: [{ ...retired, state: 'withdrawn' }] }), closed)
  await assert.rejects(order({ retired: [], held: [{ model, price, since: now }] }), closed)
})
await test('Connect rejects unusable characters anywhere in a model reply before charging', async () => {
  const catalog = publishCatalog(build().catalog, '1', 'connect')
  const entry = catalog.models.find((m) => m.price.route?.storage === 'none')!
  const priceHash = priceProof(entry.price).hash
  const profile = {
    model: entry.model,
    priceHash,
    tariff: modelTariff('connect', '1', priceHash),
    playbookVersion,
    name: null,
    instructions: '',
    type: 'strategist' as const,
    role: 'strategist' as const,
    workTypes: [],
    evidence: [],
    knowledge: false,
    company: false,
  }
  const operation = randomUUID()
  const line = await agentLine(
    {
      saleId: randomUUID(),
      operation,
      state: 'sent',
      product: 'agent',
      maximumCents: 500,
      chargedCents: null,
      receipt: null,
      parts: [],
      offer: {
        externalUsd: '3',
        eurPerUsd: '1',
        maximumCents: 500,
        supplier: 'openrouter',
        agentHash: profileHash(profile),
      },
    },
    {
      action: 'agent-turn',
      operation,
      profile,
      round: 1,
      messages: [{ role: 'user', content: 'Check' }],
    },
    catalog,
    () => Promise.resolve(null),
  )
  assert.ok(line && line !== 'budget')
  const tool = { id: 'one', name: 'read_task', arguments: '{}' }
  const accept = (text: string, call = tool) =>
    line.text.accept({
      ok: true,
      text,
      toolCalls: [call],
      usage: { inputTokens: 10, outputTokens: 5, costUsd: '0.01' },
    })
  assert.ok(accept('😀'))
  for (const invalid of ['\0', '\ud800', '\udfff']) {
    assert.equal(accept('x'.repeat(4001) + invalid), null)
    assert.equal(accept('Next', { ...tool, id: invalid }), null)
    assert.equal(accept('Next', { ...tool, arguments: invalid }), null)
  }
})
