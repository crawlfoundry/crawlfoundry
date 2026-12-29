import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { AuditId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentType } from '@crawlfoundry/contracts/agents'
import { agentConnections, getAuditDetails, pageDetails } from '@crawlfoundry/core'
import { across } from '@crawlfoundry/core/market-access'
import { platformGateway, runAgent, schedulePass } from '@crawlfoundry/core/agent-loop'
import { logOutput } from '@crawlfoundry/core/log'
import { agentCatalog } from '@crawlfoundry/server/agent-catalog'
import { allowedFor, capabilities } from '@crawlfoundry/core/capabilities'
import { agents, bind, closures, listScopes, type Principal, type Tx } from '@crawlfoundry/database'
import { pricing, runStore, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { agentCard, call, fakeModels, fakeStore, reply, task } from '../fast/agent-loop-fixture.ts'
import { origin } from '../agent.ts'
import { setup } from '../setup.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'

type Reader = Extract<Principal, { kind: 'own_agent' }>
type Page = { data: { items: unknown[] }; page: { next: string | null; total: number } }
const proof = () => createHash('sha256').update(randomBytes(32)).digest('hex')

async function claimed(stack: AsyncDisposableStack) {
  const t = await directTaskFixture(stack)
  const { db, lead } = t
  await t.start(lead)
  const [run] = await schedulePass({
    store: schedulerStore(db, pricing(db, () => 'selfhost').price),
    models: platformGateway(t.hub.profile),
    knowledgeVersion: 'test',
    clock: Date.now,
  })
  assert.ok(run && run.outcome === 'admitted')
  const runId = run.runId
  const generation = await db.process((tx) => agents.claimRun(tx, runId, Date.now()))
  assert.ok(generation)
  const lease = { runId, generation }
  return { ...t, lease }
}

async function running(stack: AsyncDisposableStack) {
  const t = await claimed(stack)
  const { db, app, a, admin, lease } = t
  const token = randomBytes(32).toString('hex')
  const actor: Reader = {
    ...lease,
    kind: 'own_agent',
    proof: createHash('sha256').update(token).digest('hex'),
    capability: 'audit.run',
    area: 'audit',
    right: 'read',
  }
  const refused = (reader: Reader = actor) =>
    assert.rejects(
      app.read(reader, (tx) => listScopes(tx)),
      { code: 'unauthorized' },
    )
  await refused()
  assert.equal(await db.process((tx) => agents.bindAgentProof(tx, lease, actor.proof)), true)
  const read = <T>(reader: Principal, load: (tx: Tx) => Promise<T>) =>
    app.read(reader, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      return load(tx)
    })
  const { rows } = await admin.query<{ id: string }>('SELECT id FROM data.audit WHERE workspace_id=$1', [
    a,
  ])
  const auditId = AuditId.parse(rows[0]?.id)
  return { ...t, actor, lease, read, refused, auditId, permit: { ...lease, token } }
}

await test('the model and event log get the read result and trace without the proof', async () => {
  await using stack = new AsyncDisposableStack()
  const { db, app, admin, lease } = await claimed(stack)
  const lines: string[] = []
  const previous = logOutput.write
  stack.defer(() => {
    logOutput.write = previous
  })
  logOutput.write = (line) => {
    lines.push(line)
  }
  const read = agentCatalog(app, origin)
  let token = ''
  let callId = ''
  let offline = false
  const live = runStore(db, (request) => {
    token = request.proof.token
    if (offline) return Promise.reject(new Error('Service stopped'))
    callId = request.callId
    offline = request.capability === 'audit.run'
    return read(request)
  })
  const agent = agentCard('strategist', 'strategist')
  const { store, runId } = fakeStore({ agent, team: [agent], tasks: [task(null)] })
  store.catalog = () => live.catalog!(lease)
  store.event = (_, kind, detail) => live.event(lease, kind, detail, Date.now())
  const { deps, requests } = fakeModels((_request, round) =>
    reply(round <= 2 ? [call('query_data', { id: 'audit.run', input: { auditId: 'latest' } })] : []),
  )
  await runAgent(runId, { store, ...deps })
  assert.match(requests[1]!.messages.at(-1)!.content, /^<untrusted source="query_data">/)
  assert.equal(requests[2]!.messages.at(-1)!.content, '{"error":"unavailable"}')
  assert.ok(requests[2]!.tools.some(({ name }) => name === 'read_task'))
  const { rows } = await admin.query<{ detail: Record<string, unknown> }>(
    'SELECT detail FROM jobs.agent_run_event WHERE run_id=$1',
    [lease.runId],
  )
  const traces: Record<string, unknown>[] = rows.map(
    (row: { detail: Record<string, unknown> }) => row.detail,
  )
  assert.ok(
    traces.some((detail) => detail.capability === 'audit.run' && detail.outcome === 'unavailable'),
  )
  const event = traces.find((detail) => detail.callId === callId)
  assert.partialDeepStrictEqual(event, {
    capability: 'audit.run',
    generation: lease.generation,
    callId,
    outcome: 'ok',
  })
  assert.ok(typeof event?.milliseconds === 'number' && event.milliseconds >= 0)
  assert.equal(token.length, 64)
  const output = JSON.stringify([requests, rows, lines])
  assert.equal(output.includes(token), false)
  assert.equal(output.includes(createHash('sha256').update(token).digest('hex')), false)
})

await test('one live generation reads its audit on exactly one site', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await running(stack)
  const { app, actor, admin, lead, a, b, auditId, lease } = t
  const scopes = await app.read(actor, (tx) => listScopes(tx))
  assert.equal(scopes.length, 1)
  assert.partialDeepStrictEqual(scopes[0], {
    actor: 'agent:' + lead.agentId,
    binding: 'run:' + lease.runId + ':' + lease.generation,
    site: a,
    org: t.org,
    writable: false,
  })
  const audit = await getAuditDetails(app, actor, { workspaceId: a, auditId })
  assert.equal(audit.summary.auditId, auditId)
  assert.ok(audit.pages.length)
  const foreign = await admin.query<{ id: string }>(
    'SELECT id FROM app.workspace WHERE organization_id<>$1 LIMIT 1',
    [t.org],
  )
  for (const workspaceId of [b, WorkspaceId.parse(foreign.rows[0]?.id)]) {
    assert.deepEqual(await app.read(actor, (tx) => listScopes(tx, workspaceId)), [])
    await t.read(actor, async (tx) => {
      const { rows } = await tx.execute(sql`SELECT app.catalog_reader(${workspaceId},'audit') AS allowed,
        EXISTS(SELECT FROM app.site_market(${workspaceId})) AS market`)
      assert.deepEqual(rows, [{ allowed: false, market: false }])
    })
    await assert.rejects(getAuditDetails(app, actor, { workspaceId, auditId }), { code: 'not_found' })
  }
  await t.read(actor, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT EXISTS(SELECT FROM app.site_market(${a})) AS market,
      EXISTS(SELECT FROM data.audit_page WHERE audit_id=${auditId}) AS pages,
      app.catalog_reader(${a},'audit') AS mine,app.catalog_reader(${a},'actions') AS other,
      app.may_manage(${a}) AS manage, data.market_manager(${a}) AS remove`)
    assert.deepEqual(rows, [
      { market: true, pages: true, mine: true, other: false, manage: false, remove: false },
    ])
  })
  // A person needs the open website as well, the channel alone answers nothing.
  await t.read(t.owner, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT app.channel() AS channel,
      app.catalog_reader(${a},'audit') AS mine,app.catalog_reader(${b},'audit') AS other`)
    assert.deepEqual(rows, [{ channel: 'app', mine: true, other: false }])
    const forged = await tx.execute(sql`SELECT set_config('cf.credential',
      (app.config('credential')::jsonb||jsonb_build_object('sessionId',${randomUUID()}::text))::text,true) IS NOT NULL`)
    assert.equal(forged.rows.length, 1)
    const { rows: none } = await tx.execute(sql`SELECT app.channel() AS channel,
      app.catalog_reader(${a},'audit') AS mine,app.catalog_reader(${a},NULL) AS current`)
    assert.deepEqual(none, [{ channel: 'app', mine: false, current: false }])
  })
  await t.read({ ...actor, area: 'content', capability: 'content.pages' }, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT
      data.agent_content_run(${a})#>>'{summary,auditId}' AS basis,
      jsonb_array_length(data.content_pages(${a},${auditId}))>0 AS pages,
      data.agent_content_run(${b}) IS NULL AS hidden,
      EXISTS(SELECT FROM data.audit WHERE id=${auditId}) AS raw`)
    assert.deepEqual(rows, [{ basis: auditId, pages: true, hidden: true, raw: false }])
  })
  await t.refused({ ...actor, proof: proof() })
  await t.refused({ ...actor, runId: randomUUID() })
  await t.refused({ ...actor, generation: lease.generation + 1 })
  await t.refused({ ...actor, capability: 'actions.files', area: 'actions' })
  await t.refused({ ...actor, area: 'keywords' })
  await t.refused({ ...actor, area: 'actions', capability: 'actions.create' })
  // The run list with its costs stays with people and connections.
  for (const capability of ['rankings.measurements', 'rankings.measurement'])
    await t.refused({ ...actor, area: 'rankings', capability })
  await t.read({ ...actor, area: 'keywords', capability: 'keywords.list' }, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT id FROM data.audit WHERE id=${auditId}`)
    assert.deepEqual(rows, [])
  })
  await t.read({ ...actor, area: 'any' }, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT app.grant_allows(${a},'audit','read') AS audit,
      app.grant_allows(${a},'keywords','read') AS words,app.grant_allows(${a},'visitors','read') AS visits,
      app.grant_allows(${b},'audit','read') AS other,app.module_site('monitoring',false) AS monitoring`)
    assert.deepEqual(rows, [{ audit: true, words: true, visits: false, other: false, monitoring: null }])
  })
  await admin.query(
    `INSERT INTO jobs.task_wake(id,organization_id,workspace_id,package_id,target_agent,by_actor,
       reason,requested_at,state,finished_at,start_reason)
     VALUES($1,$2,$3,$4,$5,'system','schedule',$6,'cancelled',$6,'key_missing')`,
    [randomUUID(), t.org, a, t.packageId, lead.agentId, Date.now() + 1],
  )
  await t.read({ ...actor, area: 'actions', capability: 'actions.task' }, async (tx) => {
    const { rows } =
      await tx.execute(sql`SELECT data.task_record(${a},${t.packageId}) IS NOT NULL AS mine,
      data.task_record(${a},${t.packageId})->>'startReason' AS reason,
      data.task_record(${a},${t.unrelated.packageId}) IS NULL AS hidden,
      data.free_work_page(${a},${t.unrelated.packageId},0)='[]'::jsonb AS filtered,
      NOT EXISTS(SELECT FROM jobs.work_entries(${a})) AS quiet`)
    // The run list names the tasks and costs of other runs.
    assert.deepEqual(rows, [{ mine: true, reason: 'payer', hidden: true, filtered: true, quiet: true }])
  })
})

await test('no person, connection, queue, write, purchase or deletion', async () => {
  await using stack = new AsyncDisposableStack()
  const { app, actor, read, a, org } = await running(stack)
  await assert.rejects(closures.own(app, actor), { code: 'forbidden' })
  await assert.rejects(agentConnections.openConnection(app, actor), { code: 'forbidden' })
  await assert.rejects(
    app.write(actor, () => assert.fail('Unexpected write')),
    { code: 'forbidden' },
  )
  for (const statement of [
    sql`SELECT * FROM app.activity_entries(${org},${a},0)`,
    sql`SELECT app.agent_overview(${org})`,
    sql`SELECT jobs.dispatch_connect_knowledge(NULL,NULL,${a},${org},'{}')`,
    sql`SELECT jobs.finish_connect_knowledge(NULL,NULL,${a},${org},'{}')`,
    sql`SELECT app.agent_access_reason(${org},${a})`,
    sql`SELECT app.operator_suggestions(NULL)`,
    sql`SELECT data.agent_start_room(${a},NULL)`,
    sql`SELECT data.task_start_replay(${a},NULL,1,NULL)`,
    sql`SELECT jobs.visible_agent_reason('spending')`,
    sql`SELECT jobs.agent_runs(${a},10)`,
    sql`SELECT jobs.find_agent_runs(${a},'{}'::jsonb)`,
    sql`SELECT app.lock_module(${a},'agents')`,
    sql`SELECT jobs.offer_keywords(${a},'{}'::jsonb)`,
    sql`SELECT app.trash_put(${a},NULL,'audit.exception','1')`,
    sql`SELECT app.export_open(${a},NULL,'audit.pages','csv','audit.csv')`,
  ])
    await assert.rejects(
      read(actor, (tx) => tx.execute(statement)),
      { code: 'forbidden' },
    )
  await read(actor, async (tx) => {
    assert.throws(() => app.queue, { code: 'forbidden' })
    const hidden =
      await tx.execute(sql`SELECT app.activity_days(${org},'{"zone":"Europe/Berlin","period":30}') AS days,
      app.org_history(${org},1) AS history,jobs.connect_text_offer(${a},'stored') AS offer`)
    assert.deepEqual(hidden.rows, [{ days: null, history: null, offer: null }])
    const setup = await tx.execute(sql`SELECT app.module_defaults() AS modules,
      app.setup_agents_released() AS released,app.setup_texts_released() AS texts,app.setup_progress() AS progress`)
    assert.deepEqual(setup.rows, [{ modules: null, released: null, texts: null, progress: null }])
    const { rows } = await tx.execute(sql`SELECT app.channel() AS channel,
      app.personal_account() IS NULL AS anonymous,app.permits(${a},true) AS writing,
      app.grant_allows(${a},'audit','read') AS reading,app.grant_allows(${a},'actions','read') AS other,
      has_function_privilege(current_user,'jobs.bind_agent_proof(uuid,integer,text)','EXECUTE') AS worker`)
    assert.deepEqual(rows, [
      { channel: 'agent', anonymous: true, writing: false, reading: true, other: false, worker: false },
    ])
    const rights = ['write', 'buy', 'delete', 'run']
    for (const right of rights) {
      const result = await tx.execute(sql`SELECT app.grant_allows(${a},'audit',${right}) AS allowed`)
      assert.equal(result.rows[0]?.allowed, false)
    }
    for (const right of rights) {
      await tx.execute(sql`SELECT set_config('cf.credential',
        (app.config('credential')::jsonb||jsonb_build_object('right',${right}::text))::text,true) IS NOT NULL`)
      const denied = await tx.execute(sql`SELECT EXISTS(SELECT FROM app.identity()) AS known,
        app.grant_allows(${a},'audit',${right}) AS allowed`)
      assert.deepEqual(denied.rows, [{ known: false, allowed: false }])
    }
  })
})

await test('secondary reads keep the primary capability and refuse only the missing part', async () => {
  await using stack = new AsyncDisposableStack()
  const { actor, app, a } = await running(stack)
  for (const [capability, area, side] of [
    ['rankings.diagnosis', 'rankings', 'backlinks'],
    ['content.care', 'content', 'actions'],
    ['content.pages', 'content', 'actions'],
    ['content.check', 'content', 'knowledge'],
    ['audit.compare_pages', 'audit', 'search_console'],
    ['audit.link_depth', 'audit', 'search_console'],
    ['audit.page', 'audit', 'search_console'],
    ['audit.page', 'audit', 'keywords'],
    ['audit.page_by_id', 'audit', 'rankings'],
  ] as const) {
    const reader: Reader = { ...actor, capability, area }
    const sites = async (principal: Principal) =>
      app.read(principal, async (tx) => (await listScopes(tx, a)).length)
    assert.equal(await sites(reader), 1, capability)
    assert.equal(await across(reader, side, sites), side === 'backlinks' ? 'no_right' : 1, capability)
    if (side !== 'backlinks')
      assert.equal(await across(reader, 'backlinks', sites), 'no_right', capability)
  }
})

await test('a page names the sections of areas its role does not hold', async () => {
  await using stack = new AsyncDisposableStack()
  const { actor, app, a, auditId } = await running(stack)
  const reader: Reader = { ...actor, capability: 'audit.page' }
  const { pages } = await getAuditDetails(app, actor, { workspaceId: a, auditId })
  const { sections } = await pageDetails(
    app,
    reader,
    a,
    {
      audit: auditId,
      pageId: pages[0]!.urlId,
      include: ['summary', 'search', 'visitors', 'keywords', 'rankings'],
    },
    (area) => ({ ...reader, area }),
  )
  assert.ok(sections.summary)
  const closed = Object.entries(sections).flatMap(([name, found]) =>
    found && 'missing' in found && found.missing === 'no_right' ? [name] : [],
  )
  assert.deepEqual(closed, ['visitors'])
})

await test('a second module opens only for the capabilities that show it', async () => {
  await using stack = new AsyncDisposableStack()
  const { actor, read, admin, org, a } = await running(stack)
  const opened = (capability: string, area: Reader['area'], feature: string) =>
    read({ ...actor, capability, area }, async (tx) => {
      const { rows } = await tx.execute(
        sql`SELECT app.module_site(${feature},false) AS reading,app.module_site(${feature},true) AS writing`,
      )
      assert.equal(rows[0]?.writing, null, capability)
      return rows[0]?.reading === a
    })
  const links = ['compare', 'status', 'summary', 'timeline', 'trends'].map((name) => 'domains.' + name)
  assert.equal(await opened('keywords.compare', 'keywords', 'competition'), true)
  for (const capability of links)
    assert.equal(await opened(capability, 'domains', 'backlinks'), true, capability)
  for (const [capability, area, feature] of [
    ['keywords.compare', 'keywords', 'backlinks'],
    ['keywords.list', 'keywords', 'competition'],
    ['domains.keywords', 'domains', 'backlinks'],
    ['domains.compare', 'domains', 'competition'],
    ['competitors.list', 'competitors', 'backlinks'],
  ] as const)
    assert.equal(await opened(capability, area, feature), false, capability + ' ' + feature)
  await admin.query(
    "UPDATE app.organization SET disabled_modules=ARRAY['competition','backlinks'] WHERE id=$1",
    [org],
  )
  assert.equal(await opened('keywords.compare', 'keywords', 'competition'), false)
  for (const capability of links)
    assert.equal(await opened(capability, 'domains', 'backlinks'), false, capability)
})

await test('the next statement in a bound read observes revocation', async () => {
  await using stack = new AsyncDisposableStack()
  const { actor, read, admin, lease, auditId } = await running(stack)
  await read(actor, async (tx) => {
    const pages = async () =>
      (await tx.execute(sql`SELECT ordinal FROM data.audit_page WHERE audit_id=${auditId}`)).rows
    assert.ok((await pages()).length)
    await admin.query(
      "INSERT INTO jobs.agent_stop(run_id,requested_by,requested_at) VALUES($1,'user:test',$2)",
      [lease.runId, Date.now()],
    )
    assert.deepEqual(await pages(), [])
  })
})

await test('a proof expires with the lease, generation and run', async () => {
  await using stack = new AsyncDisposableStack()
  const { shared, actor, admin, lease, refused, app } = await running(stack)
  assert.equal(await shared.process((tx) => agents.bindAgentProof(tx, lease, proof())), false)
  const change = (set: string) =>
    admin.query('UPDATE jobs.agent_run SET ' + set + ' WHERE id=$1', [lease.runId])
  await change('lease_until=1')
  await refused()
  await change('lease_until=started_at+600000,generation=generation+1')
  await refused()
  const next = { ...actor, generation: actor.generation + 1 }
  await refused(next)
  next.proof = proof()
  assert.equal(
    await shared.process((tx) =>
      agents.bindAgentProof(tx, { ...lease, generation: next.generation }, next.proof),
    ),
    true,
  )
  assert.equal((await app.read(next, (tx) => listScopes(tx))).length, 1)
  await change("state='failed',failure='stopped',finished_at=started_at")
  await refused(next)
})

await test('a different brief and a hard stop each invalidate the proof', async () => {
  await using stack = new AsyncDisposableStack()
  const { admin, actor, app, lease, refused } = await running(stack)
  await admin.query('UPDATE jobs.agent_run SET brief_version=brief_version+1 WHERE id=$1', [lease.runId])
  await refused()
  await admin.query('UPDATE jobs.agent_run SET brief_version=brief_version-1 WHERE id=$1', [lease.runId])
  assert.equal((await app.read(actor, (tx) => listScopes(tx))).length, 1)
  await admin.query(
    "INSERT INTO jobs.agent_stop(run_id,requested_by,requested_at) VALUES($1,'user:test',$2)",
    [lease.runId, Date.now()],
  )
  await refused()
})

await test('pausing and resuming cannot reopen a stopped run', async () => {
  await using stack = new AsyncDisposableStack()
  const { lead, app, owner, org, refused, permit } = await running(stack)
  const send = agentCatalog(app, origin)
  const read = () =>
    send({
      proof: permit,
      callId: randomUUID(),
      capability: 'knowledge.rule',
      input: { ruleId: 'CAN-001' },
    })
  assert.ok((await read()).ok)
  for (const state of ['paused', 'active'] as const) {
    const change = { ...lead, state, revision: state === 'paused' ? 1 : 2 }
    const result = await app.write(owner, (tx) => agents.configureAgent(tx, org, change))
    assert.equal(result.status, 'changed')
    await refused()
    assert.deepEqual(await read(), { ok: false, error: 'forbidden' })
  }
})

await test('a fresh transaction withholds even a local rule when the module closes', async () => {
  await using stack = new AsyncDisposableStack()
  const { admin, app, org, permit } = await running(stack)
  let revoked = false
  const send = agentCatalog(
    {
      ...app,
      async read(actor, work) {
        const result = await app.read(actor, work)
        if (!revoked && actor.kind === 'own_agent' && actor.capability === 'knowledge.rule') {
          revoked = true
          await admin.query(
            "UPDATE app.organization SET disabled_modules=ARRAY['knowledge'] WHERE id=$1",
            [org],
          )
        }
        return result
      },
    },
    origin,
  )
  const ask = (capability: string, input: Record<string, unknown> = {}) =>
    send({ proof: permit, callId: randomUUID(), capability, input })
  const offered = async () => {
    const offer = await ask('catalog')
    assert.ok(offer.ok)
    return JSON.stringify(offer.data)
  }
  assert.match(await offered(), /\\nknowledge: /)
  const denied = { ok: false, error: 'forbidden' }
  assert.deepEqual(await ask('knowledge.rule', { ruleId: 'CAN-001' }), denied)
  assert.ok(revoked)
  assert.doesNotMatch(await offered(), /\\nknowledge: /)
  assert.deepEqual(await ask('knowledge.profile'), denied)
  assert.deepEqual(await ask('catalog', { ids: ['knowledge.profile'] }), denied)
})

await test('a wrong input names its fields and the valid ones, a blocked query nothing', async () => {
  await using stack = new AsyncDisposableStack()
  const { app, permit } = await running(stack)
  const send = agentCatalog(app, origin)
  const ask = (capability: string, input: Record<string, unknown> = {}) =>
    send({ proof: permit, callId: randomUUID(), capability, input })
  const wrong = await ask('audit.findings', { auditId: 'latest', colour: 'red' })
  assert.partialDeepStrictEqual(wrong, {
    ok: false,
    error: 'invalid_request',
    help: { fields: [{ path: 'colour' }], query: { id: 'audit.findings' } },
  })
  const described = await ask('catalog', { ids: ['audit.findings'] })
  assert.ok(!wrong.ok && described.ok)
  assert.deepEqual({ queries: [wrong.help?.query] }, described.data)
  for (const id of ['purchases.confirm', 'actions.create', 'unknown.id']) {
    assert.deepEqual(await ask(id, { colour: 'red' }), { ok: false, error: 'forbidden' })
    assert.deepEqual(await ask('catalog', { ids: [id] }), { ok: false, error: 'forbidden' })
  }
  assert.partialDeepStrictEqual(await ask('catalog', { ids: ['a.a', 'a.b', 'a.c', 'a.d'] }), {
    error: 'invalid_request',
  })
})

await test('a long list ends within the room of the loop and goes on after its last row', async () => {
  await using stack = new AsyncDisposableStack()
  const { app, permit } = await running(stack)
  const send = agentCatalog(app, origin)
  const seen: string[] = []
  let cursor: string | undefined
  let total: number
  do {
    const answer = await send({
      proof: permit,
      callId: randomUUID(),
      capability: 'audit.rules',
      input: { limit: 100, fields: ['all'], ...(cursor && { cursor }) },
    })
    assert.ok(answer.ok)
    assert.ok(JSON.stringify(answer.data).length <= 15_000)
    const { data, page } = answer.data as Page
    seen.push(...data.items.map((item) => JSON.stringify(item)))
    cursor = page.next ?? undefined
    total = page.total
  } while (cursor)
  assert.ok(total > 50)
  assert.equal(new Set(seen).size, total)
})

await test('a disabled feature and an archived site close the run', async () => {
  await using stack = new AsyncDisposableStack()
  const { a, actor, admin, app, org, refused } = await running(stack)
  const reader: Reader = { ...actor, area: 'keywords', capability: 'keywords.list' }
  assert.equal((await app.read(reader, (tx) => listScopes(tx))).length, 1)
  await admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [org])
  await refused(reader)
  assert.equal((await app.read(actor, (tx) => listScopes(tx))).length, 1)
  await admin.query(
    `INSERT INTO app.closure(kind,target,organization_id,state,actor,epoch,at)
     SELECT 'site',$1,$2,'archived','user:test',epoch,1 FROM app.installation`,
    [a, org],
  )
  await refused()
})

await test('purchased figures need an MCP release', async () => {
  await using stack = new AsyncDisposableStack()
  const { admin, actor, owner, a, read } = await running(stack)
  const id = randomUUID()
  await admin.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,source,market,language,device,location,engine,lists,tracked,created_at,updated_at)
     VALUES($1,$2,'garden','garden','manual','DE','de','mobile','','google','{}',true,1,1)`,
    [a, id],
  )
  await admin.query(
    `INSERT INTO data.supplier_metric(workspace_id,keyword_id,supplier,observed_at,value,account_hash)
     VALUES($1,$2,'seranking',1,'{"volume":900}',repeat('a',64))`,
    [a, id],
  )
  const figures = (reader: Principal) =>
    read(reader, async (tx) => {
      const { rows } = await tx.execute(sql`SELECT app.module_site('keywords',false) AS site,
        EXISTS(SELECT FROM data.supplier_metric WHERE keyword_id=${id}) AS visible`)
      return rows
    })
  assert.deepEqual(await figures(owner), [{ site: a, visible: true }])
  const reader: Reader = { ...actor, area: 'keywords', capability: 'keywords.list' }
  assert.deepEqual(await figures(reader), [{ site: a, visible: false }])
  for (const channel of ['api', 'mcp']) {
    await admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,
         reference,evidence_hash,starts_at,created_at)
       SELECT epoch,'selfhost','seranking',repeat('a',64),ARRAY['keywordMetrics'],ARRAY[$1::text],
         'test-'||$1,repeat('b',64),1,1 FROM app.installation`,
      [channel],
    )
    assert.deepEqual(await figures(reader), [{ site: a, visible: channel === 'mcp' }])
  }
})

await test('the SQL read matrix equals allowedFor in both directions', async () => {
  await using t = await setup()
  const expected = AgentType.options.flatMap((type) =>
    capabilities.capabilities
      .filter((entry) => entry.right === 'read' && allowedFor(type, entry))
      .map(({ id, area }) => ({ type, capability: id, area })),
  )
  const { rows } = await t.admin.query<{ type: string; capability: string; area: string }>(
    'SELECT type,capability,area FROM app.own_agent_rights()',
  )
  const key = (row: (typeof expected)[number] | (typeof rows)[number]) =>
    [row.type, row.capability, row.area].join('/')
  assert.deepEqual(rows.map(key).sort(), expected.map(key).sort())
})

// Every overload is counted. New readers need a decision before they can join this list.
const readers = {
  // Identity, scope or a downstream check of the area.
  scope: [
    'app.acts_in',
    'app.agent_read_scope',
    'app.catalog_reader',
    'app.channel',
    'app.grant_allows',
    'app.grant_opens',
    'app.grant_reads',
    'app.granted_areas',
    'app.identity',
    'app.market_recipient',
    'app.module_site',
    'app.own_agent',
    'app.own_agent_reads',
    'app.permits',
    'app.person_or_grant',
    'app.reaches_area',
    'app.sharing_channel',
    'app.site_events',
    'app.sites',
    'app.workspace_numbers',
    'data.accessible_audit',
    'data.action_events',
    'data.agent_content_audits',
    'data.agent_content_run',
    'data.content_basis',
    'data.content_links',
    'data.content_pages',
    'data.content_scores',
    'data.company_overview',
    'data.find_work',
    'data.free_work',
    'data.free_work_page',
    'data.impact_list',
    'data.lends',
    'data.lends_search',
    'data.may_read_bing',
    'data.may_read_search',
    'data.previous_task',
    'data.project_proofs',
    'data.read_data_work',
    'data.right_among',
    'data.task_impact',
    'data.task_overlay',
    'data.task_record',
    'jobs.knowledge_status',
    'jobs.run_shown',
  ],
  // Supplier releases and projections of purchased data.
  release: [
    'app.market_kinds',
    'app.report_readings',
    'billing.discovery_uncovered',
    'billing.market_permitted',
    'billing.ranking_profile_allowed',
    'billing.supplier_released',
    'data.ai_check_shared',
    'data.area_run_shared',
    'data.brief_withheld',
    'data.check_page_released',
    'data.check_released',
    'data.discovery_csv',
    'data.discovery_free_after',
    'data.discovery_gaps',
    'data.discovery_held',
    'data.discovery_withheld',
    'data.document_shared',
    'data.explorations',
    'data.finding_shared',
    'data.grids_withheld',
    'data.keyword_csv',
    'data.keyword_source_metrics',
    'data.link_gap_export',
    'data.list_checks',
    'data.lists_released',
    'data.local_businesses',
    'data.market_entities',
    'data.market_export',
    'data.market_local',
    'data.market_readable',
    'data.market_source',
    'data.market_withheld',
    'data.purchases_released',
    'data.read_check_page',
    'data.report_withheld',
    'data.second_volumes_held',
    'data.visibility_asked',
    'data.visibility_latest_requests',
    'data.visibility_open',
    'data.visibility_outcomes',
    'data.visibility_requests',
    'data.visibility_withheld',
    'data.website_delivery',
    'data.withheld_market',
    'data.withheld_serps',
    'data.withheld_supplied_keywords',
    'jobs.area_now',
    'jobs.keyword_readable',
    'jobs.keyword_source_measurements',
    'jobs.shared_keyword_orders',
    'jobs.shared_volume_orders',
    'jobs.withheld_keyword_data',
  ],
  // Enforced by the calling operation, its scope or the read-only transaction.
  guarded: [
    'app.activity_entries',
    'app.activity_rows',
    'app.agent_bound',
    'app.agent_management_actor',
    'app.change_report_release',
    'app.connected_customer',
    'app.connection_overview',
    'app.connection_owners',
    'app.connection_targets',
    'app.export_find',
    'app.export_open',
    'app.lock_module',
    'app.may_manage',
    'app.provider_contact',
    'app.report_file',
    'app.report_manager',
    'app.report_shareable',
    'app.report_template_access',
    'app.report_template_mine',
    'app.reports_open',
    'app.save_audit_preferences',
    'app.save_report_brand',
    'app.save_report_template',
    'app.session_digest',
    'app.site_approvals',
    'app.trash_allows',
    'app.trash_author',
    'app.trash_find_view',
    'app.trash_opens',
    'app.trash_release_report_template',
    'app.trash_row',
    'app.trash_seen',
    'billing.spending_between',
    'billing.supplier_shown',
    'data.admit_discovery_budget',
    'data.brief_card',
    'data.check_readable',
    'data.clear_periods',
    'data.continue_visibility',
    'data.decide_content',
    'data.detach_source',
    'data.dismiss_work',
    'data.find_ai_check',
    'data.find_link_check',
    'data.finish_visibility',
    'data.guard_knowledge_confirmation',
    'data.guard_watching',
    'data.knowledge_list',
    'data.lock_source',
    'data.lock_visibility',
    'data.measure_manager',
    'data.metric_offer',
    'data.project_work_context',
    'data.publications',
    'data.reader_activity',
    'data.reconcile_visibility',
    'data.reported_pages',
    'data.review_claim',
    'data.save_link_import',
    'data.send_visibility',
    'data.settle_visibility_receipt',
    'data.source_status',
    'data.start_check',
    'data.take_discovery_usage',
    'data.take_visibility',
    'data.trash_find_business',
    'data.trash_find_reading',
    'data.trash_find_view',
    'data.trash_restore_keyword',
    'data.unreported_changes',
    'data.visitor_ticket',
    'data.work_team',
    'jobs.agent_approvals',
    'jobs.area_offer_stamp',
    'jobs.automation_runs_in_window',
    'jobs.cancel_knowledge',
    'jobs.change_market_series',
    'jobs.check_interactive_render',
    'jobs.check_terms',
    'jobs.edit_area_schedule',
    'jobs.guard_agent_grid',
    'jobs.guard_agent_schedule',
    'jobs.guard_automation_schedule',
    'jobs.knowledge_preview',
    'jobs.lock_approval',
    'jobs.lock_area_buyer',
    'jobs.may_start_free',
    'jobs.purchase_questions',
    'jobs.queue_knowledge',
    'jobs.quote_check',
    'jobs.results_shown',
    'jobs.run_costs',
    'jobs.trash_restore_schedule',
    'jobs.visible_agent_reason',
    'jobs.work_entries',
  ],
  // Requires a session, an external grant, a write or a background role.
  closed: [
    'app.activity_admin',
    'app.activity_days',
    'app.agent_access_reason',
    'app.agent_model_operator',
    'app.agent_models_ready',
    'app.agent_overview',
    'app.agent_readiness',
    'app.automation_policy_view',
    'app.blocked_contact',
    'app.buying_connection',
    'app.cancel_manager',
    'app.change_account',
    'app.choose_appearance',
    'app.choose_header_balance',
    'app.choose_purchases',
    'app.closure_actor',
    'app.computer_view',
    'app.confirm_email',
    'app.connection_owner',
    'app.create_org',
    'app.customer_reports',
    'app.empty_trash',
    'app.end_session',
    'app.claim_provider_models',
    'app.file_result',
    'app.github_setup',
    'app.mail_candidate',
    'app.mail_checked',
    'app.provider_checks',
    'app.queue_mail_test',
    'app.record_provider_check',
    'app.google_release_next',
    'app.google_released',
    'app.grant_opens_team',
    'app.hold_person',
    'app.invitation_info',
    'app.issue_agent_device',
    'app.issue_market_reader',
    'app.issue_measurement_reader',
    'app.issue_work_proposer',
    'app.join_organization',
    'app.lock_management',
    'app.lock_purchase',
    'app.lock_site_manager',
    'app.lock_team',
    'app.measurement_current',
    'app.module_defaults',
    'app.module_settings',
    'app.oauth_decide_request',
    'app.oauth_owner_sites',
    'app.oauth_preview_request',
    'app.operator_actor',
    'app.operator_change',
    'app.operator_suggestions',
    'app.org_history',
    'app.org_timeline',
    'app.org_timeline_stamp',
    'app.organization_creation',
    'app.personal_account',
    'app.personal_actor',
    'app.personal_sessions',
    'app.program_consent_missing',
    'app.proposer_grants',
    'app.provider_models',
    'app.protect_public_https',
    'app.public_https_status',
    'app.repository_read_files',
    'app.request_actor',
    'app.reset_password',
    'app.save_automation_policy',
    'app.save_preferences',
    'app.schedule_notification_context',
    'app.service_overview',
    'app.set_agent_source',
    'app.set_time_zone',
    'app.setup_agents_released',
    'app.setup_progress',
    'app.setup_texts_released',
    'app.store_provider_models',
    'app.team_reader',
    'app.trash_put',
    'app.trash_restore',
    'app.visitor',
    'billing.checkout_access',
    'billing.checkout_list',
    'billing.claim_free_audit',
    'billing.daily_limit_direct',
    'billing.free_audit_pages',
    'billing.invoice_reader',
    'billing.invoice_writer',
    'billing.lock_buyer',
    'billing.monthly_limit',
    'billing.monthly_usage',
    'billing.payment_access',
    'billing.payment_status',
    'billing.payment_view',
    'billing.receive_checkout',
    'billing.spending_caller',
    'billing.supplier_balance_visible',
    'billing.wallet_history',
    'billing.wallet_summary',
    'billing.welcome_access',
    'billing.welcome_state',
    'data.abort_search_row_sync',
    'data.accepts_visit',
    'data.agent_connect_offer',
    'data.agent_funding',
    'data.agent_start_room',
    'data.begin_search_row_sync',
    'data.check_member',
    'data.commit_search_row_sync',
    'data.connect_agent_start',
    'data.continue_daily',
    'data.continue_daily_period',
    'data.continue_search_row_sync',
    'data.could_run',
    'data.direct_agent_start',
    'data.due_visibility_wallets',
    'data.guard_question',
    'data.impact_only',
    'data.index_only',
    'data.instruction_offer',
    'data.library_state',
    'data.link_charges',
    'data.lock_bing',
    'data.lock_daily',
    'data.lock_manager',
    'data.market_manager',
    'data.market_remover',
    'data.may_crawl',
    'data.may_run',
    'data.may_stop_crawl',
    'data.measure_remover',
    'data.merge_search_row_previous',
    'data.record_answer_counts',
    'data.recover_visibility',
    'data.relay_tracking_live',
    'data.relay_tracking_maintenance',
    'data.reset_answer_counts',
    'data.restore_tracking',
    'data.take_daily',
    'data.task_start_replay',
    'data.tracking_available',
    'data.tracking_grant',
    'data.tracking_system',
    'data.trash_manages',
    'data.uncounted_answers',
    'data.visibility_shared',
    'data.write_search_row_batch',
    'jobs.advance_automation_schedule',
    'jobs.agent_buyer',
    'jobs.agent_purchase',
    'jobs.agent_runs',
    'jobs.automation_job_backref',
    'jobs.automation_job_links',
    'jobs.cancel_audit',
    'jobs.claim_automation_slot',
    'jobs.collect_connect_knowledge',
    'jobs.connect_text_offer',
    'jobs.current_order_connection',
    'jobs.dispatch_connect_knowledge',
    'jobs.expire_visibility_app',
    'jobs.find_agent_runs',
    'jobs.finish_connect_knowledge',
    'jobs.finish_knowledge',
    'jobs.lock_agent_offer',
    'jobs.next_knowledge',
    'jobs.next_market_series',
    'jobs.next_public_slot',
    'jobs.next_visibility_batch',
    'jobs.next_visibility_receipt',
    'jobs.note_agent_order',
    'jobs.note_automation_run',
    'jobs.permits_slot_proof',
    'jobs.pin_scheduled_https',
    'jobs.ranking_gaps',
    'jobs.refuse_program',
    'jobs.save_agent_offer',
    'jobs.set_automation_run_requester',
    'jobs.settle_visibility_batch',
    'jobs.supplier_outage',
    'jobs.take_visibility_ask',
    'jobs.task_holder',
    'jobs.stale_measurements',
  ],
}

await test('all SQL readers of credentials and channels are classified', async () => {
  await using t = await setup()
  const { rows } = await t.admin.query<{ name: string }>(`
    SELECT n.nspname||'.'||p.proname AS name
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prosrc ~* 'cf[.]credential|app[.]config[[:space:]]*[(][[:space:]]*''credential''|app[.](sharing_)?channel[[:space:]]*[(]'
  `)
  assert.deepEqual(rows.map(({ name }) => name).sort(), Object.values(readers).flat().sort())
})
