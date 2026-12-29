import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { AgentRunId, StartQuote, TaskDetail } from '@crawlfoundry/contracts/agents'
import { WorkPackage } from '@crawlfoundry/contracts/evidence'
import { digest, getAuditDetails, getOperation, policy, startAudit } from '@crawlfoundry/core'
import { agentKey, providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { StartAccepted } from '@crawlfoundry/core/tasks'
import { processAudit } from '@crawlfoundry/core/worker'
import { agents, listScopes, openDatabase } from '@crawlfoundry/database'
import { seed } from '@crawlfoundry/database/testing'
import { createApp } from '@crawlfoundry/server/app'
import { agentProfile } from '@crawlfoundry/worker/agent'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { standard } from '../setup.ts'
import { agent, installAgentCatalog } from './action-agent-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

export async function directTaskFixture(
  stack: AsyncDisposableStack,
  github?: Parameters<typeof createApp>[0]['github'],
) {
  const pg = stack.use(await sharedPostgres())
  const { urls, epoch } = await pg.live()
  const { owner, reader, a, b, org } = await seed(urls.migrate, epoch)
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  stack.defer(() => admin.end())
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  stack.defer(() => app.close())
  const shared = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  stack.defer(() => shared.close())
  const db = await isolatedAgent({ pg, urls, epoch }, (err) => assert.fail(err))
  stack.defer(() => db.close())
  await installAgentCatalog(app)
  const model = 'anthropic/claude-sonnet-5.6'
  const connectionKey = randomBytes(32)
  const fixed = { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model } } as const
  const lead = { ...agent('strategist', 500, a), model: fixed }
  const maker = { ...agent('content_maker', 500, a), model: fixed }
  for (const member of [lead, maker])
    assert.equal(
      (await app.write(owner, (tx) => agents.configureAgent(tx, org, member))).status,
      'created',
    )
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const budget = randomUUID()
  await admin.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','lifetime',2000)", [
    budget,
    org,
  ])
  const settings = providerSettingsService(
    app,
    connectionKey,
    providerHub(app, connectionKey),
    modelProbe,
  )
  const saved = await settings.save(owner, {
    kind: 'openrouter',
    version: 0,
    secret: 'local-synthetic-key',
    settings: { models: [model], eurPerUsd: '1', monthlyLimitCents: 10000 },
  })
  assert.ok(saved.ok)
  assert.equal((await settings.test(owner, { kind: 'openrouter', version: 1 })).outcome, 'ok')
  const hub = agentProfile(db, agentKey(connectionKey))
  await hub.refresh()

  const origin = 'https://lab.example'
  const server = await createApp({
    db: app,
    origin,
    connectionKey,
    ...(github && { github }),
    auth: {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: async () => {},
      actor: (h) =>
        Promise.resolve(h.get('X-Crawl-Session') === digest(owner.sessionId) ? owner : reader),
    },
  })
  const service = stack.use(new AsyncDisposableStack())
  service.defer(() => server.close())
  async function request(path: string, body?: object, status = 200, user = owner, site = a) {
    const [scope] = await app.read(user, (tx) => listScopes(tx, site))
    const response = await server.app.request(
      new Request(origin + '/api/v1/workspaces/' + site + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          host: 'lab.example',
          origin,
          'content-type': 'application/json',
          'X-Crawl-Session': digest(user.sessionId),
          'X-Crawl-Access': scope!.stamp,
        },
        ...(body && { body: JSON.stringify(body) }),
      }),
    )
    assert.equal(response.status, status)
    return response.json() as Promise<unknown>
  }
  const post = (path: string, body: object, status = 200, user = owner, site = a) =>
    request(path, body, status, user, site)
  const { operationId } = await startAudit(app, owner, a, randomUUID(), standard)
  await processAudit(shared, sampleSource, operationId)
  const { auditId } = await getOperation(app, owner, a, operationId)
  assert.ok(auditId)
  const audit = await getAuditDetails(app, owner, { workspaceId: a, auditId })
  const rule = 'canonical_missing'
  const { urlId } = audit.pages.find((page) => page.findings.some((f) => f.rule === rule))!
  const counts = audit.pages.map((page) => page.findings.filter((f) => f.rule === rule).length)
  const goal = 'Count pages missing canonical links. Findings per URL ' + JSON.stringify(counts)
  const { packageId } = WorkPackage.parse(await post('/work-packages', { auditId, urlId, rule }))
  const other = audit.pages.find((page) => page.urlId !== urlId && page.findings.length)!
  const unrelated = WorkPackage.parse(
    await post('/work-packages', {
      auditId,
      urlId: other.urlId,
      rule: other.findings[0]!.rule,
    }),
  )
  const path = '/tasks/' + packageId
  const instruct = (text: string) => post(path + '/instructions', { key: randomUUID(), text })
  await instruct(goal)
  async function submit(target: typeof maker) {
    const url = path + '/start'
    const { direct, maximumCents, agentId } = StartQuote.parse(await post(url, { quote: true }))
    assert.ok(direct && maximumCents > 0)
    assert.equal(agentId, target.agentId)
    const { proof, expiresAt } = direct
    const terms = { key: randomUUID(), maximumCents, direct: { proof, expiresAt } }
    await post(url, terms, 403, reader)
    await post(url, terms, 404, owner, b)
    await post(url, { ...terms, maximumCents: 1 }, 409)
    const { reason, ...result } = StartAccepted.parse(await post(url, terms))
    assert.equal(result.status, 'requested')
    assert.equal(reason, 'waiting')
    assert.ok(result.wakeId)
    return {
      wakeId: result.wakeId,
      async replay(state: 'waiting' | 'settled') {
        assert.deepEqual(await post(url, terms), {
          ...result,
          status: 'same',
          ...(state === 'waiting' && { reason }),
        })
      },
    }
  }

  async function start(target: typeof maker) {
    const job = await submit(target)
    await job.replay('waiting')
    return job.wakeId
  }

  const command = (name: string, input: object) => ({
    id: name,
    function: { name, arguments: JSON.stringify(input) },
  })
  const plan = command('plan_task', {
    packageId,
    goal,
    rationale: 'Audit finding',
    assignee: maker.agentId,
    reason: 'Content review',
    acceptance: ['Report how many pages need a canonical link'],
    knowledge: [],
    verify: { method: 'observe' },
  })
  async function settled(wake: string, state: string, cost: number) {
    const until = Date.now() + 30000
    do {
      const { rows } = await admin.query<{ id: string; state: string; charged_cents: number }>(
        'SELECT id,state,charged_cents FROM jobs.agent_run WHERE wake_id=$1 AND charged_cents IS NOT NULL',
        [wake],
      )
      if (rows[0]) {
        const { id, ...outcome } = rows[0]
        assert.deepEqual(outcome, { state, charged_cents: cost })
        assert.equal(
          await db.process((tx) => agents.claimRun(tx, AgentRunId.parse(id), Date.now())),
          null,
        )
        return AgentRunId.parse(id)
      }
      await wait(50)
    } while (Date.now() < until)
    assert.fail('Manual agent job did not settle')
  }
  return {
    a,
    b,
    owner,
    reader,
    org,
    app,
    admin,
    shared,
    db,
    urls,
    closeServer: () => service.disposeAsync(),
    detail: async () => TaskDetail.parse(await request(path)),
    budget,
    hub,
    model,
    lead,
    maker,
    path,
    post,
    packageId,
    counts,
    goal,
    unrelated,
    command,
    plan,
    start,
    submit,
    instruct,
    settled,
  }
}
