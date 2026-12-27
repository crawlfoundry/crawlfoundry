import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { AgentModelCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { dashboard } from '@crawlfoundry/core'
import { priceProof } from '@crawlfoundry/core/agent-model-catalog'
import {
  agentModelsControl,
  agentModelsView,
  catalogStore,
  refreshModels,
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
const probes = buildCatalog(data, [], null, 1)!.untested.map(({ release }) => {
  return { release, passed: true as const, costUsd: '0.001', testedAt: 5 }
})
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
  await worker.process(async (tx) => {
    for (const probe of probes) assert.equal(await agentModels.saveProbe(tx, probe), true)
  })
  assert.equal((await refreshModels(worker, answers, now)).status, 'updated')
  return (await catalogStore(worker).state()).catalog!
}
const free = (list: AgentModelCatalog) => list.models.filter((m) => m.storage.kind === 'none')
const saveAgain = (worker: Database, catalog: AgentModelCatalog) =>
  worker.process((tx) => agentModels.save(tx, catalog, catalog.fetchedAt))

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
  const rules = { blocked: [first!], maximumRunCents: null, allowStorage: false, revision: 0 }
  await assert.rejects(setModelRules(t.app, theirs, hub, rules), forbidden)
  assert.equal((await setModelRules(t.app, mine, hub, rules)).rules.revision, 1)
  await assert.rejects(setModelRules(t.app, mine, hub, rules), conflict)
  const states = (await agentModelsView(t.app, mine, team, hub)).options
  assert.equal(states.find((o) => o.model === opus)?.state, 'blocked')
  assert.equal(await mayStart(team, opus), false)
  assert.ok(
    !(await agentModelsView(t.app, theirs, foreignOrg, hub)).options.some(
      (o) => o.model === first || o.storage.kind !== 'none',
    ),
  )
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

await test('only the operator can pin a tested task default without storage', async () => {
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
