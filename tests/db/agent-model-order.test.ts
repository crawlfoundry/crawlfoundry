import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Client } from 'pg'
import { PackageId } from '@crawlfoundry/contracts/access'
import type { AgentModelCatalog, AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import { policy } from '@crawlfoundry/core'
import { usedRequestUsd } from '@crawlfoundry/core/agent-model-catalog'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { operatorCents, runAgent, schedulePass, type ModelGateway } from '@crawlfoundry/core/agent-loop'
import { startPass } from '@crawlfoundry/core/agent-starts'
import { startTask } from '@crawlfoundry/core/tasks'
import { agentModels, agents, openDatabase } from '@crawlfoundry/database'
import { seed } from '@crawlfoundry/database/testing'
import {
  agentMeter,
  pricing,
  runStore,
  schedulerStore,
  startStore,
} from '../../apps/worker/src/agent/store.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { agent } from './action-agent-fixture.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData

await test('a person approves one model at one price and the run is settled at exactly that price', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch } = await pg.live()
  const { a, org, owner, other } = await seed(urls.migrate, epoch)
  await using stack = new AsyncDisposableStack()
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  stack.defer(() => admin.end())
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  const db = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  stack.defer(() => app.close())
  stack.defer(() => db.close())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const account = { grantId: randomUUID(), version: 1 }
  // The older model setting names none of the listed models.
  await admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at,tested_at,test_outcome)
     VALUES('openrouter','{"models":["older/model"],"eurPerUsd":"1","monthlyLimitCents":10000}','simulation-only',1,$1,1,2,'ok')`,
    [account.grantId],
  )
  await admin.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','lifetime',2000)", [
    randomUUID(),
    org,
  ])
  const lead = { ...agent('strategist', 2000, a), model: { policy: 'auto' as const } }
  assert.equal((await app.write(owner, (tx) => agents.configureAgent(tx, org, lead))).status, 'created')

  let list = buildCatalog(data, [], null, Date.now())!.catalog
  const store = async (next: AgentModelCatalog, expected: number | null) => {
    assert.equal(await db.process((tx) => agentModels.save(tx, next, expected)), true)
    list = next
  }
  // A legacy empty catalog cannot supply a model.
  const first = { ...list, models: [], retired: [], fetchedAt: 1 }
  assert.equal(await db.process((tx) => agentModels.save(tx, first, null)), true)
  assert.equal(await app.read(owner, (tx) => agentModels.view(tx, org)), null)
  assert.equal(await db.process((tx) => agentModels.runDesk(tx, a, null)), null)
  await store(list, 1)
  // Doubles the price of one model, or marks it as held back.
  const change = (model: string, held: boolean) => {
    const twice = (usd: string) => String(Number(usd) * 2)
    const { price } = list.models.find((m) => m.model === model)!
    const dearer: AgentModelPrice = {
      ...{ ...price, inputUsdPer1M: twice(price.inputUsdPer1M) },
      outputUsdPer1M: twice(price.outputUsdPer1M),
    }
    const models = list.models.map((m) => (m.model === model ? { ...m, price: dearer } : m))
    const waiting = held ? [{ model, price, since: list.fetchedAt }] : []
    return store({ ...list, models, held: waiting, fetchedAt: list.fetchedAt + 1 }, list.fetchedAt)
  }

  const opened: AgentModelPrice[] = []
  const tokens = { inputTokens: 1000, outputTokens: 4000 }
  const models: ModelGateway = {
    available: () => [],
    eurPerUsd: () => '1',
    open(choice) {
      assert.ok(choice.price)
      opened.push(choice.price)
      return {
        ...{ account, eurPerUsd: '1', price: choice.price },
        client: {
          async chat(request, authorize) {
            assert.equal(request.model, choice.model)
            assert.ok(await authorize())
            // No reported cost, so the kept price decides.
            return { ok: true, text: 'Done', toolCalls: [], usage: { ...tokens, costUsd: null } }
          },
        },
      }
    },
  }
  const prices = pricing(db, () => 'selfhost')
  const create = async () => {
    const id = PackageId.parse(randomUUID())
    await admin.query(
      'INSERT INTO data.work_package(id,workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4,$5)',
      [id, a, owner.subject, randomUUID(), Date.now()],
    )
    return id
  }
  const quote = async (task: PackageId) => {
    const offer = await startTask(app, owner, a, task, { quote: true })
    assert.ok('direct' in offer && offer.direct)
    assert.equal(offer.maximumCents, 500)
    const { proof, expiresAt, model } = offer.direct
    const terms = { maximumCents: offer.maximumCents, key: randomUUID(), direct: { proof, expiresAt } }
    await assert.rejects(startTask(app, owner, a, task, { ...terms, maximumCents: 501 }), {
      code: 'conflict',
    })
    return { model, accept: () => startTask(app, owner, a, task, terms) }
  }
  const schedule = () =>
    schedulePass({
      ...{ store: schedulerStore(db, prices.price), models, knowledgeVersion: '1', clock: Date.now },
    })
  const run = (runId: Parameters<typeof runAgent>[0]) =>
    runAgent(runId, {
      ...{
        store: runStore(db),
        models,
        channel: prices.channel,
        meter: agentMeter(db),
        clock: Date.now,
      },
    })

  // A price that rose between the offer and the click needs a new approval.
  const task = await create()
  await assert.rejects(startTask(app, other, a, task, { quote: true }), { code: 'not_found' })
  const stale = await quote(task)
  assert.notEqual(stale.model, 'older/model')
  await change(stale.model, false)
  await assert.rejects(stale.accept(), { code: 'conflict' })

  // A new order needs no visibility model, even in the funding profile.
  await admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{models}','[]') WHERE kind='openrouter'",
  )
  const offer = await quote(task)
  const agreed = list.models.find((m) => m.model === offer.model)!.price
  const accepted = await offer.accept()
  assert.ok('status' in accepted && accepted.status === 'requested')
  const admitted = (await schedule()).find((r) => r.outcome === 'admitted')
  assert.ok(admitted)
  // After the order the list changes again. The run does not notice.
  await change(offer.model, true)
  const done = await run(admitted.runId)
  assert.ok(done.status === 'settled', JSON.stringify(done))
  assert.deepEqual(opened, [agreed])
  assert.ok(done.chargedCents > 1)
  assert.equal(done.chargedCents, operatorCents(usedRequestUsd(agreed, tokens), '1') * done.rounds)
  const kept = await admin.query<{ proof: { price: AgentModelPrice } }>(
    'SELECT proof FROM jobs.agent_run_price WHERE run_id=$1',
    [admitted.runId],
  )
  assert.deepEqual(kept.rows[0]?.proof.price, agreed)

  // A confirmed schedule orders at the price of its planned time, like a click.
  const plan = await app.read(owner, (tx) => agents.scheduleView(tx, org))
  assert.equal(
    await app.write(owner, (tx) =>
      agents.setSchedule(tx, org, { active: true, revision: 0, stamp: plan.stamp }),
    ),
    'changed',
  )
  const planned = () =>
    startPass({ ...{ store: startStore(db), own: false, clock: Date.now }, eurPerUsd: () => '1' })
  const due = () => admin.query('UPDATE jobs.agent_start SET slot=slot-604800000')
  await create()
  assert.deepEqual(await planned(), ['started'])
  const approved = await admin.query<{ proof: { price: AgentModelPrice } }>(
    "SELECT d.terms->'price' AS proof FROM billing.agent_direct d JOIN jobs.task_wake k ON k.id=d.wake_id WHERE k.reason='schedule'",
  )
  const ordered = approved.rows[0]!.proof.price
  assert.deepEqual(ordered, list.models.find((m) => m.model === ordered.model)!.price)
  await change(ordered.model, false)
  const next = (await schedule()).find((r) => r.outcome === 'admitted')
  assert.ok(next)
  assert.equal((await run(next.runId)).status, 'settled')
  assert.deepEqual(opened, [agreed, ordered])

  // The held price is never ordered. Without another model there is no offer.
  await change(offer.model, true)
  await app.write(owner, (tx) =>
    agentModels.select(tx, org, { policy: 'chosen', models: [offer.model] }, 0),
  )
  await assert.rejects(quote(await create()), { code: 'conflict' })
  await due()
  assert.deepEqual(await planned(), ['no_model'])
})
