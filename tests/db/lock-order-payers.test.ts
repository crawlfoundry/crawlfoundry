// lock_order_payers.sql: every command takes the locks of a purchase in the same order.
// Each case holds one lock of the payer. The command has to wait there and must not hold
// a lock yet that a purchase takes later, otherwise two of them wait for each other.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { StartQuote } from '@crawlfoundry/contracts/agents'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import {
  cancelOrder,
  discoveryRunner,
  keywordDiscoveryService,
  storeDocument,
  visibilityService,
} from '@crawlfoundry/core'
import { installationMeter, providerHub } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { agents, visibilityRuns } from '@crawlfoundry/database'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { simulatedSuppliers } from '../visibility-suppliers.ts'
import { admission, agent, org as asOwner } from './action-agent-fixture.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { briefSystem, click } from './company-brief-fixture.ts'
import { overview } from './keyword-discovery-fixture.ts'

type Row = readonly [text: string, id?: string]
const budget: Row = ["SELECT FROM billing.budget WHERE kind='installation' FOR UPDATE"]
const wallet = (org: string): Row => [
  'SELECT FROM billing.wallet WHERE organization_id=$1 FOR NO KEY UPDATE',
  org,
]
const website = (site: string): Row => ['SELECT FROM app.workspace WHERE id=$1 FOR UPDATE', site]
const agentRow = (id: string): Row => ['SELECT FROM app.agent WHERE id=$1 FOR UPDATE', id]
const installationBudget = `INSERT INTO billing.budget
  VALUES(gen_random_uuid(),'installation','local','jobs','parallel',100)`

async function waits<T>(url: string, first: Row, later: Row[], command: () => Promise<T>) {
  const purchase = new Client({ connectionString: url })
  const lock = ([text, id]: Row, end = '') => purchase.query(text + end, id ? [id] : [])
  let done: Promise<T> | undefined
  await purchase.connect()
  try {
    await purchase.query('BEGIN')
    assert.ok((await lock(first)).rowCount)
    done = command()
    // It may fail while the purchase is still busy. The return below reports that.
    done.catch(() => undefined)
    for (const end = Date.now() + 10_000; ; await sleep(10)) {
      const { rows } = await purchase.query<{ met: boolean }>(
        `SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted
           AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS met`,
      )
      if (rows[0]?.met) break
      assert.ok(Date.now() < end, 'The command never met the purchase')
    }
    for (const row of later) assert.ok((await lock(row, ' NOWAIT')).rowCount)
    await purchase.query('COMMIT')
    return await done
  } finally {
    await purchase.end()
    // A failed check must not leave a command behind for the next case.
    await done?.catch(() => undefined)
  }
}

const signal = new AbortController().signal
const wording = { brand: 'GartenHaus', market: 'DE', language: 'de' } as const
const answer = {
  response: 'GartenHaus',
  citations: [],
  sources: [],
  chargedCents: 1,
  actualUsd: '0.004',
}

await test('purchases and settlements wait for the payer without the website', async (suite) => {
  await using t = await setup()
  const { owner, org, a } = t.fixture
  const { app, admin, urls } = t
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  await admin.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  await admin.query(installationBudget)
  const payerFirst = <T>(command: () => Promise<T>, more: Row[] = []) =>
    waits(urls.migrate, wallet(org), [...more, website(a)], command)

  const ai = visibilityService(app, simulatedSuppliers().config)
  const call = (input: unknown) => ai.change(owner, a, VisibilityAction.parse(input), signal)
  const ask = async (text: string) => {
    const doc = await storeDocument(app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, ...wording, tracked: true },
    })
    return { prompt: doc.id, version: doc.version }
  }
  const consent = async (target: object) => {
    const quote = (await call({ action: 'quote', target }))?.quote
    assert.ok(quote?.affordable)
    return {
      ...target,
      approval: quote.approval,
      maximumCents: quote.totalMaximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true,
    }
  }
  const profile = async (prompt: string) => {
    const offers = (await call({ action: 'status', prompt }))?.offers
    const offer = offers?.find((o) => o.provider === 'openai')
    assert.ok(offer && offer.maximumCents > 0)
    return offer
  }

  await suite.test('one question by hand', async () => {
    const question = await ask('Wer baut Hochbeete?')
    const order = await consent({ action: 'run', ...question, provider: 'openai' })
    const offer = await profile(question.prompt)
    assert.ok(
      await payerFirst(() =>
        call({ ...order, request: order.approval.request, profile: offer.profile }),
      ),
    )
  })

  await suite.test('all questions by hand', async () => {
    const question = await ask('Welche Hochbeete halten lange?')
    const order = await consent({ action: 'run-batch', prompts: [question], providers: ['openai'] })
    const offer = await profile(question.prompt)
    assert.ok(
      await payerFirst(() =>
        call({ ...order, request: order.approval.request, profiles: [offer.profile] }),
      ),
    )
  })

  await suite.test('a question in the Explorer', async () => {
    const order = { text: 'Was kostet ein Hochbeet?', ...wording, providers: ['openai'] }
    const quote = (await call({ action: 'explorer-quote', ...order }))?.explorationQuote
    assert.ok(quote?.affordable)
    const reply = await payerFirst(() =>
      call({
        action: 'explorer-run',
        ...order,
        request: quote.approval.request,
        approval: quote.approval,
        profiles: quote.lines.map((l) => l.profile),
        maximumCents: quote.totalMaximumCents,
        priceVersion: quote.priceVersion,
        confirmed: true,
      }),
    )
    assert.equal(reply?.exploration?.state, 'completed')
  })

  // A planned question has nobody who could press again. The database does not repeat it.
  const planned = async (text: string) => {
    const question = await ask(text)
    const offer = await profile(question.prompt)
    const target = { action: 'schedule', ...question, provider: 'openai', previous: null }
    const order = await consent({ ...target, days: 7, runs: 1 })
    assert.ok(await call({ ...order, profile: offer.profile }))
    await admin.query('UPDATE data.visibility_plan SET next_at=1 WHERE prompt=$1', [question.prompt])
    return offer
  }
  const run = (id: string): Row => ['SELECT FROM data.visibility_run WHERE id=$1 FOR UPDATE', id]

  await suite.test('a planned question and its answer', async () => {
    const offer = await planned('Wer liefert Hochbeete?')
    const ticket = await payerFirst(() => app.entry((tx) => visibilityRuns.claim(tx, [offer])))
    assert.ok(ticket && typeof ticket !== 'string')
    const { id } = ticket
    const send = () => app.entry((tx) => visibilityRuns.markSent(tx, id, offer.profile))
    assert.equal(await payerFirst(send, [run(id)]), true)
    const finish = () => app.entry((tx) => visibilityRuns.finish(tx, id, offer.profile, answer))
    assert.equal(await payerFirst(finish, [run(id)]), true)
  })

  await suite.test('the late receipt of a planned question', async () => {
    const offer = await planned('Wer streicht Hochbeete?')
    const ticket = await app.entry((tx) => visibilityRuns.claim(tx, [offer]))
    assert.ok(ticket && typeof ticket !== 'string')
    const { id, profile } = ticket
    const lost = { issue: 'unavailable', confirmedUnbilled: false } as const
    assert.equal(await app.entry((tx) => visibilityRuns.markSent(tx, id, profile)), true)
    assert.equal(await app.entry((tx) => visibilityRuns.finish(tx, id, profile, lost)), true)
    const receipt = { status: 'completed', ...answer } as const
    const reconcile = () => app.entry((tx) => visibilityRuns.reconcile(tx, { site: a }, id, receipt))
    assert.equal(await payerFirst(reconcile, [run(id)]), true)
  })

  await suite.test('an interrupted planned question', async () => {
    const offer = await planned('Wer repariert Hochbeete?')
    const ticket = await app.entry((tx) => visibilityRuns.claim(tx, [offer]))
    assert.ok(ticket && typeof ticket !== 'string')
    await admin.query('UPDATE data.visibility_run SET started_at=1 WHERE id=$1', [ticket.id])
    assert.equal(await payerFirst(() => app.entry(visibilityRuns.recover), [run(ticket.id)]), 1)
  })

  await suite.test('a company text', async () => {
    const { briefs } = await briefSystem({ app, worker, admin, owner })
    const text = await payerFirst(() => briefs.write(owner, a, click(3)))
    assert.equal(text.status, 'ready')
  })

  await suite.test('an agent run', async () => {
    const lead = agent('strategist', 500)
    await asOwner(t, owner, (tx) => agents.configureAgent(tx, org, lead))
    const start = admission(lead, a, 100)
    assert.equal(await worker.process((tx) => agents.admitRun(tx, start)), 'admitted')
    const generation = await worker.process((tx) => agents.claimRun(tx, start.runId, Date.now()))
    assert.ok(generation)
    const lease = { runId: start.runId, generation }
    const settle = () =>
      worker.process((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, Date.now()),
      )
    assert.equal(await waits(urls.migrate, budget, [wallet(org)], settle), 'settled')
  })

  await suite.test('an agent run without a price', async () => {
    const lead = agent('watcher', 500)
    await asOwner(t, owner, (tx) => agents.configureAgent(tx, org, lead))
    const { runId, ...start } = admission(lead, a, 0, { priceVersion: null })
    assert.equal(await worker.process((tx) => agents.admitRun(tx, { runId, ...start })), 'admitted')
    const generation = await worker.process((tx) => agents.claimRun(tx, runId, Date.now()))
    assert.ok(generation)
    const outcome = { state: 'completed', chargedCents: 0 } as const
    const settle = () =>
      worker.process((tx) => agents.settleRun(tx, { runId, generation }, outcome, Date.now()))
    assert.equal(await waits(urls.migrate, website(a), [agentRow(lead.agentId)], settle), 'settled')
  })
})

// The website lock of the admission only exists outside the test profile.
await test('agent runs on an own key lock their payer, the website and then the agent', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack)
  const { admin, db, lead, a, org, urls } = t
  const { rows } = await admin.query('SELECT billing.test_profile() AS simulation')
  assert.deepEqual(rows, [{ simulation: false }])
  await admin.query(installationBudget)
  // A person approves the task. The scheduler would admit exactly this run.
  const approved = async (packageId: PackageId) => {
    const path = '/tasks/' + packageId + '/start'
    const { direct, maximumCents, agentId } = StartQuote.parse(await t.post(path, { quote: true }))
    assert.ok(direct)
    assert.equal(agentId, lead.agentId)
    const { proof, expiresAt } = direct
    await t.post(path, { key: randomUUID(), maximumCents, direct: { proof, expiresAt } })
    const wakes = await db.process((tx) => agents.openWakes(tx))
    const wake = wakes.find((w) => w.packageId === packageId)
    const price = await db.process((tx) => agents.agentPrice(tx, a))
    assert.ok(wake && price?.direct)
    return admission(lead, a, maximumCents, {
      packageId,
      wakeId: wake.wakeId,
      model: direct.model,
      briefVersion: wake.briefVersion,
      priceVersion: price.priceVersion,
    })
  }
  const admit = (start: agents.Admission) => db.process((tx) => agents.admitRun(tx, start))
  const settle = async ({ runId }: agents.Admission) => {
    const generation = await db.process((tx) => agents.claimRun(tx, runId, Date.now()))
    assert.ok(generation)
    const outcome = { state: 'completed', chargedCents: 0 } as const
    // The website is the last lock of a purchase. The agent has to stay free until then.
    return waits(urls.migrate, website(a), [agentRow(lead.agentId)], () =>
      db.process((tx) => agents.settleRun(tx, { runId, generation }, outcome, Date.now())),
    )
  }

  await suite.test('an admission meets a purchase for the same website', async () => {
    const start = await approved(t.packageId)
    assert.equal(await waits(urls.migrate, wallet(org), [website(a)], () => admit(start)), 'admitted')
    assert.equal(await settle(start), 'settled')
  })

  await suite.test('an admission meets the settlement of another run of the agent', async () => {
    const start = await approved(t.unrelated.packageId)
    // The settlement takes the budget of the installation first and then the agent.
    assert.equal(
      await waits(urls.migrate, budget, [agentRow(lead.agentId)], () => admit(start)),
      'admitted',
    )
    assert.equal(await settle(start), 'settled')
  })

  await suite.test('a planned start meets the settlement of the agent', async () => {
    const next = () => db.process((tx) => agents.nextStart(tx, lead.agentId, a, Date.now()))
    assert.ok(await waits(urls.migrate, website(a), [agentRow(lead.agentId)], next))
  })
})

await test('Cloud research locks its payer in the same order', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, owner, a, org, profile, cash, hosted, urls } = cloud
  await cash.query(installationBudget)
  const autocomplete = () => ({ direct: 'google-web' as const })
  const send = {
    dataforseo: (request: ProviderRequest) =>
      Promise.resolve(request.url.endsWith('/user_data') ? priceReply() : overview(request)),
    autocomplete: (request: ProviderRequest) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      return Promise.resolve(JSON.stringify([q, [q + ' test', q + ' 2026']]))
    },
  }
  const hub = providerHub(app, undefined, { hosted: { scope: profile, supplier: hosted } })
  const discovery = keywordDiscoveryService(app, {
    profile: () => hub.profile(),
    autocomplete,
    meter: installationMeter(app),
    channel: () => 'cloud',
    hosted: hub.hosted,
    send,
  })
  const collect = discoveryRunner(worker, {
    profile: () => hub.profile(),
    supplier: hub.supplier,
    autocomplete,
    meter: installationMeter(worker),
    send,
  })
  await discovery.create(owner, a, {
    seeds: ['Kaffeemaschine'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  for (let n = 0; n < 50 && (await collect.step()); n++);
  await cloud.sell(true)
  await cloud.agree()
  const quote = await discovery.quote(owner, a, 1, {
    kind: 'related',
    modes: ['related'],
    seeds: ['Kaffeemaschine'],
    limit: 10,
  })

  await suite.test('the confirmation waits without the website', async () => {
    await waits(urls.migrate, wallet(org), [website(a)], () =>
      discovery.confirm(owner, a, 1, randomUUID(), {
        id: quote.id,
        maximumCents: quote.maximumCents,
        priceVersion: quote.priceVersion,
        confirmed: true,
      }),
    )
    assert.deepEqual(await cloud.wallet(), { balance: 1000, reserved: quote.maximumCents })
  })

  await suite.test('the settlement waits for the installation without the wallet', async () => {
    await waits(urls.migrate, budget, [wallet(org)], () =>
      cancelOrder(app, owner, a, 'discovery', quote.id),
    )
    assert.deepEqual(await cloud.wallet(), { balance: 1000, reserved: 0 })
  })
})
