import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { connectTestClient, connectTestCloud, policy } from '@crawlfoundry/core'
import {
  connectAgents,
  platformModels,
  platformPrice,
  type ModelGateway,
} from '@crawlfoundry/core/agent-loop'
import { agentRelay } from '@crawlfoundry/core/connect-agent'
import { StartAccepted } from '@crawlfoundry/core/tasks'
import type { AgentModelCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AgentReadiness, AgentSchedule, StartQuote } from '@crawlfoundry/contracts/agents'
import { StopResult } from '@crawlfoundry/contracts/task-work'
import { CompanyAnalysis, CompanyOverview } from '@crawlfoundry/contracts/company'
import { Challenge, RelayRequest } from '@crawlfoundry/contracts/connect'
import { openDatabase } from '@crawlfoundry/database'
import { agentWorker, knowledgePort } from '@crawlfoundry/worker/agent'
import type { ChatOutcome, ChatRequest } from '../../packages/core/src/providers/agent-models.ts'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login } from '../client.ts'
import { featureClient, ok } from '../features.ts'

// Two disposable installations, one simulated relay and a scripted model. No
// network beyond 127.0.0.1, no provider key and no paid call.

async function organization(site: Local, person = 'owner') {
  const cookie = await login(site, person)
  const root = site.origin + '/api/v1/'
  return async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const data = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
    const org = data.directory?.organizations.find((o) => o.organizationId === site.fixture.org)
    return fetch(root + 'organizations/' + site.fixture.org + '/' + path, {
      method,
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': org?.accessRevision ?? 'missing',
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  }
}

// A loopback line between both installations that can lose answers or fail.
async function line(origin: string) {
  const state = { offline: false, lose: new Set<string>() }
  const proxy = createServer((req, res) => {
    void (async () => {
      let body = ''
      for await (const part of req) body += String(part)
      const { call } = RelayRequest.parse((JSON.parse(body) as { request: unknown }).request)
      if (state.offline) return void res.destroy()
      const upstream = await fetch(origin + '/api/v1/connect-test', {
        method: 'POST',
        headers: { authorization: req.headers.authorization ?? '', 'content-type': 'application/json' },
        body,
      })
      const content = await upstream.text()
      // The relay has committed. Only its answer never arrives.
      if (upstream.ok && state.lose.delete(call.action)) return void res.destroy()
      res.writeHead(upstream.status, { 'content-type': 'application/json' })
      res.end(content)
    })().catch(() => res.destroy())
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  return {
    state,
    origin: 'http://127.0.0.1:' + address.port,
    [Symbol.asyncDispose]: async () => {
      const closed = once(proxy, 'close')
      proxy.close()
      proxy.closeAllConnections()
      await closed
    },
  }
}

type Run = {
  id: string
  state: string
  failure: string | null
  charged_cents: number | null
  maximum_cents: number
}

await test('an agent run through Connect reserves once, pays its proven cost and never repeats a call', async (suite) => {
  const requests: ChatRequest[] = []
  let answer: (request: ChatRequest) => Promise<ChatOutcome> | ChatOutcome = () =>
    assert.fail('Unexpected model call')
  const say = (text: string, calls: [string, object][] = [], costUsd = '0.02'): ChatOutcome => ({
    ok: true,
    text,
    toolCalls: calls.map(([name, input], i) => ({
      id: `c${i}`,
      name,
      arguments: JSON.stringify(input),
    })),
    usage: { inputTokens: 100, outputTokens: 20, costUsd },
  })
  // What the relay sells: its built-in price and, once it has one, its list.
  let builtIn = platformPrice
  let sold: AgentModelCatalog | null = null
  const models: ModelGateway = {
    simulated: true,
    available: () => [],
    open: ({ model, price }) =>
      platformModels.some((m) => m.model === model)
        ? {
            eurPerUsd: '1.1',
            price: price ?? builtIn(model)!,
            client: {
              async chat(request, authorize) {
                if (!(await authorize())) return { ok: false, confirmedUnbilled: true }
                requests.push(request)
                return answer(request)
              },
            },
          }
        : null,
  }
  const relay = connectTestCloud(
    () => assert.fail('No market data'),
    agentRelay(models, () => Promise.resolve(sold)),
  )
  await using cloud = await local({ worker: false, connectTest: relay })
  await using link = await line(cloud.origin)
  const peer = connectTestClient(link.origin, relay.publicKey)
  await using site = await local({ worker: false, connectTest: peer })
  await using stack = new AsyncDisposableStack()
  const client = async (url: string) => {
    const db = new Client({ connectionString: url })
    await db.connect()
    stack.defer(() => db.end())
    return db
  }
  const cash = await client(cloud.urls.migrate)
  const db = await client(site.urls.migrate)
  const errors: Error[] = []
  const worker = await openDatabase({
    url: site.urls.worker,
    role: 'worker',
    epoch: site.epoch,
    policy,
    onError: (e) => errors.push(e),
  })
  stack.defer(() => worker.close())
  const serve = () =>
    agentWorker(
      worker,
      {
        // This installation holds no key of its own.
        models: { available: () => [], open: () => null },
        meter: {
          reserve: () => assert.fail('No own model call'),
          record: () => assert.fail('No own model call'),
          settle: () => assert.fail('No own model call'),
        },
        knowledge: knowledgePort(),
        channelOf: () => undefined,
        keyReady: () => false,
        connect: connectAgents(peer, { pause: 30 }),
      },
      { every: 150 },
    )

  const operator = await organization(site)
  const buyer = await organization(cloud)
  const user = await featureClient(site, 'owner')
  const readiness = async () => AgentReadiness.parse(await ok(await operator('agents/readiness')))
  const wallet = async () =>
    (
      await cash.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [cloud.fixture.org],
      )
    ).rows[0]!
  const fund = (cents: number) =>
    cash.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
      cloud.fixture.org,
      cents,
    ])
  const sale = async (run: Run) =>
    (
      await cash.query<{ state: string; charged: number; maximum: number; reserves: number }>(
        `SELECT s.state,s.charged,s.maximum,(SELECT count(*)::int FROM billing.ledger_event e
          WHERE e.source='connect' AND e.source_id=s.id AND e.kind='reserve') AS reserves
         FROM billing.connect_sale s WHERE s.operation_id=$1`,
        [run.id],
      )
    ).rows
  async function task() {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4) RETURNING id`,
      [site.fixture.a, site.fixture.owner.subject, randomUUID(), Date.now() - 86_400_000],
    )
    const path = 'tasks/' + rows[0]!.id
    await ok(await user.call(path + '/instructions', { key: randomUUID(), text: 'Shorten the title.' }))
    return path
  }
  async function offer(path: string, person = user) {
    const quote = StartQuote.parse(await ok(await person.call(path + '/start', { quote: true })))
    assert.ok(quote.connect && !quote.direct)
    const { proof, expiresAt } = quote.connect
    return {
      quote,
      terms: { key: randomUUID(), maximumCents: quote.maximumCents, connect: { proof, expiresAt } },
    }
  }
  async function start() {
    const path = await task()
    const { terms } = await offer(path)
    const { wakeId } = StartAccepted.parse(await ok(await user.call(path + '/start', terms)))
    assert.ok(wakeId)
    return wakeId
  }
  async function until(wake: string, done: (run: Run) => boolean) {
    const end = Date.now() + 30_000
    let last: Run | undefined
    while (Date.now() < end) {
      const { rows } = await db.query<Run>(
        'SELECT id,state,failure,charged_cents,maximum_cents FROM jobs.agent_run WHERE wake_id=$1',
        [wake],
      )
      last = rows[0]
      if (last && done(last)) return last
      await delay(40)
    }
    assert.fail('Run did not finish: ' + JSON.stringify(last))
  }
  const settled = (run: Run) => run.charged_cents !== null

  await db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  const model = {
    policy: 'fixed',
    fixedModel: { provider: 'crawlfoundry', model: platformModels[0].model },
  }
  const agentId = randomUUID()
  const lead = {
    agentId,
    workspaceId: null,
    type: 'strategist',
    name: null,
    instructions: '',
    workTypes: [],
    pace: 'daily',
    state: 'active',
    budgetCents: 100_000,
    model,
  }
  await ok(await operator('agents', lead))

  await suite.test('names the missing step before anything is bought', async () => {
    const first = await readiness()
    assert.equal(first.source.kind, 'own_key')
    assert.equal(first.source.recommended, 'connect')
    assert.equal(first.source.canChange, true)
    assert.deepEqual(first.place.blockedBy, ['service_never'])
    assert.deepEqual(first.source.options, [
      { kind: 'connect', ready: false, blockedBy: ['not_paired'] },
      { kind: 'own_key', ready: false, blockedBy: ['key_missing'] },
    ])
    const reader = await organization(site, 'reader')
    await expectProblem(await reader('agents/source', { kind: 'connect', revision: 0 }, 'PUT'), 403)
    await expectProblem(await operator('agents/source', { kind: 'cloud', revision: 0 }, 'PUT'), 400)
    const chosen = AgentReadiness.parse(
      await ok(await operator('agents/source', { kind: 'connect', revision: 0 }, 'PUT')),
    )
    assert.deepEqual([chosen.source.kind, chosen.source.revision], ['connect', 1])
    await expectProblem(await operator('agents/source', { kind: 'own_key', revision: 0 }, 'PUT'), 409)
    // Selected, but not paired. Nothing falls back to a key or a wallet.
    await expectProblem(await user.call((await task()) + '/start', { quote: true }), 409)
  })

  const challenge = Challenge.parse(await ok(await operator('connect', { action: 'begin' })))
  const consent = { confirmed: true, terms: { ...challenge, dailyLimit: 500 } }
  await ok(await buyer('connect', { ...consent, action: 'approve' }))
  await ok(await operator('connect', { ...consent, action: 'activate' }))
  await fund(1000)
  let stop = await serve()
  stack.defer(() => stop())

  await suite.test(
    'one run is one reservation and one rounded charge, also after a lost answer',
    async () => {
      for (let i = 0; i < 100 && !(await readiness()).ready; i++) await delay(50)
      const now = await readiness()
      assert.ok(now.ready && now.place.lastSeenAt)
      assert.equal(now.place.state, 'running')

      let turn = 0
      answer = async () => {
        turn++
        const { reserved } = await wallet()
        // The whole maximum is held from the first call to the last.
        assert.equal(reserved, 500)
        if (turn === 1) return say('', [['seo_knowledge', { action: 'topics' }]])
        if (turn === 2) {
          link.state.lose.add('agent-turn')
          return say('', [['seo_knowledge', { action: 'topics' }]])
        }
        return say('The title is short enough now.')
      }
      const path = await task()
      const { quote, terms } = await offer(path)
      assert.equal(quote.maximumCents, 500)
      assert.equal(quote.connect?.markupPercent, 40)
      assert.equal(quote.plannedAt, null)
      await expectProblem(await user.call(path + '/start', { ...terms, maximumCents: 499 }), 409)
      const forged = { ...terms.connect, proof: '0'.repeat(64) }
      await expectProblem(await user.call(path + '/start', { ...terms, connect: forged }), 409)
      // Without the approval of this exact offer no other source takes over.
      await expectProblem(await user.call(path + '/start', { key: randomUUID(), maximumCents: 5 }), 409)
      const accepted = StartAccepted.parse(await ok(await user.call(path + '/start', terms)))
      assert.equal(StartAccepted.parse(await ok(await user.call(path + '/start', terms))).status, 'same')
      const run = await until(accepted.wakeId!, settled)
      // 3 calls of 0.02 USD at 1.1 with 40 percent: 9.24, rounded up once.
      assert.deepEqual([run.state, run.failure, run.charged_cents], ['completed', null, 10])
      assert.equal(requests.length, 3)
      assert.deepEqual(await sale(run), [{ state: 'completed', charged: 10, maximum: 500, reserves: 1 }])
      assert.deepEqual(await wallet(), { balance: 990, reserved: 0 })
      const own = await db.query(
        `SELECT (SELECT count(*)::int FROM billing.ledger_event WHERE source='agent') AS postings,
        (SELECT count(*)::int FROM billing.agent_hold WHERE NOT settled) AS holds,
        (SELECT count(*)::int FROM app.provider_usage) AS calls`,
      )
      assert.deepEqual(own.rows, [{ postings: 0, holds: 0, calls: 0 }])
      // The relay wrote the system prompt and the tools. It keeps no text.
      assert.equal(requests[0]?.messages[0]?.role, 'system')
      assert.ok(requests[0].tools.some((t) => t.name === 'seo_knowledge'))
      const kept = await cash.query('SELECT FROM billing.connect_agent_call WHERE reply IS NOT NULL')
      assert.equal(kept.rowCount, 0)
    },
  )

  await suite.test('a stop during a call pays that call and nothing more', async () => {
    requests.length = 0
    const { balance } = await wallet()
    const reached = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    answer = async () => {
      reached.resolve()
      await release.promise
      return say('', [['seo_knowledge', { action: 'topics' }]])
    }
    const wake = await start()
    await reached.promise
    const view = (await (await operator('agents')).json()) as { agents: { revision: number }[] }
    const { revision } = view.agents[0]!
    await ok(await operator(`agents/${agentId}/state`, { state: 'paused', revision }, 'PUT'))
    release.resolve()
    const run = await until(wake, settled)
    assert.equal(run.state, 'cancelled')
    assert.equal(run.charged_cents, 4)
    assert.equal(requests.length, 1)
    assert.deepEqual(await sale(run), [{ state: 'completed', charged: 4, maximum: 490, reserves: 1 }])
    assert.deepEqual(await wallet(), { balance: balance - 4, reserved: 0 })
    await ok(
      await operator(`agents/${agentId}/state`, { state: 'active', revision: revision + 1 }, 'PUT'),
    )
  })

  await suite.test('a run pays the price it was ordered at or does not start', async () => {
    requests.length = 0
    const { balance } = await wallet()
    // The relay raised its built-in price. The buyer still knows the old one.
    builtIn = (model) => ({ ...platformPrice(model)!, inputUsdPer1M: '500', outputUsdPer1M: '2500' })
    const refused = await until(await start(), settled)
    assert.deepEqual(
      [refused.state, refused.failure, refused.charged_cents],
      ['failed', 'connect_refused', 0],
    )
    assert.equal(requests.length, 0)
    assert.deepEqual(await wallet(), { balance, reserved: 0 })
    // A list that changed moments ago still sells the ordered price, for the whole run.
    sold = {
      version: 1,
      fetchedAt: Date.now(),
      models: [],
      retired: [],
      held: [],
      earlier: platformModels.map((m) => ({
        price: platformPrice(m.model)!,
        until: Date.now() + 3_600_000,
      })),
    }
    answer = () => ({
      ok: true,
      text: 'Checked.',
      toolCalls: [],
      usage: { inputTokens: 100, outputTokens: 20, costUsd: null },
    })
    const run = await until(await start(), settled)
    // At the new price this answer would cost sixteen cents.
    assert.deepEqual([run.state, run.charged_cents], ['completed', 1])
    assert.deepEqual(await wallet(), { balance: balance - 1, reserved: 0 })
    builtIn = platformPrice
    sold = null
  })

  await suite.test('an empty balance ends the run before any model call', async () => {
    requests.length = 0
    const { balance } = await wallet()
    await fund(0)
    const run = await until(await start(), settled)
    assert.deepEqual([run.state, run.failure, run.charged_cents], ['failed', 'connect_denied', 0])
    assert.equal(requests.length, 0)
    const [denied] = await sale(run)
    assert.deepEqual([denied?.state, denied?.charged, denied?.reserves], ['denied', 0, 0])
    assert.deepEqual(await wallet(), { balance: 0, reserved: 0 })
    await fund(balance)
  })

  await suite.test('a person never starts a run above their own allowance', async () => {
    requests.length = 0
    const { org, editor } = site.fixture
    const held = await wallet()
    const person = await featureClient(site, 'editor')
    const allow = (cents: number) =>
      db.query(
        "UPDATE billing.budget SET maximum=$3 WHERE kind='member' AND subject=billing.member_subject($1,$2)",
        [org, editor.subject, cents],
      )
    const path = await task()
    await allow(0)
    await expectProblem(await person.call(path + '/start', { quote: true }), 403, 'spending_limit')
    // One euro is the most this person is offered, although a run may take more.
    await allow(100)
    assert.equal((await offer(path, person)).quote.maximumCents, 100)
    const { maximumCents } = (await offer(path)).quote
    assert.ok(maximumCents > 400)
    // An approval from before the limit does not start above it.
    await allow(2147483647)
    const { terms } = await offer(path, person)
    assert.equal(terms.maximumCents, maximumCents)
    await allow(100)
    await expectProblem(await person.call(path + '/start', terms), 403, 'spending_limit')
    // The limit also holds between the click and the admission of the run.
    await allow(2147483647)
    await stop()
    const { wakeId } = StartAccepted.parse(await ok(await person.call(path + '/start', terms)))
    await allow(100)
    stop = await serve()
    await delay(1500)
    const runs = await db.query('SELECT FROM jobs.agent_run WHERE wake_id=$1', [wakeId])
    assert.equal(runs.rowCount, 0)
    assert.equal(requests.length, 0)
    assert.deepEqual(await wallet(), held)
    const used = await db.query<{ used: string }>('SELECT used FROM billing.member_state($1,$2,$3)', [
      org,
      editor.subject,
      Date.now(),
    ])
    assert.equal(Number(used.rows[0]?.used), 0)
    await db.query("UPDATE jobs.task_wake SET state='cancelled',finished_at=$2 WHERE id=$1", [
      wakeId,
      Date.now(),
    ])
    await allow(2147483647)
  })

  await suite.test('an unconfirmed model cost stays with the operator', async () => {
    requests.length = 0
    const { balance } = await wallet()
    answer = () => ({ ok: true, text: 'No usage', toolCalls: [], usage: null })
    const run = await until(await start(), settled)
    assert.deepEqual([run.state, run.failure, run.charged_cents], ['failed', 'model_unavailable', 0])
    assert.equal(requests.length, 1)
    assert.deepEqual(await wallet(), { balance, reserved: 0 })
  })

  await suite.test('an outage holds the run until the receipt settles it once', async () => {
    requests.length = 0
    const { balance } = await wallet()
    answer = () => {
      link.state.offline = true
      return say('', [['seo_knowledge', { action: 'topics' }]])
    }
    const wake = await start()
    const held = await until(wake, (run) => run.failure === 'acceptance_unknown')
    assert.equal(held.charged_cents, null)
    assert.equal((await wallet()).reserved > 0, true)
    // A forgotten order ends at the relay by itself, without the buyer.
    await cash.query('ALTER TABLE billing.connect_agent DISABLE TRIGGER fixed_connect_agent')
    await cash.query('UPDATE billing.connect_agent SET closes_at=1')
    await cash.query('ALTER TABLE billing.connect_agent ENABLE TRIGGER fixed_connect_agent')
    const service = await openDatabase({ url: cloud.urls.app, role: 'app', epoch: cloud.epoch, policy })
    await relay.cleanup(service).finally(() => service.close())
    assert.deepEqual(await wallet(), { balance: balance - 4, reserved: 0 })
    link.state.offline = false
    const run = await until(wake, settled)
    assert.deepEqual([run.state, run.failure, run.charged_cents], ['failed', 'connect_recovered', 4])
    assert.equal(requests.length, 1)
    assert.equal((await sale(run)).length, 1)
    assert.deepEqual(await wallet(), { balance: balance - 4, reserved: 0 })
  })

  await suite.test(
    'a confirmed schedule starts one run per time, stops and names its limits',
    async () => {
      const schedule = async () => AgentSchedule.parse(await ok(await operator('agents/schedule')))
      const set = (body: object) => operator('agents/schedule', body, 'PUT')
      const planned = async (n: number) => {
        const end = Date.now() + 30_000
        for (;;) {
          const { rows } = await db.query<{ id: string; package_id: string }>(
            "SELECT id,package_id FROM jobs.task_wake WHERE reason='schedule' ORDER BY requested_at",
          )
          if (rows.length >= n || Date.now() > end) return rows
          await delay(40)
        }
      }
      // As if the installation had been off since then.
      const missed = (days: number) =>
        db.query('UPDATE jobs.agent_start SET slot=slot-$1::bigint', [days * 86_400_000])
      const here = (view: AgentSchedule) => view.starts.find((s) => s.workspaceId === site.fixture.a)!
      requests.length = 0
      answer = () => say('Checked.')
      const before = await schedule()
      assert.deepEqual(
        [before.active, before.canConfirm, before.blockedBy, before.source, before.monthCents],
        [false, true, null, 'connect', 100_000],
      )
      const reader = await organization(site, 'reader')
      const terms = { active: true, revision: 0, stamp: before.stamp }
      await expectProblem(await reader('agents/schedule', terms, 'PUT'), 403)
      await expectProblem(await set({ ...terms, stamp: '0'.repeat(64) }), 409)
      await delay(400)
      assert.equal((await planned(0)).length, 0)

      await ok(await set(terms))
      const [first] = await planned(1)
      const run = await until(first!.id, settled)
      assert.deepEqual([run.state, run.charged_cents], ['completed', 4])
      assert.deepEqual((await sale(run))[0]?.reserves, 1)
      await delay(600)
      assert.equal((await planned(1)).length, 1)
      const after = here(await schedule())
      assert.deepEqual(
        [after.last?.outcome, after.last?.runId, after.blockedBy],
        ['started', run.id, null],
      )
      assert.ok(after.nextStartAt! > Date.now())

      // Three weeks of missed times are one start. A person can stop it.
      const reached = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      answer = async () => {
        reached.resolve()
        await release.promise
        return say('', [['seo_knowledge', { action: 'topics' }]])
      }
      await missed(21)
      const second = (await planned(2))[1]!
      await reached.promise
      const stopping = await ok(await user.call(`tasks/${second.package_id}/stop`, {}))
      assert.equal(StopResult.parse(stopping).status, 'stopping')
      release.resolve()
      const stopped = await until(second.id, settled)
      assert.deepEqual([stopped.state, stopped.charged_cents], ['cancelled', 4])
      await delay(600)
      assert.equal((await planned(2)).length, 2)
      assert.equal(
        StopResult.parse(await ok(await user.call(`tasks/${second.package_id}/stop`, {}))).status,
        'idle',
      )

      // A faster pace than confirmed waits for a person. The old one goes on.
      const { agents } = (await (await operator('agents')).json()) as { agents: { revision: number }[] }
      let { revision } = agents[0]!
      const pace = async (value: string) =>
        ok(await operator('agents/' + agentId, { ...lead, pace: value, revision: revision++ }, 'PATCH'))
      await pace('twice_daily')
      await missed(1)
      const changed = here(await schedule())
      assert.deepEqual([changed.blockedBy, changed.nextStartAt], ['changed', null])
      await delay(400)
      assert.equal((await planned(2)).length, 2)
      await pace('weekly')

      const { balance } = await wallet()
      await fund(0)
      await task()
      await missed(14)
      const denied = await until((await planned(3))[2]!.id, settled)
      assert.deepEqual([denied.failure, denied.charged_cents], ['connect_denied', 0])
      assert.equal(here(await schedule()).last?.outcome, 'balance')
      await fund(balance)

      await ok(await set({ active: false, revision: 1 }))
      const off = await schedule()
      assert.deepEqual([off.active, off.starts, off.revision], [false, [], 2])
      await missed(14)
      await delay(400)
      assert.equal((await planned(3)).length, 3)
    },
  )

  await suite.test('a company analysis delivers its proposal through Connect', async () => {
    requests.length = 0
    const { packageId } = CompanyAnalysis.parse(await ok(await user.call('company/analysis', {})))
    const question = { field: 'audience', text: 'Who buys most often?' }
    answer = () => say('', [['propose_company_profile', { statements: [], questions: [question] }]])
    const path = 'tasks/' + packageId
    const { terms } = await offer(path)
    const { wakeId } = StartAccepted.parse(await ok(await user.call(path + '/start', terms)))
    const run = await until(wakeId!, settled)
    // The relay offers the tools the task needs, so the first answer finishes it.
    const offered = requests[0]?.tools.map((t) => t.name) ?? []
    for (const name of ['company_profile', 'site_pages', 'propose_company_profile'])
      assert.ok(offered.includes(name), name)
    assert.deepEqual([run.state, run.charged_cents, requests.length], ['completed', 4, 1])
    const { proposal } = CompanyOverview.parse(await ok(await user.call('company')))
    assert.deepEqual(proposal?.body.questions, [question])
  })

  await suite.test('changing the source ends open starts and never happens by itself', async () => {
    await stop()
    stop = () => Promise.resolve()
    assert.deepEqual((await readiness()).place.blockedBy, ['service_silent'])
    const wake = await start()
    const changed = AgentReadiness.parse(
      await ok(await operator('agents/source', { kind: 'own_key', revision: 1 }, 'PUT')),
    )
    assert.deepEqual([changed.source.kind, changed.source.revision], ['own_key', 2])
    const open = await db.query('SELECT state FROM jobs.task_wake WHERE id=$1', [wake])
    assert.deepEqual(open.rows, [{ state: 'cancelled' }])
  })

  await suite.test('there is no live path', () => {
    assert.throws(() => connectAgents({ ...peer, simulated: false }), /not released/)
    assert.throws(() => agentRelay({ available: () => [], open: () => null }), /not released/)
  })
  assert.deepEqual(errors, [])
})
