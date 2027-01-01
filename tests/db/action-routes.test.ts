import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentId,
  AgentRunId,
  AgentsView,
  type ConfigureAgent,
  type WorkBrief,
} from '@crawlfoundry/contracts/agents'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  changeDataWork,
  countAnswers,
  dataWorkList,
  digest,
  Fault,
  policy,
  storeDocument,
} from '@crawlfoundry/core'
import { answerLab } from '@crawlfoundry/core/answer-lab'
import { bindConnect } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { comparisonId, comparisonRows } from '../capabilities/content.ts'
import { bought, labId, labRows } from '../capabilities/ai-visibility.ts'
import { agents, listScopes, openDatabase, organizations, type Principal } from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import type { Sessions } from '@crawlfoundry/server/auth'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'

// Routes of the Action Center agents (A4): roles, tenants, sessions only,
// no raw brief in any answer, no costs for the customer role.

const origin = 'http://127.0.0.1:3100'
const day = 86_400_000
type Session = Extract<Principal, { kind: 'session' }>
const fixed = { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model: 'cf-agent-1' } } as const
function agent(type: ConfigureAgent['type'], budgetCents: number, workspaceId: WorkspaceId | null) {
  return {
    agentId: AgentId.parse(randomUUID()),
    type,
    workspaceId,
    name: null,
    instructions: '',
    workTypes: [],
    pace: 'daily',
    state: 'active',
    budgetCents,
    model: type === 'strategist' ? fixed : { policy: 'auto' },
  } satisfies ConfigureAgent
}

for (const serviceMode of ['cloud', 'connect-local', 'connect-cloud'] as const)
  await test('free lab access and no billable lab preview in ' + serviceMode, async () => {
    await using stack = new AsyncDisposableStack()
    const pg = stack.use(await sharedPostgres())
    const { urls, epoch } = await pg.live(serviceMode === 'cloud' ? 'cloud' : 'selfhost')
    const fixture = await seed(urls.migrate, epoch)
    const { owner, a } = fixture
    const admin = new Client({ connectionString: urls.migrate })
    await admin.connect()
    try {
      await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    } finally {
      await admin.end()
    }
    if (serviceMode !== 'cloud') await bindConnect(urls.migrate, epoch, serviceMode)
    const db = await openDatabase({ url: urls.app, role: 'app', epoch, policy, serviceMode })
    stack.defer(() => db.close())
    const server = stack.use(
      await agentServer(
        { app: db, fixture },
        {
          origin: 'https://crawl.example',
          connectDisabled: serviceMode !== 'cloud',
        },
      ),
    )
    const api = await server.connect('api')
    const mcp = await server.connect('mcp')
    const lab = answerLab(db)
    const { id, revision } = await lab(owner, a, 'start', {
      request: randomUUID(),
      question: { text: 'Wann blühen Rosen?' },
      own: { kind: 'text', text: 'Rosen blühen ab Juni.' },
    })
    assert.equal((await lab(owner, a, 'read', { id })).id, id)
    for (const purpose of ['answers', 'rewrite'] as const) {
      const input = { revision, purpose, count: purpose === 'answers' ? 5 : 1 }
      const closed = {
        previewId: null,
        unavailable: 'closed',
        state: 'check_unavailable',
        maximumCents: 0,
        items: [],
      }
      assert.partialDeepStrictEqual(await lab(owner, a, 'preview', { id, ...input }), closed)
      const retired = await server.rest(
        api,
        'POST',
        '/api/v1/sites/' + a + '/ai/lab/' + id + '/preview',
        input,
      )
      assert.equal(retired.status, 404)
      assert.equal(
        (await server.call(mcp, 'ai_preview', { site: a, action: 'lab', id, ...input })).status,
        400,
      )
    }
    await assert.rejects(lab(owner, a, 'confirm', { previewId: randomUUID(), maximumCents: 0 }), {
      code: 'conflict',
    })
    await lab(owner, a, 'stop', { id })
  })

await test('action center routes', async (suite) => {
  await using t = await setup()
  const { a, c, owner, editor, reader, other } = t.fixture
  const team = t.fixture.org
  const worker = await t.worker()
  let srv: Awaited<ReturnType<typeof createApp>> | undefined
  try {
    await t.admin.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [team])

    const lead = agent('strategist', 500, a)
    for (const item of [lead, agent('content_maker', 300, null)])
      assert.equal(
        (await t.app.write(owner, (tx) => agents.configureAgent(tx, team, item))).status,
        'created',
      )

    async function task(w: WorkspaceId = a) {
      const result = await t.admin.query<{ id: string }>(
        `INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4) RETURNING id`,
        [w, owner.subject, 'audit:' + randomUUID(), Date.now() - day],
      )
      return PackageId.parse(result.rows[0]?.id)
    }
    // A strategist run writes a brief with evidence the page must never see.
    const marked = await task()
    const now = Date.now()
    const runId = AgentRunId.parse(randomUUID())
    const admitted = await worker.process((tx) =>
      agents.admitRun(tx, {
        runId,
        agentId: lead.agentId,
        workspaceId: a,
        packageId: marked,
        wakeId: null,
        request: randomUUID(),
        provider: 'crawlfoundry',
        model: 'cf-agent-1',
        chosenBy: 'fixed',
        connectionId: null,
        playbookVersion: 'playbook-1',
        knowledgeVersion: 'knowledge-1',
        briefVersion: null,
        inputDigest: 'a'.repeat(64),
        maximumCents: 50,
        priceVersion: 1,
        at: now,
      }),
    )
    assert.equal(admitted, 'admitted')
    const lease = {
      runId,
      generation: (await worker.process((tx) => agents.claimRun(tx, runId, now))) ?? 0,
    }
    const body = {
      goal: 'Shorten the title of the category page',
      origin: { kind: 'site_audit', agentId: lead.agentId, runId, at: now },
      assignee: null,
      assignment: null,
      evidence: [{ source: 'audit', ref: 'RAW-REF-7', label: 'RAW-EVIDENCE-MARK' }],
      rationale: 'The title is cut off in search results.',
      affected: [{ group: 'Pages', items: [{ target: 'https://garten.example/beete' }] }],
      knowledge: [{ topic: 'titles', ruleId: 'TTL-001' }],
      constraints: ['RAW-CONSTRAINT'],
      acceptance: ['Title below 60 characters'],
      approval: { start: false, publish: true },
      budgetCapCents: 30,
      verify: { method: 'next_crawl' },
      userInstructions: [],
      dismissals: [],
      wakes: [],
    } satisfies WorkBrief
    assert.equal(
      await worker.process((tx) => agents.writeBrief(tx, lease, marked, 'created', body, 0, now)),
      1,
    )
    assert.equal(
      await worker.process((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 40 }, now),
      ),
      'settled',
    )

    const auth: Sessions = {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: () => Promise.resolve(),
      actor: (headers) => {
        const found = [owner, editor, reader, other].find(
          (p) => digest(p.sessionId) === headers.get('x-crawl-session'),
        )
        if (!found) throw new Fault('unauthorized')
        return Promise.resolve(found)
      },
    }
    srv = await createApp({ db: t.app, auth, origin })
    const app = srv.app
    async function stamp(who: Session, site: WorkspaceId) {
      const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
      return scope?.stamp ?? 'none'
    }
    async function orgStamp(who: Session) {
      return (await t.app.read(who, (tx) => organizations.info(tx, team)))?.accessRevision ?? 'none'
    }
    async function call(
      who: Session,
      path: string,
      access: string,
      init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
    ) {
      const response = await app.request(
        new Request(origin + '/api/v1' + path, {
          method: init.method ?? 'GET',
          headers: {
            host: '127.0.0.1:3100',
            origin,
            'X-Crawl-Session': digest(who.sessionId),
            'X-Crawl-Access': access,
            ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...init.headers,
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        }),
      )
      const text = await response.text()
      return {
        status: response.status,
        text,
        json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
      }
    }
    const at = {
      owner: await stamp(owner, a),
      editor: await stamp(editor, a),
      reader: await stamp(reader, a),
    }
    const site = (who: Session, path: string, init?: Parameters<typeof call>[3]) =>
      call(
        who,
        `/workspaces/${a}${path}`,
        at[who === owner ? 'owner' : who === editor ? 'editor' : 'reader'],
        init,
      )

    await suite.test(
      'a lab gap opens a single task and the draft returns only the own text',
      async () => {
        const sample = { ...t, owner, site: a, org: team, customer: t.fixture.customerA }
        await labRows(sample)
        const prompt = DocumentId.parse(randomUUID())
        const text = 'Wann blühen die Wildrosen?'
        await storeDocument(t.app, owner, a, {
          id: prompt,
          title: text,
          version: null,
          maximumCents: 0,
          body: { kind: 'prompt', text, brand: 'Garten', market: 'DE', language: 'de', tracked: false },
        })
        const measure = async (citations: string[]) => {
          const id = randomUUID()
          await bought(
            sample,
            { id, prompt, provider: 'openai', model: 'gpt-5', at: Date.now() },
            { response: 'Wildrosen blühen im Juni.', citations },
          )
          await countAnswers(t.app, new AbortController().signal)
          return id
        }
        const baseline = await measure([])
        await t.admin.query(
          `UPDATE data.answer_lab r SET created_at=v.measured_at, sources=jsonb_set(r.sources,'{answers}',jsonb_build_object(v.answer::text,v.version))
         FROM data.visibility_answer v WHERE r.workspace_id=$1 AND r.id=$2 AND v.workspace_id=r.workspace_id AND v.answer=$3`,
          [a, labId, baseline],
        )
        const key = { id: labId, revision: 1 }
        const lab = answerLab(t.app)
        const draft = await lab(owner, a, 'draft', key)
        assert.deepEqual(draft, {
          text: 'Das hängt bei Wildrosen von der Sorte ab.',
          title: 'Wann blühen die Wildrosen?',
          target: 'https://garten.example/rosen',
        })
        const open = () => lab(owner, a, 'task', { ...key, gap: 0 })
        const task = PackageId.parse((await open()).packageId)
        assert.equal((await open()).packageId, task)
        await assert.rejects(lab(owner, a, 'task', { ...key, revision: 2, gap: 0 }), {
          code: 'conflict',
        })
        await assert.rejects(lab(owner, a, 'draft', { ...key, revision: 2 }), { code: 'conflict' })
        const before = await site(owner, '/tasks/' + task)
        assert.equal(before.status, 200, before.text)
        assert.match(before.text, /answer_lab/)
        assert.doesNotMatch(before.text, /"outcome":"(?:improved|worse|unchanged)"/)
        const { packages } = await dataWorkList(t.app, owner, a)
        const item = packages.find((row) => row.packageId === task)
        assert.ok(item?.before.state === 'retained' && item.before.snapshot.source === 'answer_lab')
        assert.equal(item.before.snapshot.cited, false)
        const target = { workspaceId: a, packageId: task }
        const applied = await changeDataWork(t.app, owner, target, {
          action: 'applied',
          revision: item.revision,
        })
        const check = () =>
          changeDataWork(t.app, owner, target, { action: 'measure', revision: applied.revision })
        await assert.rejects(check(), { code: 'conflict' })
        await measure(['https://garten.example/rosen'])
        const result = await check()
        assert.equal(result.state, 'improved')
        assert.ok(result.after?.state === 'retained' && result.after.snapshot.source === 'answer_lab')
        assert.equal(result.after.snapshot.cited, true)
      },
    )

    await suite.test('comparison requests stay with the signed-in person and one website', async () => {
      const send = (op: string, body: unknown, who = owner) =>
        site(who, '/documents/comparisons/' + op, { method: 'POST', body })
      await comparisonRows({ admin: t.admin, owner, site: a })
      const id = comparisonId
      const { number } = (await send('read', { id })).json
      assert.equal((await send('read', { number })).json.id, id)
      assert.equal((await send('read', { id, number })).status, 400)
      assert.equal((await send('read?text=x', { id })).status, 400)
      const stale = await call(owner, '/workspaces/' + a + '/documents/comparisons/read', 'stale', {
        method: 'POST',
        body: { id },
      })
      assert.equal(stale.status, 403)
      assert.equal(
        (
          await site(owner, '/documents/comparisons/read', {
            method: 'POST',
            body: { id },
            headers: { Authorization: 'Bearer cf_live_example' },
          })
        ).status,
        403,
      )
      assert.equal((await send('fill', { id, entries: {} }, reader)).status, 403)
      assert.equal((await send('remove', { id }, reader)).status, 403)
      const foreign = await call(
        other,
        '/workspaces/' + c + '/documents/comparisons/read',
        await stamp(other, c),
        {
          method: 'POST',
          body: { id },
        },
      )
      assert.equal(foreign.status, 404)
      assert.equal((await send('stop', { id }, reader)).status, 403)
      assert.equal((await send('remove', { id }, editor)).status, 403)
      assert.equal((await send('fill', { id, entries: {} }, editor)).status, 200)
      const task = { id, topic: 'price' }
      assert.equal((await send('task', task)).status, 400)
      const draft = await send('draft', { id, topics: ['price'] })
      assert.deepEqual(draft.json.missing, ['amount'])
      assert.match(String(draft.json.text), /\[dein Preis\]/)
      assert.equal((await send('fill', { id, entries: { amount: '40 Euro' } })).status, 200)
      const opened = await send('task', task)
      assert.equal(opened.status, 200, opened.text)
      assert.equal((await send('task', task)).json.packageId, opened.json.packageId)
      assert.equal((await send('remove', { id })).json.removed, true)
      assert.equal((await send('read', { id })).status, 404)
    })

    await suite.test('the task page shows the brief summary, never the brief', async () => {
      const detail = await site(owner, `/tasks/${marked}`)
      assert.equal(detail.status, 200)
      const summary = detail.json.summary as { goal: string; knowledge: string[] }
      assert.equal(summary.goal, body.goal)
      assert.deepEqual(summary.knowledge, ['titles'])
      const board = await site(owner, '/tasks')
      assert.equal(board.status, 200)
      const card = (
        board.json.tasks as { packageId: string; requester: unknown; briefVersion: number }[]
      ).find((x) => x.packageId === marked)
      assert.deepEqual(card?.requester, { kind: 'user', mine: true })
      assert.equal(card?.briefVersion, 1)
      for (const answer of [detail, board, await site(editor, `/tasks/${marked}`)])
        for (const hidden of [
          'RAW-EVIDENCE-MARK',
          'RAW-REF-7',
          'RAW-CONSTRAINT',
          'budgetCapCents',
          '"evidence"',
        ])
          assert.ok(!answer.text.includes(hidden), hidden)
    })

    await suite.test('other tenants, stale views and keys are refused', async () => {
      const foreign = await call(other, `/workspaces/${a}/tasks/${marked}`, await stamp(other, c))
      assert.ok(foreign.status === 403 || foreign.status === 404, String(foreign.status))
      const foreignOrg = await call(other, `/organizations/${team}/agents`, 'stale')
      assert.ok(foreignOrg.status === 403 || foreignOrg.status === 404, String(foreignOrg.status))
      assert.equal((await call(owner, `/organizations/${team}/agents`, 'stale')).status, 403)
      assert.equal((await call(owner, `/workspaces/${a}/runs`, 'stale')).status, 403)
      assert.equal((await site(owner, `/tasks/${randomUUID()}`)).status, 404)
      assert.equal((await site(owner, `/tasks/${marked}?raw=1`)).status, 400)
      const keyed = await site(owner, `/tasks/${marked}/approve`, {
        method: 'POST',
        body: { target: 'start', key: randomUUID() },
        headers: { Authorization: 'Bearer cf_live_example' },
      })
      assert.equal(keyed.status, 403)
    })

    await suite.test(
      'the edit level starts an agent within its allowance, a reader does not',
      async () => {
        const path = `/tasks/${await task()}/start`
        const start = (who: Session, body: object) => site(who, path, { method: 'POST', body })
        const wake = () => ({ maximumCents: 30, key: randomUUID() })
        for (const body of [{ quote: true }, wake()])
          assert.equal((await start(reader, body)).status, 403)
        assert.equal((await start(editor, { quote: true })).status, 200)
        const started = await start(editor, wake())
        assert.deepEqual([started.status, started.json.status], [200, 'requested'])
      },
    )

    await suite.test('start now quotes first, then wakes the agent once', async () => {
      assert.equal(
        (await site(reader, `/tasks/${marked}/start`, { method: 'POST', body: { quote: true } })).status,
        403,
      )
      const quote = await site(owner, `/tasks/${marked}/start`, {
        method: 'POST',
        body: { quote: true },
      })
      assert.equal(quote.status, 200)
      assert.equal(quote.json.agentId, lead.agentId)
      assert.equal(quote.json.maximumCents, 30)
      assert.ok((quote.json.availableCents as number) >= 30)
      const start = (key: string) =>
        site(owner, `/tasks/${marked}/start`, { method: 'POST', body: { maximumCents: 30, key } })
      const first = await start(randomUUID())
      assert.equal(first.status, 200)
      assert.equal(first.json.status, 'requested')
      assert.equal(first.json.reason, 'waiting')
      const second = await start(randomUUID())
      assert.deepEqual([second.json.status, second.json.wakeId], ['same', first.json.wakeId])
      const open = await t.admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM jobs.task_wake WHERE package_id=$1 AND state='open'`,
        [marked],
      )
      assert.equal(Number(open.rows[0]?.n), 1)
      const mismatch = await site(owner, `/tasks/${marked}/start`, {
        method: 'POST',
        body: { maximumCents: 30, key: randomUUID() },
        headers: { 'Idempotency-Key': randomUUID() },
      })
      assert.equal(mismatch.status, 400)
    })

    await suite.test('every website starts its own strategist', async () => {
      const second = agent('strategist', 500, t.fixture.b)
      assert.equal(
        (await t.app.write(owner, (tx) => agents.configureAgent(tx, team, second))).status,
        'created',
      )
      // The order of the team must not decide, so both websites are checked.
      for (const [own, w] of [
        [lead, a],
        [second, t.fixture.b],
      ] as const) {
        const id = await task(w)
        const access = await stamp(owner, w)
        const start = (body: object) =>
          call(owner, `/workspaces/${w}/tasks/${id}/start`, access, { method: 'POST', body })
        const quote = await start({ quote: true })
        assert.deepEqual([quote.status, quote.json.agentId], [200, own.agentId])
        const started = await start({ maximumCents: quote.json.maximumCents, key: randomUUID() })
        assert.deepEqual([started.status, started.json.status], [200, 'requested'])
      }
    })

    await suite.test('instructions add a brief version for editors', async () => {
      const key = randomUUID()
      const text = 'Keep the brand name at the end.'
      assert.equal(
        (await site(reader, `/tasks/${marked}/instructions`, { method: 'POST', body: { text, key } }))
          .status,
        403,
      )
      const added = await site(editor, `/tasks/${marked}/instructions`, {
        method: 'POST',
        body: { text, key },
      })
      assert.equal(added.status, 200)
      assert.equal(added.json.briefVersion, 2)
      const again = await site(editor, `/tasks/${marked}/instructions`, {
        method: 'POST',
        body: { text, key },
      })
      assert.deepEqual([again.status, again.json.status], [200, 'same'])
      const detail = await site(owner, `/tasks/${marked}`)
      assert.deepEqual(
        (detail.json.summary as { userInstructions: { text: string }[] }).userInstructions.map(
          (x) => x.text,
        ),
        [text],
      )
    })

    await suite.test('only a managing session approves and removes, and removal locks', async () => {
      const approve = { target: 'start', key: randomUUID() }
      assert.equal(
        (await site(editor, `/tasks/${marked}/approve`, { method: 'POST', body: approve })).status,
        403,
      )
      const approved = await site(owner, `/tasks/${marked}/approve`, { method: 'POST', body: approve })
      assert.deepEqual([approved.status, approved.json.status], [200, 'approved'])
      const gone = await task()
      const reason = { code: 'wrong_finding', note: 'The page is fine', key: randomUUID() }
      assert.equal(
        (await site(editor, `/tasks/${gone}/remove`, { method: 'POST', body: reason })).status,
        403,
      )
      const removed = await site(owner, `/tasks/${gone}/remove`, { method: 'POST', body: reason })
      assert.deepEqual([removed.status, removed.json.status, removed.json.until], [200, 'removed', null])
      assert.equal(
        (await site(owner, `/tasks/${gone}/start`, { method: 'POST', body: { quote: true } })).status,
        404,
      )
      const blocked = await site(owner, `/tasks/${gone}/start`, {
        method: 'POST',
        body: { maximumCents: 10, key: randomUUID() },
      })
      assert.ok(blocked.status === 404 || blocked.status === 409, String(blocked.status))
      assert.equal(blocked.json.reason, 'task_removed')
      const later = await task()
      const deferred = await site(owner, `/tasks/${later}/remove`, {
        method: 'POST',
        body: { code: 'not_now', key: randomUUID() },
      })
      assert.ok((deferred.json.until as number) > Date.now() + 29 * day)
      const card = (
        (await site(owner, '/tasks')).json.tasks as { packageId: string; deferredUntil?: number }[]
      ).find((x) => x.packageId === later)
      assert.equal(card?.deferredUntil, deferred.json.until)
    })

    await suite.test('agents are managed by owners in their organization', async () => {
      const ownerOrg = await orgStamp(owner)
      const view = await call(owner, `/organizations/${team}/agents`, ownerOrg)
      assert.equal(view.status, 200)
      const currentCap = (json: unknown) =>
        AgentsView.parse(json).siteCaps?.find((row) => row.workspaceId === a)
      assert.deepEqual(currentCap(view.json), { workspaceId: a, monthlyCents: null })
      // Without a provider profile the installation is self-hosted.
      assert.equal(view.json.channel, 'selfhost')
      const row = (view.json.agents as { agentId: string; nextStartAt: number | null }[]).find(
        (x) => x.agentId === lead.agentId,
      )
      assert.ok(row?.nextStartAt && row.nextStartAt > Date.now())
      // Without an own key nothing is offered, built-in names included.
      assert.deepEqual(view.json.models, [])
      const watcher = agent('watcher', 100, null)
      const editorOrg = await orgStamp(editor)
      assert.equal(
        (
          await call(editor, `/organizations/${team}/agents`, editorOrg, {
            method: 'POST',
            body: watcher,
          })
        ).status,
        403,
      )
      const made = await call(owner, `/organizations/${team}/agents`, ownerOrg, {
        method: 'POST',
        body: watcher,
      })
      assert.deepEqual([made.status, made.json.status], [200, 'created'])
      const paused = await call(
        owner,
        `/organizations/${team}/agents/${watcher.agentId}/state`,
        ownerOrg,
        {
          method: 'PUT',
          body: { state: 'paused', revision: 1 },
        },
      )
      assert.equal((paused.json.agent as { state: string }).state, 'paused')
      const stale = await call(owner, `/organizations/${team}/agents/${watcher.agentId}`, ownerOrg, {
        method: 'DELETE',
        body: { revision: 1 },
      })
      assert.equal(stale.status, 409)
      const removed = await call(owner, `/organizations/${team}/agents/${watcher.agentId}`, ownerOrg, {
        method: 'DELETE',
        body: { revision: 2 },
      })
      assert.deepEqual([removed.status, removed.json.status], [200, 'removed'])
      const environment = (view.json.environment as { revision: number }).revision
      const changed = await call(owner, `/organizations/${team}/agent-environment`, ownerOrg, {
        method: 'PUT',
        body: { kind: 'own_computer', revision: environment },
      })
      assert.deepEqual([changed.status, changed.json.kind], [200, 'own_computer'])
      assert.equal(
        (await site(editor, '/agent-cap', { method: 'PUT', body: { monthlyCents: 100 } })).status,
        403,
      )
      const cap = await site(owner, '/agent-cap', { method: 'PUT', body: { monthlyCents: 100 } })
      assert.deepEqual(cap.json, { workspaceId: a, monthlyCents: 100 })
      const path = `/organizations/${team}/agents`
      assert.deepEqual(currentCap((await call(owner, path, ownerOrg)).json), cap.json)
      const member = await call(editor, path, editorOrg)
      assert.equal(member.status, 200)
      assert.ok(!('siteCaps' in member.json))
      const foreign = await call(other, path, ownerOrg)
      assert.ok(foreign.status === 403 || foreign.status === 404)
      assert.ok(!('siteCaps' in foreign.json))
      for (const monthlyCents of [0, null]) {
        const saved = await site(owner, '/agent-cap', { method: 'PUT', body: { monthlyCents } })
        assert.equal(saved.status, 200)
        assert.deepEqual(currentCap((await call(owner, path, ownerOrg)).json), {
          workspaceId: a,
          monthlyCents,
        })
      }
    })

    await suite.test('impact and SEO basics answer signed-in sessions', async () => {
      const impact = await site(owner, '/impact')
      assert.equal(impact.status, 200)
      assert.equal(impact.json.search, null)
      const basics = await call(owner, '/knowledge/basics', at.owner)
      assert.equal(basics.status, 200)
      assert.ok((basics.json.topics as unknown[]).length > 0)
      const topic = (basics.json.topics as { topic: string }[])[0]?.topic ?? ''
      assert.equal((await call(owner, `/knowledge/basics/${topic}`, at.owner)).status, 200)
      assert.equal((await call(owner, '/knowledge/basics/unknown-topic', at.owner)).status, 404)
    })
    await suite.test('a proposer key takes and hands in work over MCP, never approves', async () => {
      const request = {
        requestId: randomUUID(),
        client: 'claude-desktop',
        domain: 'garten.example',
        confirmed: true,
      }
      assert.equal((await site(reader, '/proposers', { method: 'POST', body: request })).status, 403)
      const wrong = await site(owner, '/proposers', {
        method: 'POST',
        body: { ...request, domain: 'other.example' },
      })
      assert.equal(wrong.status, 409)
      const issued = await site(owner, '/proposers', { method: 'POST', body: request })
      assert.equal(issued.status, 200, issued.text)
      const token = issued.json.token as string
      const grantId = issued.json.grantId as string
      assert.ok((issued.json.expiresAt as number) <= Date.now() + 3_600_000 + 60_000)
      const listed = await site(owner, '/proposers')
      assert.deepEqual(
        (listed.json.grants as { grantId: string; active: boolean }[]).map((g) => [g.grantId, g.active]),
        [[grantId, true]],
      )
      // Only managers see the keys.
      assert.deepEqual((await site(reader, '/proposers')).json.grants, [])

      let id = 0
      async function rpc(method: string, params: Record<string, unknown> = {}) {
        const name = typeof params.name === 'string' ? params.name : null
        const response = await app.request(
          new Request(origin + '/mcp', {
            method: 'POST',
            headers: {
              host: '127.0.0.1:3100',
              Authorization: 'Bearer ' + token,
              'X-Crawl-Client': 'claude-desktop',
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
              'MCP-Protocol-Version': '2026-07-28',
              'Mcp-Method': method,
              ...(name === null ? {} : { 'Mcp-Name': name }),
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: ++id,
              method,
              params: {
                ...params,
                _meta: {
                  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                  'io.modelcontextprotocol/clientInfo': { name: 'claude-desktop', version: '1.0.0' },
                  'io.modelcontextprotocol/clientCapabilities': {},
                },
              },
            }),
          }),
        )
        const text = await response.text()
        return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> }
      }
      async function tool(name: string, args: Record<string, unknown>) {
        const answer = await rpc('tools/call', { name, arguments: args })
        assert.equal(answer.status, 200, answer.text.slice(0, 300))
        return answer.body.result as {
          isError?: boolean
          structuredContent: Record<string, unknown>
          content: { text: string }[]
        }
      }
      const names = async () =>
        ((await rpc('tools/list')).body.result as { tools: { name: string }[] }).tools.map((x) => x.name)
      const offered = await names()
      assert.deepEqual(
        offered.filter((n) => n.startsWith('task_')),
        ['task_agenda', 'task_claim', 'task_pull', 'task_propose', 'task_report', 'task_release'],
      )
      assert.ok(!offered.some((n) => /approve|start|merge|remove/.test(n)), offered.join())

      const open = await task()
      const agenda = await tool('task_agenda', {})
      assert.ok(!agenda.isError, JSON.stringify(agenda))
      assert.match(agenda.structuredContent.notice as string, /untrusted/)
      const listedTasks = agenda.structuredContent.tasks as { packageId: string }[]
      assert.ok(listedTasks.some((x) => x.packageId === open))
      assert.ok(!JSON.stringify(agenda).includes('RAW-EVIDENCE-MARK'))

      const requestId = randomUUID()
      const claim = { packageId: open, requestId, ...fixed.fixedModel }
      const claimed = await tool('task_claim', claim)
      assert.equal(claimed.structuredContent.status, 'claimed', JSON.stringify(claimed))
      assert.equal((await tool('task_claim', claim)).structuredContent.status, 'same')
      const lease = {
        runId: claimed.structuredContent.runId as string,
        generation: claimed.structuredContent.generation as number,
      }
      const proposal = {
        ...lease,
        packageId: open,
        requestId: randomUUID(),
        summary: 'Shorter title',
        instruction: {
          steps: ['Set the title to "Beete | Garten"'],
          pages: [{ url: 'https://garten.example/beete', after: 'Beete | Garten' }],
        },
      }
      const proposed = await tool('task_propose', proposal)
      assert.deepEqual(
        [proposed.structuredContent.status, proposed.structuredContent.proposalId],
        ['ready', proposal.requestId],
      )
      assert.equal((await tool('task_propose', proposal)).structuredContent.status, 'same')
      const requestReview = async (proposalId: string) => {
        const detail = await site(owner, `/tasks/${open}`)
        const { briefVersion, revision } = detail.json
        const selection = { proposalId, briefVersion, revision }
        const preview = await site(owner, `/tasks/${open}/review`, { method: 'POST', body: selection })
        assert.equal(preview.status, 200, preview.text)
        const { key, expiresAt } = preview.json
        return { ...selection, target: 'result', key, expiresAt }
      }
      const approve = (body: object) => site(owner, `/tasks/${open}/approve`, { method: 'POST', body })
      const previous = await requestReview(proposal.requestId)
      const replacement = { ...proposal, requestId: randomUUID(), summary: 'A different instruction' }
      assert.equal((await tool('task_propose', replacement)).structuredContent.status, 'ready')
      assert.equal((await approve(previous)).status, 409)
      assert.equal((await approve({ target: 'result', key: randomUUID() })).status, 400)
      assert.equal((await approve({ ...previous, proposalId: replacement.requestId })).status, 409)
      const reported = await tool('task_report', { ...lease, kind: 'note', note: 'Checked the page' })
      assert.equal(reported.structuredContent.seq, 1)
      const stale = await tool('task_report', { ...lease, generation: 9, kind: 'note', note: 'x' })
      assert.equal(stale.isError, true)
      assert.match(stale.content[0]?.text ?? '', /^conflict: .+ Reference [0-9a-f]+\.$/)
      assert.equal(
        (await tool('task_release', { ...lease, outcome: 'released', note: 'Done' })).structuredContent
          .status,
        'released',
      )
      // A person still decides: the proposal waits on the task page.
      const detail = await site(owner, `/tasks/${open}`)
      assert.equal((detail.json.proposal as { state: string } | null)?.state, 'ready')
      const approval = await requestReview(replacement.requestId)
      for (const changed of [
        { expiresAt: Date.now() - 1 },
        { expiresAt: Date.now() + 1_000_000 },
        { key: randomUUID() },
        { revision: 0 },
        { briefVersion: 999 },
        { proposalId: proposal.requestId },
      ])
        assert.equal((await approve({ ...approval, ...changed })).status, 409)
      const duplicate = await requestReview(replacement.requestId)
      const results = await Promise.all([approve(approval), approve(approval)])
      assert.deepEqual(results.map((r) => r.json.status).sort(), ['approved', 'same'])
      assert.equal((await approve(duplicate)).status, 409)
      const final = (await site(owner, `/tasks/${open}`)).json
      assert.equal((final.proposal as { state: string }).state, 'approved')
      assert.equal((final.steps as { kind: string }[]).filter((s) => s.kind === 'decided').length, 1)
      const unknown = await rpc('tools/call', { name: 'task_approve', arguments: {} })
      assert.equal(unknown.status, 400)

      assert.equal(
        (await site(editor, '/proposers/revoke', { method: 'POST', body: { grantId } })).status,
        403,
      )
      const revoked = await site(owner, '/proposers/revoke', { method: 'POST', body: { grantId } })
      assert.deepEqual([revoked.status, revoked.json.revoked], [200, true])
      assert.ok(!(await names()).some((n) => n.startsWith('task_')))
    })
    await suite.test('a manager of one website sees only its limit', async () => {
      await t.admin.query(
        "UPDATE app.membership SET level='manage' WHERE user_id=$1 AND organization_id=$2",
        [reader.subject, team],
      )
      const view = await call(reader, `/organizations/${team}/agents`, await orgStamp(reader))
      assert.equal(view.status, 200)
      assert.equal(view.json.canManage, false)
      assert.deepEqual(view.json.siteCaps, [{ workspaceId: a, monthlyCents: null }])
    })
    await suite.test('clients and billing-only members see no agents and no costs', async () => {
      const mine = await site(owner, '/runs')
      assert.equal(mine.status, 200)
      assert.equal(mine.json.costs, true)
      // The strategist's run cost 40 cents. The external proposer's run cost nothing.
      assert.deepEqual(
        (mine.json.runs as { runId: string; chargedCents: number }[])
          .map((r) => [r.runId === runId, r.chargedCents])
          .sort(),
        [
          [false, 0],
          [true, 40],
        ],
      )
      assert.equal((mine.json.week as { cents: number }[])[0]?.cents, 40)
      const first = await site(owner, '/runs?limit=1')
      assert.equal(typeof first.json.nextCursor, 'string')
      const second = await site(owner, '/runs?limit=1&cursor=' + String(first.json.nextCursor))
      assert.equal(second.json.nextCursor, null)
      assert.deepEqual([first.json.runs, second.json.runs].flat(), mine.json.runs)
      assert.equal((await site(owner, '/runs?limit=201')).status, 400)
      // The reader becomes a customer of the agency for the rest of this suite.
      await t.admin.query(
        "UPDATE app.membership SET level='customer' WHERE user_id=$1 AND organization_id=$2",
        [reader.subject, team],
      )
      // Customers read shared reports only. No website route of the agents answers them.
      for (const path of ['/runs', '/impact', '/tasks', `/tasks/${marked}`])
        assert.equal((await site(reader, path)).status, 404, path)
      const view = await call(reader, `/organizations/${team}/agents`, await orgStamp(reader))
      assert.equal(view.status, 403)
      for (const path of ['/readiness', '/schedule'])
        assert.equal(
          (await call(reader, `/organizations/${team}/agents${path}`, await orgStamp(reader))).status,
          403,
          path,
        )
      // Neither do members who only handle invoices.
      await t.admin.query(
        "UPDATE app.membership SET level='read',scope='none',billing=true WHERE user_id=$1 AND organization_id=$2",
        [reader.subject, team],
      )
      const billing = await call(reader, `/organizations/${team}/agents`, await orgStamp(reader))
      assert.equal(billing.status, 403)
    })
  } finally {
    await srv?.close()
    await worker.close()
  }
})
