import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { AgentModelCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { dashboard } from '@crawlfoundry/core'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { openRouterChat } from '../../packages/core/src/providers/agent-models.ts'
import { catalogAge, orderModel, priceProof } from '@crawlfoundry/core/agent-model-catalog'
import {
  agentModelsControl,
  agentModelsView,
  catalogStore,
  refreshModels,
  priceRefresh,
  setAgentModels,
  setModelRules,
} from '@crawlfoundry/core/agent-model-catalog-service'
import {
  buildCatalog,
  catalogEvery,
  catalogSources,
  reviewedSource,
  type CatalogData,
} from '@crawlfoundry/core/agent-model-catalog-source'
import { configureAgent } from '@crawlfoundry/core/agents'
import { agentModels, agents, type Database, type Principal } from '@crawlfoundry/database'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { setup, type TestSystem } from '../setup.ts'
import { admission, agent } from './action-agent-fixture.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
const hub = {
  refresh: () => Promise.resolve(),
  profile: () => ({ ai: { openrouter: { settings: { eurPerUsd: '1' } } } }),
}
const conflict = { code: 'conflict' }
const forbidden = { code: 'forbidden' }

async function actorOf(
  t: TestSystem,
  who: Extract<Principal, { kind: 'session' }>,
  team: OrganizationId,
) {
  const { directory } = await dashboard(t.app, who)
  const access = directory?.organizations.find((o) => o.organizationId === team)
  assert.ok(access)
  return { ...who, expectedAccess: access.accessRevision }
}
// The three public answers from the stored sample. Nothing leaves the machine.
const answers = (request: { url: string; headers?: Record<string, string>; body?: string }) => {
  assert.equal(request.body, undefined)
  assert.deepEqual(request.headers, { accept: 'application/json' })
  const key = (['models', 'endpoints', 'providers'] as const).find(
    (k) => catalogSources[k] === request.url,
  )
  if (key) return Promise.resolve(JSON.stringify(data[key]))
  const rows = (data.reviewed as { data: { model_id: string }[] }).data
  const endpoints = rows.filter((e) => reviewedSource(e.model_id) === request.url)
  assert.ok(endpoints.length)
  return Promise.resolve(JSON.stringify({ data: { endpoints } }))
}
async function stored(worker: Database, now = Date.now()) {
  assert.equal((await refreshModels(worker, answers, now)).status, 'updated')
  return (await catalogStore(worker).state()).catalog!
}
const free = (list: AgentModelCatalog) => list.models.filter((m) => m.storage.kind === 'none')
const saveAgain = (worker: Database, catalog: AgentModelCatalog) =>
  worker.process((tx) => agentModels.save(tx, catalog, catalog.fetchedAt))

await test('simultaneous refusals share a check and a failed check also consumes ten minutes', async () => {
  await using t = await setup()
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const first = await stored(worker, Date.now() - 60_000)
  let lists = 0
  const send = (request: Parameters<typeof answers>[0]) => {
    if (request.url === catalogSources.models) lists++
    return answers(request)
  }
  const refresh = priceRefresh(worker.process, send)
  const other = priceRefresh(t.app.entry, send)
  const price = first.models[0]!.price
  let posts = 0
  const refused = (check: typeof refresh) =>
    openRouterChat({ price, apiKey: 'fixture', refresh: check }, () => {
      posts++
      return Promise.reject(new ProviderResponse(404))
    }).chat(
      {
        model: price.model,
        messages: [],
        tools: [{ name: 'read', description: 'Reads.', parameters: {} }],
        maxOutputTokens: 10,
      },
      () => Promise.resolve(true),
    )
  const results = await Promise.all([refused(refresh), refused(refresh), refused(other)])
  for (const result of results) assert.ok(!result.ok && result.reason === 'model_unavailable')
  assert.equal(posts, 3)
  assert.equal(lists, 1)
  const updated = (await catalogStore(worker).state()).catalog!
  assert.ok(updated.fetchedAt > first.fetchedAt)
  assert.deepEqual(await other(), updated)
  assert.equal(lists, 1)

  const expire = () =>
    t.admin.query('UPDATE app.agent_model_catalog SET price_check_at=billing.now_ms()-600001')
  await expire()
  let attempts = 0
  const offline = priceRefresh(t.app.entry, (request) => {
    if (request.url === catalogSources.models) attempts++
    return Promise.reject(new Error('Offline'))
  })
  assert.equal(await offline(), null)
  assert.equal(attempts, 1)
  assert.equal(await refresh(), null)
  assert.equal(lists, 1)
  assert.deepEqual((await catalogStore(worker).state()).catalog, updated)
  await expire()
  assert.ok(await refresh())
  assert.equal(lists, 2)
})

await test('the public list excludes historical failures without charging the operator', async () => {
  await using t = await setup()
  const failed = buildCatalog(data, [], null, 1)!.catalog.models[0]!
  await t.admin.query(
    `INSERT INTO app.agent_model_probe(release,tested_at,value)
      VALUES ($1,1,jsonb_build_object('release',$1::text,'passed',false,'failure','no_tool_call','costUsd','0','testedAt',1))`,
    [failed.release],
  )
  const store = { process: t.app.entry }
  assert.equal((await refreshModels(store, answers)).status, 'updated')
  const { catalog, excluded } = await catalogStore(store).state()
  assert.deepEqual(excluded, [failed.release])
  assert.ok(catalog?.models.length && !catalog.models.some((m) => m.release === failed.release))
  assert.deepEqual(
    (await t.admin.query('SELECT count(*)::int AS orders FROM app.agent_model_test')).rows,
    [{ orders: 0 }],
  )
})

await test('the list belongs to the installation, the selection only to its organization', async () => {
  await using t = await setup()
  const { owner, reader, other, org: team, foreignOrg, a } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const mine = await actorOf(t, owner, team)
  const theirs = await actorOf(t, other, foreignOrg)
  await assert.rejects(agentModelsView(t.app, mine, team, hub), { code: 'not_found' })

  const day = Date.now()
  const list = await stored(worker, day)
  assert.equal(
    (await refreshModels(worker, () => assert.fail('Asked twice'), day + 1)).status,
    'current',
  )
  const offline = () => Promise.reject(new Error('Offline'))
  assert.equal((await refreshModels(worker, offline, day + catalogEvery)).status, 'unavailable')
  assert.deepEqual((await catalogStore(worker).state()).catalog, list)
  assert.equal(await saveAgain(worker, list), false)

  const before = await agentModelsView(t.app, mine, team, hub)
  assert.deepEqual([before.selection, before.revision, before.canManage], [{ policy: 'auto' }, 0, true])
  assert.equal(before.options.length, list.models.length)
  assert.equal(before.checkedAt, day)
  assert.equal(before.stale, false)
  const threshold = day + 3 * 86_400_000
  assert.equal(catalogAge(day, threshold - 1).stale, false)
  assert.equal(catalogAge(day, threshold).stale, true)

  // An automatic strategist is allowed now. A bulk change moves both agents.
  const lead = { ...agent('strategist', 500), model: { policy: 'auto' as const } }
  const writer = agent('content_maker', 500, a)
  for (const member of [lead, writer]) await configureAgent(t.app, mine, team, member)
  const [first, second, third] = free(list).map((m) => m.model)
  const fixed = (model: string) => ({
    ...{ policy: 'fixed' as const, fixedModel: { provider: 'crawlfoundry' as const, model } },
  })
  const both = (model: string, revision: number) =>
    [lead, writer].map(({ agentId }) => ({ agentId, revision, model: fixed(model) }))
  const pick = (
    actor: Principal,
    id: OrganizationId,
    models: string[],
    revision: number,
    change: ReturnType<typeof both>,
  ) =>
    setAgentModels(t.app, actor, id, hub, {
      ...{ selection: { policy: 'chosen', models }, revision, agents: change },
    })
  const saved = await pick(mine, team, [first!, second!], 0, both(first!, 1))
  assert.deepEqual([saved.selection, saved.revision], [{ policy: 'chosen', models: [first, second] }, 1])
  const moved = await t.app.read(owner, (tx) => agents.overview(tx, team))
  assert.deepEqual(
    new Set(moved.agents.map((x) => JSON.stringify(x.model))),
    new Set([JSON.stringify(fixed(first!))]),
  )

  // A refused part leaves everything as it was.
  await assert.rejects(pick(mine, team, [second!, third!], 1, both(third!, 1)), conflict)
  await assert.rejects(pick(mine, team, [second!], 1, both(first!, 2)), conflict)
  await assert.rejects(pick(mine, team, [second!], 0, []), conflict)
  await assert.rejects(pick(mine, team, ['made/up'], 1, []), conflict)
  assert.deepEqual(await agentModelsView(t.app, mine, team, hub), saved)

  // Another organization neither sees nor changes it.
  const foreign = await agentModelsView(t.app, theirs, foreignOrg, hub)
  assert.deepEqual([foreign.selection, foreign.revision], [{ policy: 'auto' }, 0])
  for (const attempt of [
    () => agentModelsView(t.app, { ...theirs, expectedAccess: mine.expectedAccess }, team, hub),
    () => pick({ ...theirs, expectedAccess: mine.expectedAccess }, team, [first!], 1, []),
  ])
    await assert.rejects(attempt(), (e: { code?: string }) =>
      ['forbidden', 'not_found'].includes(e.code!),
    )
  await assert.rejects(
    t.app.write(other, (tx) => agentModels.select(tx, team, { policy: 'auto' }, 1)),
    forbidden,
  )
  await assert.rejects(
    t.app.read(other, (tx) => agentModels.view(tx, team)),
    forbidden,
  )
  await assert.rejects(
    t.app.write(reader, (tx) => agentModels.select(tx, team, { policy: 'auto' }, 1)),
    forbidden,
  )
  await pick(theirs, foreignOrg, [third!], 0, [])
  assert.deepEqual(await agentModelsView(t.app, mine, team, hub), saved)
  const direct = await t.admin.query<{ open: boolean }>(
    `SELECT bool_or(has_table_privilege(r,c,'SELECT,INSERT,UPDATE,DELETE')) AS open
     FROM unnest(ARRAY['cf_app','cf_worker']) r, unnest(ARRAY['app.agent_model_catalog','app.agent_model_probe',
       'app.agent_model_rules','app.agent_model_selection','jobs.agent_run_price']) c`,
  )
  assert.equal(direct.rows[0]?.open, false)

  // Input is stored only after a person of this organization agreed.
  const opus = list.models.find((m) => m.storage.kind === 'kept')!.model
  const agree = (stored: string[] | undefined, revision: number, models = [second!, opus]) =>
    setAgentModels(t.app, mine, team, hub, {
      ...{ selection: { policy: 'chosen', models, ...(stored && { stored }) }, revision, agents: [] },
    })
  await assert.rejects(agree(undefined, 1), conflict)
  await assert.rejects(agree([second!], 1, [second!]), conflict)
  const agreed = await agree([opus], 1)
  assert.deepEqual(agreed.selection, { policy: 'chosen', models: [second, opus], stored: [opus] })
  const mayStart = async (id: OrganizationId, model: string) =>
    (await t.admin.query<{ ok: boolean }>('SELECT app.agent_model_open($1,$2) ok', [id, model])).rows[0]
      ?.ok
  assert.equal(await mayStart(team, opus), true)
  assert.equal(await mayStart(foreignOrg, opus), false)
  assert.equal(await mayStart(foreignOrg, third!), true)
  await t.admin.query("UPDATE app.agent_model_selection SET stored='{}' WHERE organization_id=$1", [
    team,
  ])
  assert.equal(await mayStart(team, opus), false)
  const asked = (await agentModelsView(t.app, mine, team, hub)).options
  assert.equal(asked.find((o) => o.model === opus)?.state, 'storage_changed')
  await agree([opus], 2)

  // Only the operator sets rules. They hold for every organization.
  await assert.rejects(agentModelsControl(t.app, mine, hub), forbidden)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  assert.equal((await agentModelsControl(t.app, mine, hub)).rules.allowStorage, true)
  const rules = { blocked: [first!], maximumRunCents: null, allowStorage: false, revision: 0 }
  await assert.rejects(setModelRules(t.app, theirs, hub, rules), forbidden)
  assert.equal((await setModelRules(t.app, mine, hub, rules)).rules.revision, 1)
  await assert.rejects(setModelRules(t.app, mine, hub, rules), conflict)
  const blocked = await agentModelsView(t.app, mine, team, hub)
  assert.equal(blocked.storageBlocked, true)
  const states = blocked.options
  assert.equal(states.find((o) => o.model === opus)?.state, 'blocked')
  assert.equal(await mayStart(team, opus), false)
  assert.ok(
    !(await agentModelsView(t.app, theirs, foreignOrg, hub)).options.some(
      (o) => o.model === first || o.storage.kind !== 'none',
    ),
  )
})

await test('on automatic one agent moves to a model that stores input and nothing else opens', async () => {
  await using t = await setup()
  const { owner, reader, other, org: team, foreignOrg, a } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const mine = await actorOf(t, owner, team)
  const [old, opus] = ['anthropic/claude-opus-5.5', 'anthropic/claude-opus-5.6']
  const auto = { policy: 'auto' as const }
  const fixed = (model: string) => ({
    ...{ policy: 'fixed' as const, fixedModel: { provider: 'crawlfoundry' as const, model } },
  })
  const lead = { ...agent('strategist', 500), model: fixed(old) }
  const writer = { ...agent('content_maker', 500, a), model: auto }
  for (const member of [lead, writer]) await configureAgent(t.app, mine, team, member)
  const catalog = await stored(worker)
  const storing = catalog.models.filter((m) => m.storage.kind !== 'none')
  const price = (model: string) => catalog.models.find((m) => m.model === model)!.price
  const second = storing.find((m) => m.model !== opus)!.model

  // Nothing moves by itself. The strategist stays where it is and learns about the successor.
  const before = await agentModelsView(t.app, mine, team, hub)
  assert.deepEqual([before.selection, before.revision], [auto, 0])
  const outdated = before.options.find((o) => o.model === old)
  assert.deepEqual([outdated?.state, outdated?.successor], ['superseded', opus])
  const now = catalog.models.find((m) => m.model === before.strategistModel)
  assert.equal(now?.storage.kind, 'none')

  const allowed = async (id: OrganizationId, model: string) =>
    (
      await t.admin.query<{ ok: boolean[] }>(
        'SELECT ARRAY[app.agent_model_open($1,$2),app.agent_price_permitted($1,$3)] ok',
        [id, model, price(model)],
      )
    ).rows[0]?.ok
  const [open, shut] = [
    [true, true],
    [false, false],
  ]
  const set = (consent: string[], revision: number, model?: string, at = 1) =>
    setAgentModels(t.app, mine, team, hub, {
      selection: { ...auto, ...(consent.length && { stored: consent }) },
      revision,
      agents: model === undefined ? [] : [{ agentId: lead.agentId, revision: at, model: fixed(model) }],
    })
  assert.deepEqual(await allowed(team, opus), shut)
  // Consent needs an agent that takes the model, and the agent needs the consent to its own.
  await assert.rejects(set([opus], 0), conflict)
  await assert.rejects(set([], 0, opus), conflict)
  await assert.rejects(set([second], 0, opus), conflict)
  await assert.rejects(set([opus, second], 0, opus), conflict)
  await assert.rejects(set([free(catalog)[0]!.model], 0, free(catalog)[0]!.model), conflict)
  await assert.rejects(set(['made/up'], 0, 'made/up'), conflict)
  assert.deepEqual(await agentModelsView(t.app, mine, team, hub), before)

  const saved = await set([opus], 0, opus)
  assert.deepEqual([saved.selection, saved.revision], [{ ...auto, stored: [opus] }, 1])
  assert.equal(saved.options.find((o) => o.model === opus)?.state, 'offered')
  assert.equal(saved.strategistModel, before.strategistModel, 'automatic takes what it took before')
  const agentsNow = (await t.app.read(owner, (tx) => agents.overview(tx, team))).agents
  assert.deepEqual(agentsNow.find((x) => x.agentId === lead.agentId)?.model, fixed(opus))
  assert.deepEqual(agentsNow.find((x) => x.agentId === writer.agentId)?.model, auto)
  assert.deepEqual(await allowed(team, opus), open)
  assert.deepEqual(await allowed(team, second), shut, 'another model needs its own consent')
  assert.deepEqual(await allowed(foreignOrg, opus), shut, 'another organization never agreed')

  // The worker reads the same choice. Only the fixed agent gets the model.
  const desk = await worker.process((tx) => agentModels.runDesk(tx, a, null))
  assert.deepEqual(desk?.selection, { ...auto, stored: [opus] })
  const taken = (policy: typeof auto | ReturnType<typeof fixed>) => {
    const { agentId } = writer
    const sale = { eurPerUsd: '1', channel: 'selfhost' as const }
    const picked = orderModel({ desk, sale, role: 'strategist', agentId, policy, assignment: null })
    return typeof picked === 'string' ? picked : picked.price.model
  }
  assert.equal(taken(fixed(opus)), opus)
  assert.equal(taken(auto), before.strategistModel)

  // The database refuses what the server never sends, and everybody without the right.
  const write = (who: Principal, stored: string[], models: string[] | null = null) =>
    t.app.write(who, (tx) =>
      agentModels.select(
        tx,
        team,
        models ? { policy: 'chosen', models, stored } : { policy: 'auto', stored },
        1,
      ),
    )
  assert.equal((await write(owner, [opus, opus])).status, 'invalid')
  assert.equal((await write(owner, [''])).status, 'invalid')
  assert.equal((await write(owner, [opus], [second])).status, 'invalid')
  assert.equal((await write(owner, [opus])).status, 'same')
  for (const who of [reader, other]) await assert.rejects(write(who, [second]), forbidden)
  await assert.rejects(
    t.admin.query(
      'UPDATE app.agent_model_selection SET models=ARRAY[$1],stored=ARRAY[$2] WHERE organization_id=$3',
      [second, opus, team],
    ),
    { constraint: 'agent_model_selection_bound' },
  )

  // The operator stays above every consent.
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { rules } = await agentModelsControl(t.app, mine, hub)
  const strict = await setModelRules(t.app, mine, hub, { ...rules, allowStorage: false })
  assert.deepEqual(await allowed(team, opus), shut)
  const barred = await agentModelsView(t.app, mine, team, hub)
  assert.equal(barred.options.find((o) => o.model === opus)?.state, 'blocked')
  await setModelRules(t.app, mine, hub, { ...strict.rules, allowStorage: true })
  assert.deepEqual(await allowed(team, opus), open)

  // Leaving the model takes the consent back. A row from before reads as plain automatic.
  assert.deepEqual((await set([], 1, free(catalog)[0]!.model, 2)).selection, auto)
  assert.deepEqual(await allowed(team, opus), shut)
  await t.admin.query(
    "UPDATE app.agent_model_selection SET models=NULL,stored='{}' WHERE organization_id=$1",
    [team],
  )
  assert.deepEqual((await agentModelsView(t.app, mine, team, hub)).selection, auto)
})

await test('a consent stays while another agent still works with its model', async () => {
  await using t = await setup()
  const { owner, org: team, a } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const mine = await actorOf(t, owner, team)
  await stored(worker)
  const opus = 'anthropic/claude-opus-5.6'
  const auto = { policy: 'auto' as const }
  const agreed = { ...auto, stored: [opus] }
  const fixed = {
    policy: 'fixed' as const,
    fixedModel: { provider: 'crawlfoundry' as const, model: opus },
  }
  const lead = { ...agent('strategist', 500), model: auto }
  const writer = { ...agent('content_maker', 500, a), model: auto }
  for (const member of [lead, writer]) await configureAgent(t.app, mine, team, member)
  type Step = [who: typeof lead | typeof writer, at: number, model: typeof auto | typeof fixed]
  const save = (selection: typeof auto | typeof agreed, revision: number, ...steps: Step[]) =>
    setAgentModels(t.app, mine, team, hub, {
      ...{ selection, revision },
      agents: steps.map(([{ agentId }, at, model]) => ({ agentId, revision: at, model })),
    })
  const now = async () => {
    const { agents: rows } = await t.app.read(owner, (tx) => agents.overview(tx, team))
    const { selection, revision } = await agentModelsView(t.app, mine, team, hub)
    const model = (id: string) => rows.find((x) => x.agentId === id)?.model
    return { selection, revision, lead: model(lead.agentId), writer: model(writer.agentId) }
  }

  // The second agent needs nothing new, so the selection keeps its revision.
  await save(agreed, 0, [lead, 1, fixed])
  await save(agreed, 1, [writer, 1, fixed])
  const both = { selection: agreed, revision: 1, lead: fixed, writer: fixed }
  assert.deepEqual(await now(), both)
  // Whoever has not seen that takes the first agent back and would take the consent along.
  await assert.rejects(save(auto, 1, [lead, 2, auto]), conflict)
  assert.deepEqual(await now(), both)
  await save(agreed, 1, [lead, 2, auto])
  assert.deepEqual(await now(), { ...both, lead: auto })
  // The last agent takes it along, and nobody uses it from an older view afterwards.
  await save(auto, 1, [writer, 2, auto])
  await assert.rejects(save(agreed, 1, [lead, 3, fixed]), conflict)
  assert.deepEqual(await now(), { selection: auto, revision: 2, lead: auto, writer: auto })
})

await test('a run keeps the price it was ordered at', async () => {
  await using t = await setup()
  const { owner, other, org: team, foreignOrg, a, c } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const list = await stored(worker)
  const [cheap, dear] = [free(list).at(-1)!, free(list)[0]!]
  const lead = { ...agent('strategist', 500), model: { policy: 'auto' as const } }
  const foreign = { ...agent('strategist', 500), model: { policy: 'auto' as const } }
  await t.app.write(owner, (tx) => agents.configureAgent(tx, team, lead))
  await t.app.write(other, (tx) => agents.configureAgent(tx, foreignOrg, foreign))
  await t.admin.query('UPDATE billing.wallet SET balance=1000')
  await t.app.write(owner, (tx) =>
    agentModels.select(tx, team, { policy: 'chosen', models: [cheap.model] }, 0),
  )
  const proof = priceProof(cheap.price)
  const admit = (order: ReturnType<typeof admission>, kept = proof) =>
    worker.process(async (tx) => {
      assert.equal(await agents.admitRun(tx, order), 'admitted')
      const ok = await agentModels.keepPrice(tx, order.runId, kept)
      if (!ok) throw new Error('refused')
      return ok
    })
  const order = admission(lead, a, 100, { model: cheap.model, chosenBy: 'strategist' })
  await admit(order)
  const refused = /refused/
  const again = (model: string, kept = proof) =>
    admit(admission(lead, a, 100, { model, chosenBy: 'strategist' }), kept)
  await assert.rejects(again(dear.model, priceProof(dear.price)), refused)
  await assert.rejects(again(dear.model), refused)
  // The other organization still uses every model.
  await admit(
    admission(foreign, c, 100, { model: dear.model, chosenBy: 'strategist' }),
    priceProof(dear.price),
  )

  // The list gets dearer and loses the model. The running order stays as it is.
  await worker.process((tx) => agents.claimRun(tx, order.runId, Date.now()))
  const next = { ...list, fetchedAt: list.fetchedAt + 1, models: list.models.filter((m) => m !== cheap) }
  assert.equal(await worker.process((tx) => agentModels.save(tx, next, list.fetchedAt)), true)
  await assert.rejects(again(cheap.model), refused)
  const lease = { runId: order.runId, generation: 1 }
  const agenda = await worker.process((tx) => agents.agenda(tx, lease))
  assert.deepEqual(agenda.run.price, proof)
  const later = { ...proof, hash: 'b'.repeat(64) }
  assert.equal(await worker.process((tx) => agentModels.keepPrice(tx, order.runId, later)), false)
  await assert.rejects(
    t.admin.query('UPDATE jobs.agent_run_price SET proof=$1 WHERE run_id=$2', [later, order.runId]),
  )
  assert.equal(
    (await worker.process((tx) => agentModels.runDesk(tx, a, null)))?.selection.policy,
    'chosen',
  )
  assert.equal(
    (await worker.process((tx) => agentModels.runDesk(tx, c, null)))?.selection.policy,
    'auto',
  )
})

await test('model defaults remain optional and visibility accepts what a provider refuses', async () => {
  await using t = await setup()
  const column = await t.admin.query<{ type: string; required: boolean }>(
    `SELECT atttypid::regtype::text AS type, attnotnull AS required
     FROM pg_attribute WHERE attrelid='app.agent_model_rules'::regclass AND attname='by_role'`,
  )
  assert.deepEqual(column.rows, [{ type: 'jsonb', required: false }])
  const bound = await t.admin.query<{ definition: string }>(
    `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
     WHERE conrelid='data.visibility_run'::regclass AND conname='visibility_run_bound'`,
  )
  for (const reason of ['balance', 'access', 'provider_limit', 'busy'])
    assert.ok(bound.rows[0]?.definition.includes("'" + reason + "'"))
})

await test('only the operator can pin a listed task default without storage', async () => {
  await using t = await setup()
  const { owner, other, org, foreignOrg } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const mine = await actorOf(t, owner, org)
  const theirs = await actorOf(t, other, foreignOrg)
  const catalog = await stored(worker)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const rules = (await agentModelsControl(t.app, mine, hub)).rules
  const byRole = { maker: free(catalog)[0]!.model }
  const input = { ...rules, byRole }
  await assert.rejects(setModelRules(t.app, theirs, hub, input), forbidden)
  const storing = catalog.models.find((m) => m.storage.kind !== 'none')!
  await assert.rejects(
    setModelRules(t.app, mine, hub, { ...rules, byRole: { maker: storing.model } }),
    conflict,
  )
  const saved = await setModelRules(t.app, mine, hub, input)
  assert.deepEqual(saved.rules.byRole, byRole)
  assert.ok((await catalogStore(worker).state()).used.includes(byRole.maker))
  const latest = await setModelRules(t.app, mine, hub, { ...saved.rules, byRole: {} })
  assert.equal(latest.rules.byRole, undefined)
})
