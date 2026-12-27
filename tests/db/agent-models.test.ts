import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { dashboard, digest, guidedSetup } from '@crawlfoundry/core'
import { connectService } from '@crawlfoundry/core/connect-installation'
import { agentsView } from '@crawlfoundry/core/agents'
import { startPass } from '@crawlfoundry/core/agent-starts'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { claimTask, pullTask, reportProgress, proposeTask, releaseTask } from '@crawlfoundry/core/tasks'
import { agents } from '@crawlfoundry/database'
import { startStore } from '../../apps/worker/src/agent/store.ts'
import { platformGateway, platformModels } from '../../packages/core/src/providers/agent-models.ts'
import { setup } from '../setup.ts'
import { externalAgentLab } from './external-agent-fixture.ts'
import { agent, installAgentCatalog, org } from './action-agent-fixture.ts'

await test('a ready account offers every catalog model independently of visibility settings', async () => {
  await using t = await setup()
  const { owner, org: team } = t.fixture
  const access = (await dashboard(t.app, owner)).directory?.organizations.find(
    (o) => o.organizationId === team,
  )
  assert.ok(access)
  const actor = { ...owner, expectedAccess: access.accessRevision }
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const sources = (keys: string[] = []) => {
    const access = { keys, cloud: 'https://cloud.example', post: () => assert.fail('Unexpected relay') }
    const connect = connectService(t.app, key, 'https://seo.example', hub.refresh, { access })
    return guidedSetup(t.app, hub, connect).sources(owner)
  }
  const unavailable = await sources()
  assert.equal(unavailable.available, false)
  assert.deepEqual(unavailable.offers, {
    seo: false,
    answers: false,
    texts: false,
    agents: false,
    mail: false,
  })
  assert.deepEqual([unavailable.offersModels, unavailable.offersSuppliers], [[], []])
  const before = await sources(['simulation'])
  assert.equal(before.available, true)
  assert.equal(before.connected, false)
  assert.deepEqual(before.offers, { ...unavailable.offers, seo: true, answers: true })
  assert.deepEqual(before.offersModels, ['openai', 'anthropic', 'perplexity', 'openrouter'])
  assert.deepEqual(before.offersSuppliers, ['dataforseo'])
  assert.equal(before.uses.texts, 'missing')
  const view = () => agentsView(t.app, actor, team, hub)
  const models = async () => (await view()).models.filter((m) => m.available).map((m) => m.model)
  const gateway = platformGateway(hub.profile, () => assert.fail('Unexpected inference'))
  const model = platformModels[1].model
  let healthy = true
  const service = providerSettingsService(t.app, key, hub, (request) =>
    healthy ? modelProbe(request) : Promise.reject(new Error('Offline')),
  )
  const save = (version: number, monthlyLimitCents = 500, fresh = true) =>
    service.save(owner, {
      kind: 'openrouter',
      version,
      ...(fresh && { secret: 'local-synthetic-key' }),
      settings: { models: ['openai/gpt-5.2'], eurPerUsd: '1', monthlyLimitCents },
    })
  const check = (version: number) => service.test(owner, { kind: 'openrouter', version })
  assert.deepEqual(await models(), [])
  assert.equal((await save(0)).ok, true)
  assert.equal(hub.profile().ai.openrouter?.agentReady, true)
  assert.deepEqual((await view()).models, [])
  // A legacy account without a check still stays closed.
  await t.admin.query(
    "UPDATE app.provider_setting SET tested_at=NULL,test_outcome=NULL WHERE kind='openrouter'",
  )
  await hub.refresh()
  assert.equal(hub.profile().ai.openrouter?.agentReady, false)
  assert.equal((await sources()).uses.texts, 'missing')
  assert.deepEqual(await models(), [])
  assert.equal((await check(1)).outcome, 'ok')
  assert.deepEqual((await view()).models, [])
  const catalog = await installAgentCatalog(t.app)
  assert.equal((await sources()).uses.texts, 'own')
  const expected = catalog.models.map((m) => m.model).sort()
  const selection = {
    provider: 'crawlfoundry' as const,
    model,
    price: catalog.models.find((m) => m.model === model)!.price,
  }
  assert.deepEqual((await models()).sort(), expected)
  assert.ok(expected.includes('anthropic/claude-opus-5.6'))
  assert.ok(!expected.includes('anthropic/claude-opus-5.5'))
  // Without the own setup nobody could consent to storage, so it is not on offer.
  const hosted = await agentsView({ ...t.app, serviceMode: 'cloud' }, actor, team, hub)
  assert.ok(hosted.models.some((m) => m.model === model))
  assert.ok(!hosted.models.some((m) => m.model === 'anthropic/claude-opus-5.6'))
  assert.equal(gateway.open({ ...selection, model: platformModels[0].model }), null)
  assert.equal(gateway.open({ ...selection, provider: 'anthropic' }), null)
  const live = gateway.open(selection)
  assert.ok(live?.account)
  assert.equal(live.account.version, 1)
  const send = (name: string) =>
    live.client.chat({ model: name, messages: [], tools: [], maxOutputTokens: 5 }, () =>
      assert.fail('Unexpected authorization'),
    )
  assert.deepEqual(await send('foreign'), { ok: false, confirmedUnbilled: true })
  const wrongKey = providerHub(t.app, randomBytes(32))
  assert.ok(!(await agentsView(t.app, actor, team, wrongKey)).models.some((m) => m.available))
  await assert.rejects(agentsView(t.app, { ...actor, expectedAccess: 'stale' }, team, hub), {
    code: 'forbidden',
  })
  healthy = false
  assert.equal((await check(1)).outcome, 'unavailable')
  assert.equal(gateway.open(selection), null)
  assert.deepEqual(await models(), [])
  assert.deepEqual(await send(model), { ok: false, confirmedUnbilled: true })
  healthy = true
  assert.equal((await save(1, 0)).ok, true)
  assert.equal((await check(2)).outcome, 'ok')
  assert.equal((await sources()).uses.texts, 'missing')
  assert.deepEqual(await models(), [])
  assert.equal((await save(2)).ok, true)
  assert.deepEqual((await models()).sort(), expected)
  assert.equal((await check(3)).outcome, 'ok')
  assert.deepEqual((await models()).sort(), expected)
  // A new limit keeps the checked key, so the agents go on without another check.
  assert.equal((await save(3, 9000, false)).ok, true)
  assert.deepEqual((await models()).sort(), expected)
  assert.deepEqual(await send(model), { ok: false, confirmedUnbilled: true })
  await org(t, owner, (tx) => agents.setEnvironment(tx, team, 'own_server', 0))
  assert.deepEqual(await models(), [])
})

await test('an automatic strategist takes an unassigned brief on the connected computer', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, org: team, a } = t.fixture
  const lab = await externalAgentLab(t, stack, 1, randomUUID(), 'local/old')
  const lead = { ...lab.lead, revision: 1, model: { policy: 'auto' as const } }
  await org(t, owner, (tx) => agents.configureAgent(tx, team, lead))
  await installAgentCatalog(t.app)
  await lab.environment('own_computer', 0)
  const grant = await lab.issue('automatic')
  const actor = {
    kind: 'mcp' as const,
    client: grant.client,
    resource: grant.resource,
    digest: digest(grant.token),
  }
  const id = await lab.work()
  const pull = (model: string) =>
    pullTask(t.app, actor, a, {
      workspaceId: a,
      environment: 'own_computer',
      agentId: lead.agentId,
      domain: lab.domain,
      model,
      requestId: randomUUID(),
    })
  const { stamp, revision } = await t.app.read(owner, (tx) => agents.scheduleView(tx, team))
  const active = await t.app.write(owner, (tx) =>
    agents.setSchedule(tx, team, { active: true, revision, stamp }),
  )
  assert.equal(active, 'changed')
  assert.equal((await pull('local/strategist')).status, 'empty')
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const starts = await startPass({ store: startStore(worker), own: true, clock: Date.now })
  assert.ok(starts.includes('waiting'))
  assert.equal((await pull('anthropic/claude-opus-5.6')).status, 'empty')
  const { task } = await pull('local/strategist')
  assert.ok(task)
  assert.equal(task.packageId, id)
  const lease = { runId: task.runId, generation: task.generation }
  await reportProgress(t.app, actor, a, { ...lease, kind: 'tool', tool: 'local.inference' })
  const proposal = await proposeTask(t.app, actor, a, {
    ...lease,
    packageId: id,
    requestId: randomUUID(),
    summary: 'Title',
    instruction: { steps: ['Edit'], pages: [] },
  })
  assert.equal(proposal.status, 'ready')
})

await test('manual claims, automatic pickup, reports and proposals respect the exact external assignment', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, org: team, a } = t.fixture
  const { domain, work, issue, environment } = await externalAgentLab(t, stack, 1, randomUUID(), 'lead')
  await environment('own_server', 0)
  const grant = await issue('model-binding')
  const actor = {
    kind: 'mcp' as const,
    client: grant.client,
    resource: grant.resource,
    digest: digest(grant.token),
  }
  const id = await work()
  const conflict = { code: 'conflict' }
  const manual = (model: string, provider: 'crawlfoundry' | 'google' = 'crawlfoundry') =>
    claimTask(t.app, actor, a, { packageId: id, requestId: randomUUID(), model, provider })
  await assert.rejects(manual('other'), conflict)
  await assert.rejects(manual('lead', 'google'), conflict)
  await assert.rejects(claimTask(t.app, actor, a, { packageId: id, requestId: randomUUID() }), conflict)
  const writer = agent('content_maker', 0)
  await org(t, owner, (tx) => agents.configureAgent(tx, team, writer))
  const assign = async (model: string, target: string = writer.agentId) => {
    const data = {
      agent: target,
      model,
      provider: 'crawlfoundry',
      chosenBy: 'user',
      reason: 'Selected locally',
      decidedAt: Date.now(),
      briefVersion: 1,
    }
    const result = await t.admin.query<{ v: number }>(
      `SELECT data.write_brief(workspace_id,package_id,'assigned',
      body||jsonb_build_object('assignee',$3::text,'assignment',$4::jsonb),version,'system',$5) AS v
      FROM data.work_brief WHERE workspace_id=$1 AND package_id=$2 ORDER BY version DESC LIMIT 1`,
      [a, id, writer.agentId, JSON.stringify(data), Date.now()],
    )
    assert.ok(result.rows[0]?.v)
  }
  const pull = (model: string) =>
    pullTask(t.app, actor, a, {
      workspaceId: a,
      environment: 'own_server',
      domain,
      model,
      requestId: randomUUID(),
    })
  await assign('assigned', randomUUID())
  assert.equal((await pull('assigned')).status, 'empty')
  await assign('assigned')
  assert.equal((await pull('lead')).status, 'empty')
  await assert.rejects(manual('lead'), conflict)
  const { task } = await pull('assigned')
  assert.ok(task)
  const lease = { runId: task.runId, generation: task.generation }
  const submit = () =>
    proposeTask(t.app, actor, a, {
      ...lease,
      packageId: id,
      requestId: randomUUID(),
      summary: 'Title',
      instruction: { steps: ['Edit'], pages: [] },
    })
  await assert.rejects(submit(), conflict)
  const report = () =>
    reportProgress(t.app, actor, a, { ...lease, kind: 'tool', tool: 'local.inference' })
  await report()
  await assert.rejects(report(), conflict)
  await assign('replacement')
  await assert.rejects(reportProgress(t.app, actor, a, { ...lease, kind: 'note' }), conflict)
  await assert.rejects(submit(), conflict)
  await releaseTask(t.app, actor, a, { ...lease, outcome: 'failed' })
  const claim = await manual('replacement')
  assert.ok(claim.runId && claim.generation)
  const next = { runId: claim.runId, generation: claim.generation }
  await org(t, owner, (tx) =>
    agents.configureAgent(tx, team, { ...writer, revision: 1, state: 'paused' }),
  )
  await assert.rejects(reportProgress(t.app, actor, a, { ...next, kind: 'note' }), conflict)
  await releaseTask(t.app, actor, a, { ...next, outcome: 'released' })
  assert.equal(
    (
      await t.admin.query('SELECT FROM data.change_proposal WHERE workspace_id=$1 AND package_id=$2', [
        a,
        id,
      ])
    ).rowCount,
    0,
  )
})
