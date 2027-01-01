// The first daily limit counts what was already bought today, reserved and charged, for every kind of purchase.
// Audits are in billing-report.test.ts, keyword and domain data in market-purchase.test.ts, research in the Cloud
// in wallet-research.test.ts and agents in the Cloud in agent-cloud-offer.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityAction, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { storeDocument, visibilityService } from '@crawlfoundry/core'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processVisibilityApps } from '@crawlfoundry/core/worker'
import { agents, type Principal } from '@crawlfoundry/database'
import { localVolumeProcessor } from '@crawlfoundry/worker/local-volume'
import { pricing, runStore, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { setup } from '../setup.ts'
import { appService } from '../visibility-apps.ts'
import { admission, agent, org as organization } from './action-agent-fixture.ts'
import { activate, hosted, hour, morning, selfhost, single } from './area-run-fixture.ts'
import { answer, briefSystem, click, useful } from './company-brief-fixture.ts'
import { dayLimit } from './daily-limit-fixture.ts'
import { world } from './keyword-discovery-fixture.ts'
import { account, fresh, order, supplier, towns } from './local-volume-fixture.ts'
import { mapsGrid } from './maps-run-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'
import { appRuns, consent } from './visibility-app-runs.ts'

const places = ['selfhost', 'cloud'] as const
const signal = new AbortController().signal

// The same pieces from an own server and from the Cloud.
async function installation(place: (typeof places)[number], resources: AsyncDisposableStack) {
  if (place === 'cloud') {
    const cloud = await agreedCloud(resources)
    const { app, worker, cash: db, owner, other, org, foreignOrg, a } = cloud
    await cloud.sell(true)
    return { app, worker, db, owner, other, org, foreignOrg, a, cloud, setup: null }
  }
  const t = resources.use(await setup())
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [t.fixture.org])
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { owner, other, org, foreignOrg, a } = t.fixture
  return { app: t.app, worker, db: t.admin, owner, other, org, foreignOrg, a, cloud: null, setup: t }
}

// Lets a call to a supplier wait until the test opens it.
function gate() {
  let open: () => void = () => undefined
  let entered = 0
  let closed: Promise<void> | undefined
  return {
    close: () => {
      entered = 0
      closed = new Promise((resolve) => (open = resolve))
    },
    open: () => {
      closed = undefined
      open()
    },
    pass: async () => {
      entered++
      await closed
    },
    waiting: async () => {
      while (!entered) await delay(5)
    },
  }
}

await test('research: a finished and an unresolved one', async () => {
  await using t = await setup()
  let answers = 2
  await using w = await world(t, {
    dataforseo: (request, reply) =>
      request.url.endsWith('/id_list') || answers-- <= 0
        ? Promise.reject(new Error('Lost supplier response'))
        : Promise.resolve(reply()),
  })
  const { a, owner, org } = t.fixture
  const limit = dayLimit({ app: t.app, db: t.admin, owner, org })
  const { number } = await w.discovery.create(owner, a, {
    seeds: ['Kaffeemaschine', 'Espressomaschine', 'Filterkaffee'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  await w.drain()
  const buy = async (...seeds: string[]) => {
    const input = { kind: 'related', modes: ['related'], seeds, limit: 10 } as const
    const { id } = await w.confirm(owner, a, number, await w.discovery.quote(owner, a, number, input))
    await w.drain()
    const { rows } = await t.admin.query<{ state: string; charged: number; maximum: number }>(
      'SELECT state,charged_cents AS charged,maximum_cents AS maximum FROM data.discovery_task WHERE id=$1',
      [id],
    )
    assert.ok(rows[0])
    return rows[0]
  }
  const done = await buy('Kaffeemaschine')
  assert.equal(done.state, 'completed')
  // One of its two answers came. Finished, yet the whole price stays reserved until the other is given up.
  const open = await buy('Espressomaschine', 'Filterkaffee')
  assert.equal(open.state, 'unresolved')
  await limit.first({ reserved: open.maximum, consumed: done.charged })
  await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE held_cents>0')
  assert.equal((await w.runner.sweep()).released, 1)
  await limit.ended(done.charged + open.charged)
})

await test('a removed research of today still counts', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner, org } = t.fixture
  const limit = dayLimit({ app: t.app, db: t.admin, owner, org })
  const seeds = ['Kaffeemaschine', 'Espressomaschine', 'Filterkaffee']
  const { number } = await w.discovery.create(owner, a, {
    ...{ seeds, market: 'DE', language: 'de', groups: ['base'] },
  })
  await w.drain()
  const quote = await w.discovery.quote(owner, a, number, {
    ...{ kind: 'related', modes: ['related'], seeds: seeds.slice(0, 1), limit: 10 },
  })
  await w.confirm(owner, a, number, quote)
  await w.drain()
  const paid = await limit.counter('monthly')
  assert.ok(paid && paid.consumed > 0)
  await w.discovery.remove(owner, a, number)
  await limit.first(paid)
})

for (const place of places)
  await test(`local checks: a finished grid and a running one on Google Maps, ${place}`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = place === 'cloud' ? await hosted(resources) : await selfhost(resources)
    const db = 'cash' in t ? t.cash : t.admin
    if ('agree' in t) await t.agree({ products: ['areaMaps'] })
    const limit = dayLimit({ app: t.app, db, owner: t.owner, org: t.org })
    await t.setClock(morning + hour)
    const buy = (config: Parameters<typeof activate>[3]) =>
      activate(t.service, t.owner, t.a, config, { maximumRuns: 1 })
    t.supplier.ready = true
    const grid = await buy(single)
    await t.tick(3)
    assert.partialDeepStrictEqual(await t.run(grid), [{ state: 'ready', cost: 1 }])
    t.supplier.ready = false
    const maps = await buy(await mapsGrid(t.app, t.owner, t.a))
    await t.tick()
    assert.partialDeepStrictEqual(await t.run(maps), [{ state: 'running', cost: null }])
    // The checks run on the simulated next day, the limit on the day it is.
    await db.query('UPDATE jobs.area_run SET accepted_at=$1', [Date.now()])
    await limit.first({ reserved: 1, consumed: 1 })
    t.supplier.ready = true
    await t.tick(3)
    assert.partialDeepStrictEqual(await t.run(maps), [{ state: 'ready', cost: 1 }])
    await limit.ended(2)
  })

for (const payer of ['the own account', 'the balance'] as const)
  await test(`search volume of a town: a delivered and an open order, paid by ${payer}`, async () => {
    await using t = await setup()
    await towns(t)
    await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [
      t.fixture.org,
    ])
    await using resources = new AsyncDisposableStack()
    const worker = await t.worker()
    resources.defer(() => worker.close())
    const { owner, org } = t.fixture
    const limit = dayLimit({ app: t.app, db: t.admin, owner, org })
    const own = account(t)
    const { organizationId, workspaceId, customerId, grantId, validUntil } = own
    const sold = {
      ...{ organizationId, workspaceId, customerId, grantId, validUntil, keepCopy: true },
      ...{ origin: 'https://supplier.example', bearer: 'ab'.repeat(32), simulated: true },
      ...{ priceVersion: 1, dailyBudgetCents: 500, domainSnapshot: { maximumCents: 17, rows: 100 } },
    }
    const config = payer === 'the own account' ? own : MarketSupplier.parse(sold)
    const shop = localVolumeProcessor(worker, signal, {
      config,
      ...(payer === 'the own account' && { send: supplier().send }),
    })
    await shop.processOrder(await order(t, config, [fresh()]))
    const paid = await limit.counter('monthly')
    assert.ok(paid && paid.consumed > 0 && paid.reserved === 0)
    const open = await order(t, config, [fresh()])
    await limit.first({ reserved: paid.consumed, consumed: paid.consumed })
    await shop.processOrder(open)
    await limit.ended(2 * paid.consumed)
  })

const wording = { brand: 'GartenHaus', market: 'DE', language: 'de' } as const
type Installation = Awaited<ReturnType<typeof installation>>
type Ai = ReturnType<typeof visibilityService>
const question = async ({ app, owner, a }: Installation, text: string) => {
  const doc = await storeDocument(app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: text,
    body: { kind: 'prompt', text, ...wording, tracked: true },
  })
  return { prompt: doc.id, version: doc.version }
}
// Preview and consent for one question, in one of the three ways to ask it.
async function ask(t: Installation, ai: Ai, form: 'run' | 'run-batch' | 'explorer-run', text: string) {
  const call = (input: unknown) => ai.change(t.owner, t.a, VisibilityAction.parse(input), signal)
  const provider: VisibilityProvider = 'anthropic'
  if (form === 'explorer-run') {
    const target = { text, ...wording, providers: [provider] }
    const quote = (await call({ action: 'explorer-quote', ...target }))?.explorationQuote
    assert.ok(quote?.affordable)
    return {
      cents: quote.totalMaximumCents,
      buy: () => call(consent({ action: form, ...target }, quote)),
    }
  }
  const prompt = await question(t, text)
  const target =
    form === 'run'
      ? { action: form, ...prompt, provider }
      : { action: form, prompts: [prompt], providers: [provider] }
  const quote = (await call({ action: 'quote', target }))?.quote
  assert.ok(quote?.affordable)
  const { profiles, ...order } = consent(target, quote)
  const buy = () => call({ ...order, ...(form === 'run' ? { profile: profiles[0] } : { profiles }) })
  return { cents: quote.totalMaximumCents, buy }
}

for (const place of places)
  for (const [name, form] of [
    ['one question', 'run'],
    ['a run over questions', 'run-batch'],
    ['the explorer', 'explorer-run'],
  ] as const)
    await test(`AI visibility: ${name}, answered and on its way, ${place}`, async () => {
      await using resources = new AsyncDisposableStack()
      const t = await installation(place, resources)
      const grantId = randomUUID()
      if (t.cloud) {
        // The Cloud answers only from the account its operator stored, within the monthly limit.
        await t.db.query(
          `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,updated_at)
           VALUES('openrouter','{"monthlyLimitCents":5000}','simulated',$1,1,1)`,
          [grantId],
        )
        const channel = { channel: 'cloud', supplier: 'openrouter', open: true, by: 'operator' } as const
        await setPurchaseChannel(t.db, channel)
        const accountHash = fingerprint('openrouter-account')
        await t.cloud.agree({ supplier: 'openrouter', accountHash, products: ['visibility'] })
      }
      const wait = gate()
      const openrouter = { apiKey: 'simulated-key-for-test', eurPerUsd: '1' }
      const ai = visibilityService(t.app, {
        openrouter,
        transports: {
          openrouter: async (request: ProviderRequest) => {
            await wait.pass()
            const { model } = JSON.parse(request.body ?? '') as { model: string }
            const message = { content: 'GartenHaus baut Hochbeete.' }
            const usage = { prompt_tokens: 900, completion_tokens: 60, is_byok: false, cost: 0.012 }
            const choices = [{ finish_reason: 'stop', message }]
            return JSON.stringify({ id: `gen-${randomUUID()}`, model, choices, usage })
          },
        },
      })
      if (t.cloud) {
        const binding = { grantId, version: 1, priceVersion: 1, validUntil: null, tariffAt: 0 }
        ai.configure({ openrouter: { ...openrouter, binding } }, installationMeter(t.app))
      }
      const work = async () => {
        for (let n = 0; n < (form === 'run-batch' ? 3 : 0); n++) {
          await ai.runBatches(signal)
          await ai.batchesIdle()
        }
      }
      const limit = dayLimit(t)
      await (await ask(t, ai, form, 'Wer baut Hochbeete?')).buy()
      await work()
      const paid = await limit.counter('monthly')
      assert.ok(paid && paid.consumed > 0 && paid.reserved === 0)

      wait.close()
      const next = await ask(t, ai, form, 'Welches Hochbeet hält lange?')
      const ending = next.buy().then(work)
      await wait.waiting()
      await limit.first({ reserved: next.cents, consumed: paid.consumed })
      wait.open()
      await ending
      await limit.ended(2 * paid.consumed)
    })

for (const place of places)
  await test(`answers from the apps: delivered, and one waiting for its receipt, ${place}`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await installation(place, resources)
    const own = t.cloud
      ? {
          ...t.cloud.secret.account,
          ...{ hash: t.cloud.profile, eurPerUsd: '1', priceVersion: t.cloud.rates.priceVersion },
          validUntil: t.cloud.rates.validUntil,
        }
      : null
    if (t.cloud) await t.cloud.agree({ products: ['visibility', 'visibility_app'] })
    const service = appService()
    const ai = visibilityService(t.app)
    const order = async (text: string) => {
      const target = {
        ...{ action: 'run-batch', prompts: [await question(t, text)], providers: ['chatgpt_app'] },
      }
      const call = (input: unknown) =>
        ai.change(t.owner, t.a, VisibilityAction.parse(input), signal, t.cloud?.paid)
      const quote = (await call({ action: 'quote', target }))?.quote
      assert.ok(quote?.affordable)
      await call(consent(target, quote))
    }
    const shop = own
      ? {
          order,
          service,
          pass: () =>
            processVisibilityApps(
              t.worker,
              () => Promise.resolve({ current: own, known: [own] }),
              signal,
              service.send,
            ),
          settle: async () => {
            await ai.runBatches(signal)
            await ai.batchesIdle()
          },
        }
      : await (async () => {
          assert.ok(t.setup)
          const runs = await appRuns(t.setup, resources)
          return {
            order: async (text: string) => runs.start([await runs.question(text)], 'chatgpt_app'),
            service: runs.service,
            pass: runs.pass,
            settle: runs.settle,
          }
        })()
    const later = () =>
      t.db
        .query(`UPDATE jobs.visibility_dispatch SET next_check=0 WHERE state IN ('intent','accepted','unclear');
        UPDATE jobs.visibility_task SET checked_at=NULL; DELETE FROM jobs.visibility_app_wait`)
    const deliver = async () => {
      await shop.pass()
      await later()
      await shop.pass()
      await shop.settle()
    }
    const limit = dayLimit(t)
    await shop.order('Wer baut Hochbeete?')
    await deliver()
    assert.deepEqual(await limit.counter('monthly'), { reserved: 0, consumed: 1 })

    // The run ended without a receipt. What it may still cost is a second reservation.
    await shop.order('Welches Hochbeet hält lange?')
    shop.service.state.lost = true
    shop.service.state.ready = false
    await shop.pass()
    shop.service.state.lost = false
    const age = "UPDATE jobs.visibility_dispatch SET sent_at=sent_at-$1::bigint WHERE state='unclear'"
    await t.db.query(age, [13 * hour])
    await shop.settle()
    const { rows } = await t.db.query(
      'SELECT rest_cents AS rest FROM jobs.visibility_batch WHERE rest_until IS NOT NULL',
    )
    assert.deepEqual(rows, [{ rest: 1 }])
    // And one that was only just ordered.
    await shop.order('Welches Hochbeet passt auf den Balkon?')
    await limit.first({ reserved: 2, consumed: 1 })

    shop.service.state.ready = true
    await deliver()
    await t.db.query(age, [12 * hour])
    await t.db.query('UPDATE jobs.visibility_batch SET rest_until=1 WHERE rest_until IS NOT NULL')
    await shop.settle()
    const end = await limit.counter('monthly')
    assert.ok(end)
    await limit.ended(end.consumed)
  })

await test('agents: a finished and a waiting run', async () => {
  await using t = await setup({ price: 100 })
  const { a, org, owner } = t.fixture
  await using resources = new AsyncDisposableStack()
  const db = await isolatedAgent(t, (error) => assert.fail(error))
  resources.defer(() => db.close())
  const maker = agent('content_maker', 10_000, a)
  const saved = await organization(t, owner, (tx) => agents.configureAgent(tx, org, maker))
  assert.equal(saved.status, 'created')
  const { price } = pricing(db, () => 'selfhost')
  const scheduler = schedulerStore(db, price)
  const worker = runStore(db)
  const start = async () => {
    const run = admission(maker, a, 100)
    assert.equal(await scheduler.admit(run), 'admitted')
    return run.runId
  }
  const end = async (runId: Awaited<ReturnType<typeof start>>, chargedCents: number) => {
    assert.equal(await worker.claim(runId, Date.now()), 1)
    const result = { state: 'cancelled', chargedCents } as const
    assert.equal(await worker.settle({ runId, generation: 1 }, result, Date.now()), 'settled')
  }
  const limit = dayLimit({ app: t.app, db: t.admin, owner, org })
  await end(await start(), 30)
  const open = await start()
  await limit.first({ reserved: 100, consumed: 30 })
  await end(open, 45)
  await limit.ended(75)
})

type Check = { id: string; state: string }
// One check of links for at most 6 cents on the own account or 9 from the balance.
function checks({ app, worker, db, cloud }: Installation) {
  const own = { payer: 'operator', channel: 'selfhost', maximumCents: 0, dailyCents: 500 }
  const sold = { payer: 'wallet', channel: 'cloud', maximumCents: 9 }
  const scope = cloud?.profile ?? 'a'.repeat(64)
  const version = cloud ? 2 : 1
  const read = (rows: { value: Check }[]) => {
    assert.ok(rows[0])
    return rows[0].value
  }
  const write = async (who: Principal, query: ReturnType<typeof sql>) =>
    read((await app.write(who, (tx) => tx.execute<{ value: Check }>(query))).rows)
  const work = async (query: ReturnType<typeof sql>) =>
    read((await worker.process((tx) => tx.execute<{ value: Check }>(query))).rows)
  const quote = (who: Principal, team: string, domain: string) =>
    write(
      who,
      sql`SELECT jobs.quote_check(${team},${JSON.stringify({
        ...{ kind: 'links', domain, market: 'global', simulated: false },
        scope: { modules: [{ module: 'links', rows: 1000 }] },
      })}::jsonb,${JSON.stringify({
        ...{ ...(cloud ? sold : own), scope, priceVersion: version, externalUsd: '0.06' },
        ...{ eurPerUsd: cloud ? '1' : '0.92', expiresAt: Date.now() + 600_000 },
      })}::jsonb) AS value`,
    )
  const accept = (who: Principal, team: string, id: string) =>
    write(
      who,
      sql`SELECT jobs.accept_check(${team},${id},${cloud ? 9 : 0},${version},${scope}) AS value`,
    )
  const buy = async (who: Principal, team: string, domain: string) => {
    const { id } = await quote(who, team, domain)
    assert.partialDeepStrictEqual(await accept(who, team, id), { state: 'ok' })
    return id
  }
  // The answer costs 0.04 USD: 4 cents on the own account, which charges nobody, or 6 with the markup.
  const end = async (id: string) => {
    const { rows } = await db.query<{ domain: string }>(
      "SELECT input->>'domain' AS domain FROM jobs.check_order WHERE id=$1",
      [id],
    )
    const body = { domain: rows[0]?.domain, date: new Date().toISOString().slice(0, 10) }
    const call = await work(sql`SELECT jobs.send_check(${id},'links',1,0.06::numeric) AS value`)
    const page = JSON.stringify({ body, rows: 1000, total: 1000, cursor: null })
    await work(sql`SELECT jobs.receive_check(${call.id},0.04::numeric,'t',${page}::jsonb) AS value`)
    assert.equal(
      await work(sql`SELECT jobs.settle_check(${id},'complete',null) AS value`),
      cloud ? 6 : 0,
    )
  }
  return { quote, accept, buy, end, open: cloud ? 9 : 6, paid: cloud ? 6 : 4 }
}

for (const place of places)
  await test(`domain checks: only those of this organization and this day, ${place}`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await installation(place, resources)
    await t.cloud?.agree()
    const { db, owner, other, org, foreignOrg } = t
    const shop = checks(t)
    const limit = dayLimit(t)
    await shop.end(await shop.buy(owner, org, 'eins.example'))
    const open = await shop.buy(owner, org, 'zwei.example')
    if (!t.cloud) await shop.buy(other, foreignOrg, 'fremd.example')
    await limit.first({ reserved: shop.open, consumed: shop.paid })
    await shop.end(open)
    await limit.ended(2 * shop.paid)

    // What was bought before the day began belongs to the day before, open or not.
    await shop.buy(owner, org, 'drei.example')
    await db.query('UPDATE jobs.check_order SET accepted_at=accepted_at-86400000')
    const { rows } = await db.query('SELECT * FROM billing.day_purchases($1,$2)', [
      org,
      Math.floor(Date.now() / 86_400_000) * 86_400_000,
    ])
    assert.deepEqual(rows, [])
  })

for (const place of places)
  await test(`texts about the company: written and being written, ${place}`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await installation(place, resources)
    const { app, worker, owner, a } = t
    const { briefs, play } = await briefSystem({ app, worker, admin: t.db, owner })
    if (t.cloud) {
      const channel = { channel: 'cloud', supplier: 'openrouter', open: true, by: 'operator' } as const
      await setPurchaseChannel(t.db, channel)
      const { rows } = await t.db.query<{ hash: string }>('SELECT billing.model_account() AS hash')
      const accountHash = rows[0]!.hash
      await t.cloud.agree({ supplier: 'openrouter', products: ['agent'], accountHash })
    }
    const wait = gate()
    play.reply = async () => {
      await wait.pass()
      return answer(useful, '0.0101')
    }
    const maximum = t.cloud ? 4 : 3
    const limit = dayLimit(t)
    assert.equal((await briefs.write(owner, a, click(maximum))).status, 'ready')
    wait.close()
    const next = briefs.write(owner, a, click(maximum))
    await wait.waiting()
    await limit.first({ reserved: maximum, consumed: 2 })
    wait.open()
    assert.equal((await next).status, 'ready')
    await limit.ended(4)
  })

await test('a purchase that ends at the same moment is a conflict, and the limit is set after it', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup())
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { owner, other, org, foreignOrg, a } = t.fixture
  const shared = { owner, other, org, foreignOrg, a, app: t.app, worker, db: t.admin, cloud: null }
  const shop = checks({ ...shared, setup: t })
  const limit = dayLimit(shared)
  const id = await shop.buy(owner, org, 'eins.example')
  // The settlement holds its order first, as jobs.settle_check does.
  const ending = new Client({ connectionString: t.urls.migrate })
  await ending.connect()
  resources.defer(() => ending.end())
  await ending.query('BEGIN')
  await ending.query('SELECT FROM jobs.check_order WHERE id=$1 FOR UPDATE', [id])
  await assert.rejects(limit.set(100), { code: 'conflict' })
  assert.equal(await limit.counter('daily'), undefined)
  await ending.query('ROLLBACK')
  // Both at once: whoever comes first, nothing is lost, counted twice or left reserved.
  const [limited] = await Promise.allSettled([limit.set(100), shop.end(id)])
  if (limited.status === 'rejected') await limit.set(100)
  await limit.ended(shop.paid)
})

await test('the first monthly limit counts the whole month without a second list of purchases', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await installation('selfhost', resources)
  const { owner, org } = t
  const shop = checks(t)
  const limit = dayLimit(t)
  // Every organization starts with this limit. Lifted, it goes on counting.
  await limit.change({ action: 'monthlyLimit', maximumCents: null })
  await shop.end(await shop.buy(owner, org, 'eins.example'))
  await shop.buy(owner, org, 'zwei.example')
  const used = { reserved: shop.open, consumed: shop.paid }
  await limit.change({ action: 'monthlyLimit', maximumCents: shop.open + shop.paid })
  assert.deepEqual(await limit.counter('monthly'), used)
  const { id } = await shop.quote(owner, org, 'drei.example')
  assert.partialDeepStrictEqual(await shop.accept(owner, org, id), { state: 'limit' })
  assert.deepEqual(await limit.counter('monthly'), used)
})
