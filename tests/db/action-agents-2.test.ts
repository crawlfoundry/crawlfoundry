import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { agents, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { type AgentId, AgentRunId, ProposalId } from '@crawlfoundry/contracts/agents'
import { setup } from '../setup.ts'
import { day, fixed, agent, org, site, task, admission } from './action-agent-fixture.ts'

await test('action center agents, second step', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor, other } = t.fixture
  const team = t.fixture.org
  const worker: Database = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const work = <T>(run: (tx: Tx) => Promise<T>) => worker.process(run)
  const lead = agent('strategist', 500)
  const writer = { ...agent('content_maker', 300), model: fixed, state: 'paused' as const }
  const watcher = agent('watcher', 300, a)
  for (const x of [lead, writer, watcher])
    assert.equal((await org(t, owner, (tx) => agents.configureAgent(tx, team, x))).status, 'created')
  const claim = async (
    who: { agentId: AgentId },
    w: WorkspaceId,
    extra: Partial<agents.Admission> = {},
  ) => {
    const run = admission(who, w, 0, extra)
    assert.equal(await work((tx) => agents.admitRun(tx, run)), 'admitted')
    const generation = await work((tx) => agents.claimRun(tx, run.runId, Date.now()))
    assert.equal(generation, 1)
    return { runId: run.runId, generation: 1 }
  }

  await suite.test('the organization keeps its time zone', async () => {
    assert.equal((await org(t, owner, (tx) => agents.overview(tx, team))).timeZone, 'Europe/Berlin')
    assert.deepEqual(await org(t, owner, (tx) => agents.setTimeZone(tx, team, 'America/New_York')), {
      status: 'changed',
      timeZone: 'America/New_York',
    })
    assert.equal(
      (await org(t, owner, (tx) => agents.setTimeZone(tx, team, 'Mars/Base'))).status,
      'invalid',
    )
    assert.equal(
      (await org(t, owner, (tx) => agents.setTimeZone(tx, team, 'America/New_York'))).status,
      'same',
    )
    for (const who of [editor, other])
      await assert.rejects(
        org(t, who, (tx) => agents.setTimeZone(tx, team, 'UTC')),
        { code: 'forbidden' },
      )
    const planned = await work((tx) => agents.schedule(tx))
    const row = planned.find((x) => x.agentId === lead.agentId && x.workspaceId === a)
    assert.deepEqual([row?.timeZone, row?.model.policy], ['America/New_York', 'fixed'])
  })

  await suite.test('the agenda carries the run and the team', async () => {
    const { id } = await task(t, a, 'audit:title-a')
    const lease = await claim(lead, a, { packageId: id })
    const agenda = await work((tx) => agents.agenda(tx, lease))
    assert.equal(agenda.run?.runId, lease.runId)
    assert.deepEqual([agenda.run?.packageId, agenda.run?.spentCents, agenda.run?.generation], [id, 0, 1])
    assert.deepEqual(
      (agenda.team ?? []).map((x) => x.agentId).sort(),
      [lead.agentId, writer.agentId, watcher.agentId].sort(),
    )
    assert.deepEqual(agenda.team?.find((x) => x.agentId === writer.agentId)?.model, fixed)
    assert.equal(agenda.tasks[0]?.fingerprint, 'audit:title-a')
    await work((tx) =>
      agents.writeStep(tx, lease, id, { kind: 'worked', summary: 'Read', costCents: 0 }, Date.now()),
    )
    assert.equal(
      await work((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, Date.now()),
      ),
      'settled',
    )
    // A wake run does not count as the scheduled run.
    const started = await site(t, owner, a, 'start', (tx, s) =>
      agents.startTask(tx, s, id, 0, randomUUID()),
    )
    const wake = (await work((tx) => agents.openWakes(tx))).find((x) => x.wakeId === started.wakeId)
    assert.deepEqual([wake?.model?.policy, wake?.briefVersion, wake?.assignment], ['fixed', 1, null])
    await claim(lead, a, { packageId: id, wakeId: wake?.wakeId ?? null })
    const row = (await work((tx) => agents.schedule(tx))).find(
      (x) => x.agentId === lead.agentId && x.workspaceId === a,
    )
    assert.ok(row?.lastRunAt && row.lastAnyRunAt && row.lastAnyRunAt >= row.lastRunAt)
    const runs = await t.admin.query<{ plain: string | null }>(
      `SELECT max(created_at) FILTER (WHERE wake_id IS NULL) AS plain FROM jobs.agent_run WHERE agent_id=$1`,
      [lead.agentId],
    )
    assert.equal(Number(runs.rows[0]?.plain), row.lastRunAt)
  })

  await suite.test('the price comes from the wallet of the website', async () => {
    await t.admin.query('UPDATE billing.wallet SET balance=900,reserved=100 WHERE organization_id=$1', [
      team,
    ])
    const price = await work((tx) => agents.agentPrice(tx, a))
    assert.deepEqual([price?.organizationId, price?.priceVersion, price?.availableCents], [team, 1, 800])
    await assert.rejects(
      t.app.read(owner, (tx) => tx.execute(sql`SELECT jobs.agent_price(${a})`)),
      { code: 'forbidden' },
    )
  })

  await suite.test('evidence reads stored data of the run website only', async () => {
    const now = Date.now()
    for (const [w, phrase, position] of [
      [a, 'hochbeet bauen', 4],
      [b, 'fahrrad kaufen', 2],
    ] as const) {
      const keyword = randomUUID()
      await t.admin.query(
        `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,source,market,language,device,location,engine,lists,tracked,created_at,updated_at)
         VALUES($1,$2,$3,$3,'manual','DE','de','mobile','','google','{}',true,$4,$4)`,
        [w, keyword, phrase, now],
      )
      await t.admin.query(
        `INSERT INTO data.rank_latest(workspace_id,keyword_id,profile,first_day,day,observed_at,"position",depth)
         VALUES($1,$2,'',20000,20000,$3,$4,100)`,
        [w, keyword, now, position],
      )
    }
    await t.admin.query(
      `INSERT INTO data.competitor(workspace_id,host,state,sources,keywords,shared,created_at,updated_at)
       VALUES($1,'rival.example','suggested','{analysis}',10,4,$2,$2),($3,'other.example','suggested','{analysis}',5,1,$2,$2)`,
      [a, now, b],
    )
    const lease = await claim(watcher, a)
    const read = (
      kind: 'site_audit' | 'rankings' | 'search_console' | 'competitors' | 'domain_profile',
      search?: string,
    ) => work((tx) => agents.evidence(tx, lease, kind, search ? { search } : {}))
    const rankings = (await read('rankings')) as { keywords: { phrase: string; position: number }[] }
    assert.deepEqual(
      rankings.keywords.map((x) => [x.phrase, x.position]),
      [['hochbeet bauen', 4]],
    )
    assert.deepEqual(((await read('rankings', 'fahrrad')) as { keywords: unknown[] }).keywords, [])
    const rivals = (await read('competitors')) as { competitors: { host: string }[] }
    assert.deepEqual(
      rivals.competitors.map((x) => x.host),
      ['rival.example'],
    )
    assert.deepEqual(await read('site_audit'), {
      kind: 'site_audit',
      audit: null,
      findings: [],
      page: null,
    })
    assert.deepEqual(await read('search_console'), { kind: 'search_console', period: null, rows: [] })
    assert.deepEqual(await read('domain_profile'), { kind: 'domain_profile', profile: null })
    await assert.rejects(
      work((tx) => agents.evidence(tx, { ...lease, generation: 2 }, 'rankings')),
      { code: 'forbidden' },
    )
  })

  await suite.test('agents read stored search rows and the impact of their own website', async () => {
    const source = randomUUID()
    const site_ = await t.admin.query<{ organization_id: string; customer_id: string }>(
      'SELECT organization_id,customer_id FROM app.workspace WHERE id=$1',
      [a],
    )
    const row = site_.rows[0]
    await t.admin.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
        provider,target,label,sealed,fingerprint,created_at,fetched_at,snapshot)
       VALUES($1,$2,$3,'googleSearch',$4,$5,'gsc','sc-domain:x','Search Console',repeat('x',48),repeat('a',64),1,$6,'{}')`,
      [a, row?.organization_id, row?.customer_id, source, t.epoch, Date.now()],
    )
    const set = randomUUID()
    await t.admin.query(
      `INSERT INTO data.search_row_set(id,workspace_id,organization_id,source_id,span,period_from,period_to,fetched_at,state)
       VALUES($1,$2,$3,$4,28,'2026-11-10','2026-12-07',$5,'active')`,
      [set, a, row?.organization_id, source, Date.now()],
    )
    const page = 'https://garten.example/beete'
    await t.admin.query(
      `INSERT INTO data.search_row(run_id,workspace_id,dimension,key,page,clicks,impressions,position)
       VALUES($1,$2,'page',$3,'',30,1000,5.5),($1,$2,'queryPage','beete planen',$3,20,500,3.2),
             ($1,$2,'queryPage','hochbeet',$4,10,500,12)`,
      [set, a, page + '/', page],
    )
    const lease = await claim(watcher, a)
    const rows = (await work((tx) => agents.evidence(tx, lease, 'search_console', { url: page }))) as {
      rows: { key: string; current: { clicks: number } }[]
    }
    assert.deepEqual(
      rows.rows.map((x) => [x.key, x.current.clicks]),
      [
        ['beete planen', 20],
        ['hochbeet', 10],
      ],
    )
    // The reviewing agent reads the records of data.impact_card, never another website.
    const done = async (w: WorkspaceId, url: string) => {
      const { id } = await task(t, w)
      await t.admin.query(
        `INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,snapshot)
         VALUES($1,$2,'market',true,1,2,'baseline',$3)`,
        [w, id, { source: 'market', url }],
      )
      await t.admin.query(
        `UPDATE data.work_package SET decision='applied',decided_at=$2,decided_by=$3 WHERE id=$1`,
        [id, Date.now() - day, owner.subject],
      )
      return id
    }
    const own = await done(a, page)
    await done(b, 'https://radhaus.example/rad')
    const impactRead = (query: { url?: string }) =>
      work((tx) => agents.evidence(tx, lease, 'impact', query))
    const found = (await impactRead({})) as {
      kind: string
      connected: boolean
      rows: { packageId: string; state: string; pages: string[] }[]
    }
    assert.deepEqual([found.kind, found.connected], ['impact', false])
    assert.deepEqual(
      found.rows.map((x) => [x.packageId, x.state, x.pages]),
      [[own, 'measuring', [page]]],
    )
    assert.deepEqual(await impactRead({ url: 'https://garten.example/andere' }), {
      ...found,
      rows: [],
    })
  })

  await suite.test(
    'strategists and watchers create tasks, dismissed fingerprints stay locked',
    async () => {
      const lease = await claim(watcher, a)
      const create = (fingerprint: string, title = 'Fix the broken links') =>
        work((tx) =>
          agents.createTask(
            tx,
            lease,
            { fingerprint, origin: 'watcher', title, brief: { rationale: 'Seen today' } },
            Date.now(),
          ),
        )
      const made = await create('watch:links-1')
      assert.equal(made.status, 'created')
      assert.equal((await create('watch:links-1')).status, 'same')
      const id = PackageId.parse(made.packageId)
      const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
      assert.deepEqual(record?.origin, { kind: 'watcher', requester: 'agent:' + watcher.agentId })
      assert.deepEqual(
        [record?.brief?.body.goal, record?.brief?.body.rationale],
        ['Fix the broken links', 'Seen today'],
      )
      assert.deepEqual(
        record?.steps.map((x) => [x.kind, x.runId]),
        [['created', lease.runId]],
      )
      const removed = await site(t, owner, a, 'start', (tx, s) =>
        agents.removeTask(tx, s, id, 'not_relevant', null, randomUUID()),
      )
      assert.equal(removed.status, 'removed')
      assert.deepEqual(await create('watch:links-1'), {
        status: 'dismissed',
        code: 'not_relevant',
        until: null,
        packageId: id,
      })
      const repeat = (subject: string) =>
        work((tx) =>
          agents.createTask(
            tx,
            lease,
            {
              fingerprint: 'watch::' + 'a'.repeat(64),
              origin: 'watcher',
              title: subject,
              brief: {},
              prior: { legacy: 'watch:links-1', subject },
            },
            Date.now(),
          ),
        )
      assert.equal((await repeat('Fix the broken links')).status, 'dismissed')
      for (let n = 2; n <= 10; n++) assert.equal((await create('watch:links-' + n)).status, 'created')
      assert.equal((await repeat('Another subject')).status, 'limit')
      assert.equal((await create('watch:links-11')).status, 'limit')
      const maker = await claim(lead, b)
      assert.equal(
        (
          await work((tx) =>
            agents.createTask(
              tx,
              maker,
              { fingerprint: 'plan:x', origin: 'strategist', title: 'Plan', brief: {} },
              Date.now(),
            ),
          )
        ).status,
        'created',
      )
      await org(t, owner, (tx) =>
        agents.configureAgent(tx, team, { ...writer, state: 'active', revision: 1 }),
      )
      const makerRun = await claim(writer, b)
      await assert.rejects(
        work((tx) =>
          agents.createTask(
            tx,
            makerRun,
            { fingerprint: 'make:x', origin: 'agent', title: 'No', brief: {} },
            Date.now(),
          ),
        ),
        { code: 'forbidden' },
      )
    },
  )

  await suite.test('replays return the brief version and the deferral', async () => {
    const { id } = await task(t, a)
    const key = randomUUID()
    const first = await site(t, owner, a, 'start', (tx, s) =>
      agents.addInstruction(tx, s, id, 'Use short titles', key),
    )
    const again = await site(t, owner, a, 'start', (tx, s) =>
      agents.addInstruction(tx, s, id, 'Use short titles', key),
    )
    assert.deepEqual(again, { status: 'same', briefVersion: first.briefVersion })
    const dismissal = randomUUID()
    const removed = await site(t, owner, a, 'start', (tx, s) =>
      agents.removeTask(tx, s, id, 'not_now', null, dismissal),
    )
    const repeated = await site(t, owner, a, 'start', (tx, s) =>
      agents.removeTask(tx, s, id, 'not_now', null, dismissal),
    )
    assert.deepEqual(repeated, { status: 'same', until: removed.until })
  })

  await suite.test('an MCP proposer claims, proposes and releases without approval rights', async () => {
    const fingerprint = 'b'.repeat(64)
    const issued = await site(t, owner, a, 'start', (tx) =>
      agents.issueWorkProposer(tx, {
        subject: owner.subject,
        workspaceId: a,
        channel: 'mcp',
        label: 'claude-desktop',
        endpoint: 'http://127.0.0.1:3100/mcp',
        fingerprint,
        requestKey: randomUUID(),
        confirmedDomain: 'garten.example',
      }),
    )
    assert.ok('id' in issued)
    const proposer: Principal = {
      kind: 'mcp',
      digest: fingerprint,
      client: 'claude-desktop',
      resource: 'http://127.0.0.1:3100/mcp',
    }
    const as = <T>(who: Principal, run: (tx: Tx) => Promise<T>) => t.app.write(who, run)
    // An ordinary reader grant has no proposer rights.
    await assert.rejects(
      as(t.fixture.grant.identity, (tx) => agents.proposerAgenda(tx, a)),
      { code: 'forbidden' },
    )
    await assert.rejects(
      as(proposer, (tx) => agents.proposerAgenda(tx, b)),
      { code: 'forbidden' },
    )
    const { id } = await task(t, a)
    const agenda = await as(proposer, (tx) => agents.proposerAgenda(tx, a))
    const item = agenda.tasks.find((x) => x.packageId === id)
    assert.ok(item)
    assert.ok(!('evidence' in (item.brief ?? {})))
    const key = randomUUID()
    const claimed = await as(proposer, (tx) => agents.proposerClaim(tx, a, id, fixed.fixedModel, key))
    assert.equal(claimed.status, 'claimed')
    const replay = await as(proposer, (tx) => agents.proposerClaim(tx, a, id, fixed.fixedModel, key))
    assert.deepEqual([replay.status, replay.runId], ['same', claimed.runId])
    const lease = { runId: AgentRunId.parse(claimed.runId), generation: 1 }
    const steps = { steps: ['Shorten the title'], pages: [{ url: 'https://garten.example/' }] }
    const proposal = ProposalId.parse(randomUUID())
    const bad = await as(proposer, (tx) =>
      tx.execute(
        sql`SELECT data.proposer_submit(${a},${lease.runId},1,${id},${randomUUID()},'x','{"steps":[]}'::jsonb,${randomUUID()}) AS v`,
      ),
    )
    assert.equal((bad.rows[0] as { v: { status: string } }).v.status, 'invalid')
    const submitted = await as(proposer, (tx) =>
      agents.proposerSubmit(tx, a, lease, id, proposal, 'New title', steps, randomUUID()),
    )
    assert.equal(submitted.status, 'ready')
    assert.equal(
      (await as(proposer, (tx) => agents.proposerReport(tx, a, lease, 'note', { tool: 'edit' }))).status,
      'recorded',
    )
    const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
    assert.equal(record?.proposal?.state, 'ready')
    assert.deepEqual(
      record?.steps.map((x) => [x.kind, x.actor]),
      [
        ['worked', 'proposer:' + issued.id],
        ['waitingForUser', 'proposer:' + issued.id],
      ],
    )
    // A platform run cannot start while the grant holds the task, and the grant has no approval function.
    await assert.rejects(
      as(proposer, (tx) => tx.execute(sql`SELECT data.task_approve(${a},${id},'result')`)),
      { code: 'forbidden' },
    )
    assert.equal(
      (await as(proposer, (tx) => agents.proposerRelease(tx, a, lease, 'released', 'Done for now')))
        .status,
      'released',
    )
    assert.equal(
      (await as(proposer, (tx) => agents.proposerRelease(tx, a, lease, 'released', null))).status,
      'same',
    )
    const runs = await site(t, owner, a, 'read', (tx, s) => agents.runs(tx, s))
    const run = runs.runs.find((x) => x.runId === lease.runId)
    assert.deepEqual([run?.state, run?.runner, run?.chargedCents], ['released', 'external_mcp', 0])

    // An expired claim ends in maintenance. Revoking ends the right.
    const second = await as(proposer, (tx) =>
      agents.proposerClaim(tx, a, id, fixed.fixedModel, randomUUID()),
    )
    assert.equal(second.status, 'claimed')
    await work((tx) => agents.maintain(tx, Date.now() + 31 * 60_000))
    const expired = await t.admin.query<{ state: string }>(
      'SELECT state FROM jobs.agent_run WHERE id=$1',
      [second.runId],
    )
    assert.equal(expired.rows[0]?.state, 'expired')
    const grants = await site(t, owner, a, 'read', (tx, s) => agents.proposerGrants(tx, s))
    assert.deepEqual(
      grants.map((x) => [x.grantId, x.client, x.active]),
      [[issued.id, 'claude-desktop', true]],
    )
    await assert.rejects(
      site(t, editor, a, 'start', (tx, s) => agents.revokeWorkProposer(tx, s, issued.id)),
      { code: 'forbidden' },
    )
    assert.equal(
      await site(t, owner, a, 'start', (tx, s) => agents.revokeWorkProposer(tx, s, issued.id)),
      true,
    )
    await assert.rejects(
      as(proposer, (tx) => agents.proposerAgenda(tx, a)),
      { code: 'forbidden' },
    )
  })
})
