import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Client } from 'pg'
import { PackageId } from '@crawlfoundry/contracts/access'
import { digest, policy } from '@crawlfoundry/core'
import {
  defaultAgentModel,
  platformPrice,
  operatorCents,
  runCents,
  runAgent,
  schedulePass,
  type ModelGateway,
} from '@crawlfoundry/core/agent-loop'
import { InstructionResult } from '@crawlfoundry/core/tasks'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { agentModels, agents, listScopes, openDatabase } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { createApp } from '@crawlfoundry/server/app'
import { agentMeter, pricing, runStore, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { recoveryCheckSql } from '../../deploy/backup-readiness.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { cloudBank } from '../cloud-funding.ts'
import { agent } from './action-agent-fixture.ts'
import { checkAgentInvoice } from './agent-invoice-fixture.ts'
import { dayLimit } from './daily-limit-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

await test('one disclosed Cloud instruction binds the seller, buyer, task, receipt and reservation', async () => {
  await using pg = await sharedPostgres()
  const serviceMode = 'cloud'
  const { urls, epoch } = await pg.live(serviceMode)
  const { a, b, org, owner, editor } = await seed(urls.migrate, epoch)
  await using stack = new AsyncDisposableStack()
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  stack.defer(() => admin.end())
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy, serviceMode })
  const worker = await isolatedAgent({ pg, urls, epoch }, (err) => assert.fail(err), serviceMode)
  const shared = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy, serviceMode })
  stack.defer(() => app.close())
  stack.defer(() => shared.close())
  stack.defer(() => worker.close())
  const origin = 'https://cloud.example'
  const server = await createApp({
    db: app,
    origin,
    auth: {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: () => Promise.resolve(),
      actor: (headers) =>
        Promise.resolve(headers.get('X-Crawl-Session') === digest(owner.sessionId) ? owner : editor),
    },
  })
  stack.defer(() => server.close())
  const model = defaultAgentModel
  const account = { grantId: randomUUID(), version: 3 }
  const maker = {
    ...agent('content_maker', 500, a),
    model: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model } } as const,
  }
  assert.equal((await app.write(owner, (tx) => agents.configureAgent(tx, org, maker))).status, 'created')
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at,tested_at,test_outcome)
    VALUES('openrouter',$1,'simulation-only',$2,$3,1,2,'ok')`,
    [{ models: [model], eurPerUsd: '1', monthlyLimitCents: 10000 }, account.version, account.grantId],
  )
  const bank = cloudBank(urls.migrate, {
    organization: org,
    workspace: a,
    epoch,
    accountId: randomUUID(),
    priceVersion: 2,
  })
  await bank.approve()
  await bank.credit()
  const email = 'owner@demo.example'
  const terms = {
    id: randomUUID(),
    epoch,
    organization: org,
    workspace: a,
    approvalId: bank.approval.id,
    accountId: account.grantId,
    accountVersion: 3,
    maximumCents: 60,
    expiresAt: Date.now() + 600000,
    model,
    channel: 'cloud' as const,
    product: 'maker_instruction' as const,
    sellerHash: '1'.repeat(64),
    modelHash: '2'.repeat(64),
    disclosureHash: '3'.repeat(64),
  }
  const create = async () => {
    const id = PackageId.parse(randomUUID())
    await admin.query(
      'INSERT INTO data.work_package(id,workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4,$5)',
      [id, a, owner.subject, randomUUID(), Date.now()],
    )
    await admin.query(
      `INSERT INTO data.work_brief(workspace_id,package_id,version,body,reason,actor,agent_id,requester,created_at)
      VALUES($1,$2,1,data.brief_default('user',$3)||$4::jsonb,'assigned','system',$5,'system',$3)`,
      [
        a,
        id,
        Date.now(),
        {
          assignee: maker.agentId,
          goal: 'Fix the title',
          acceptance: ['Below sixty characters'],
          rationale: 'PRIVATE',
          budgetCapCents: 50,
        },
        maker.agentId,
      ],
    )
    return id
  }
  const task = await create()
  const call = async (id: PackageId, body: object, expected: number, session = owner, workspace = a) => {
    const [scope] = await app.read(session, (tx) => listScopes(tx, workspace))
    const result = await server.app.request(
      new Request(origin + '/api/v1/workspaces/' + workspace + '/tasks/' + id + '/cloud-instruction', {
        method: 'POST',
        headers: {
          host: 'cloud.example',
          origin,
          'X-Crawl-Session': digest(session.sessionId),
          'X-Crawl-Access': scope!.stamp,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    )
    const text = await result.text()
    assert.equal(result.status, expected, text)
    assert.doesNotMatch(text, new RegExp('PRIVATE|' + account.grantId + '|' + terms.sellerHash))
    return expected === 200 ? InstructionResult.parse(JSON.parse(text)) : undefined
  }
  const quote = async (id: PackageId) => {
    const result = await call(id, { quote: true }, 200)
    assert.ok(result?.status === 'quoted')
    assert.equal(result.maximumCents, 50)
    assert.ok(result.availableCents >= 50 && result.availableCents <= 500)
    assert.equal(result.freeReuse, 0)
    assert.ok(result.expiresAt <= terms.expiresAt)
    assert.equal(result.payer, org)
    assert.equal(result.priceVersion, 2)
    assert.equal(result.model, model)
    assert.equal(result.markupPercent, 50)
    assert.deepEqual(result.fields, ['goal', 'acceptance'])
    const { maximumCents, proof, expiresAt, modelHash, disclosureHash } = result
    return {
      maximumCents,
      proof,
      expiresAt,
      modelHash,
      disclosureHash,
      key: randomUUID(),
      confirmed: true,
      allowModelTransfer: true,
    }
  }
  const prices = pricing(worker, () => 'cloud')
  assert.equal((await app.read(owner, (tx) => agents.overview(tx, org))).automaticStarts, false)
  const schedule = () =>
    schedulePass({
      store: schedulerStore(worker, prices.price),
      models,
      knowledgeVersion: '1',
      clock: Date.now,
    })
  let mode = 'complete'
  let calls = 0
  let dispatchedPrice: unknown
  const models: ModelGateway = {
    available: () => [{ provider: 'crawlfoundry', model, label: 'Synthetic', available: true }],
    open: ({ price }) => ({
      account,
      eurPerUsd: '1',
      price: price ?? platformPrice(model)!,
      client: {
        async chat(request, authorize) {
          if (mode === 'brake') {
            await sales(false)
            assert.equal(await authorize(), false)
            return { ok: false, confirmedUnbilled: true }
          }
          assert.ok(await authorize())
          dispatchedPrice = price
          calls++
          if (calls === 1) {
            const { rows } = await admin.query<{ ref: string; generation: number }>(
              'SELECT ref,generation FROM billing.agent_dispatch WHERE run_id=$1',
              [first],
            )
            const { ref, generation } = rows[0]!
            const foreign = agentMeter(shared)
            const lease = { runId: first, generation }
            const proof = { provider: 'openrouter' as const, hash: digest('foreign'), usd: '0.01' }
            await assert.rejects(foreign.record(lease, ref, proof))
            await assert.rejects(foreign.settle(ref, 1))
          }
          assert.equal(
            request.messages[1]?.content,
            JSON.stringify({ goal: 'Fix the title', acceptance: ['Below sixty characters'] }),
          )
          assert.deepEqual(
            request.tools.map((tool) => tool.name),
            ['propose_instruction'],
          )
          if (mode === 'unknown') return { ok: false, confirmedUnbilled: false }
          return {
            ok: true,
            text: 'ignored',
            toolCalls:
              mode === 'invalid'
                ? []
                : [
                    {
                      id: 'one',
                      name: 'propose_instruction',
                      arguments: JSON.stringify({
                        summary: 'Check title',
                        steps: ['Shorten the title'],
                      }),
                    },
                  ],
            usage: { inputTokens: 10, outputTokens: 20, costUsd: '0.01' },
            receipt: { provider: 'openrouter', hash: digest('vendor-' + calls), usd: '0.01' },
          }
        },
      },
    }),
  }
  const funds = async (balance: number, reserved: number, recovery = 'ok') => {
    const state = await admin.query(
      `SELECT balance,reserved,(billing.reconciliation($1,$2)->>'matched')::boolean AS matched FROM billing.wallet WHERE organization_id=$1`,
      [org, Date.now()],
    )
    assert.deepEqual(state.rows, [{ balance, reserved, matched: true }])
    assert.deepEqual((await admin.query(recoveryCheckSql)).rows, [{ recovery }])
  }
  await funds(1000, 0)
  assert.equal(await prices.price(a), null)
  await call(task, { quote: true }, 409)
  await maintain(
    urls.migrate,
    epoch,
    Maintenance.parse({ action: 'approve-agent-seller', confirmed: true, email, terms }),
  )
  await call(task, { quote: true }, 409, editor)
  await call(task, { quote: true }, 409, owner, b)
  await call(task, { quote: true, prompt: 'arbitrary prompt' }, 400)
  const offered = await quote(task)
  await call(task, { ...offered, allowModelTransfer: false }, 400)
  await call(task, { ...offered, maximumCents: 49 }, 409)
  await call(task, { ...offered, disclosureHash: 'd'.repeat(64) }, 409)
  const other = await create()
  await call(other, offered, 409)
  await funds(1000, 0)
  const admit = async (id: PackageId, approval: Awaited<ReturnType<typeof quote>>) => {
    assert.equal((await call(id, approval, 200))?.status, 'requested')
    assert.equal((await call(id, approval, 200))?.status, 'same')
    await call(id, { ...approval, key: randomUUID() }, 409)
    const result = await schedule()
    const run = result.find((item) => item.outcome === 'admitted')
    assert.ok(run, JSON.stringify(result))
    assert.equal(await shared.process((tx) => agents.claimRun(tx, run.runId, Date.now())), null)
    await call(id, { quote: true }, 409)
    return run.runId
  }
  const first = await admit(task, offered)
  await funds(1000, 50, 'agent')
  const run = (runId: typeof first) =>
    runAgent(runId, {
      store: runStore(worker),
      models,
      channel: prices.channel,
      meter: agentMeter(worker),
      clock: Date.now,
    })
  const result = await run(first)
  assert.ok(result.status === 'settled' && result.state === 'completed', JSON.stringify(result))
  assert.equal(result.chargedCents, 2)
  assert.deepEqual(await run(first), { status: 'skipped' })
  assert.equal(calls, 1)
  await funds(998, 0)
  await call(task, { quote: true }, 409)
  const saved = await admin.query(
    'SELECT package_id,source,state FROM data.change_proposal WHERE workspace_id=$1',
    [a],
  )
  assert.deepEqual(saved.rows, [{ package_id: task, source: 'instruction', state: 'ready' }])
  const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
  const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData & {
    models: { data: { id: string }[] }
  }
  data.models.data = data.models.data.filter((row) => row.id === model)
  const { catalog } = buildCatalog(data, [], null, Date.now())!
  const entry = catalog.models[0]!
  const otherModel = { model: 'other/model', release: 'other/model' }
  const extra = { ...entry, ...otherModel, price: { ...entry.price, ...otherModel } }
  catalog.models.push(extra)
  assert.ok(await app.entry((tx) => agentModels.save(tx, catalog, null)))
  const refresh = async () => {
    const previous = catalog.fetchedAt++
    assert.ok(await app.entry((tx) => agentModels.save(tx, catalog, previous)))
  }
  const second = await quote(other)
  extra.price.outputUsdPer1M = '42'
  await refresh()
  const failed = await admit(other, second)
  // Cloud has one call. The list changes after admission but before dispatch.
  const ordered = entry.price
  catalog.earlier = [{ price: ordered, until: Date.now() + 60_000 }]
  entry.price = { ...ordered, outputUsdPer1M: '29' }
  catalog.held = [{ model, price: ordered, since: Date.now() }]
  extra.price.outputUsdPer1M = '43'
  await refresh()
  mode = 'invalid'
  const fail = await run(failed)
  assert.ok(fail.status === 'settled' && fail.state === 'failed' && fail.chargedCents === 0)
  assert.equal(calls, 2)
  assert.deepEqual(dispatchedPrice, ordered)
  entry.price = ordered
  catalog.earlier = []
  catalog.held = []
  await refresh()
  await call(other, { ...second, key: randomUUID() }, 409)
  await funds(998, 0)
  const paused = await create()
  const pending = await admit(paused, await quote(paused))
  await funds(998, 50, 'agent')
  const sales = (open: boolean) =>
    admin.query("SELECT billing.set_purchase_channel('cloud','openrouter',$1,'operator')", [open])
  await sales(false)
  const cancelled = await run(pending)
  assert.partialDeepStrictEqual(cancelled, { status: 'settled', state: 'cancelled', chargedCents: 0 })
  assert.equal(calls, 2)
  assert.equal(
    (await admin.query('SELECT FROM billing.agent_dispatch WHERE run_id=$1', [pending])).rowCount,
    0,
  )
  await funds(998, 0)
  await sales(true)
  mode = 'brake'
  const lateStop = await create()
  const reserved = await admit(lateStop, await quote(lateStop))
  assert.partialDeepStrictEqual(await run(reserved), { state: 'cancelled', chargedCents: 0 })
  assert.equal(calls, 2)
  await funds(998, 0)
  await sales(true)
  mode = 'unknown'
  const third = await create()
  const held = await admit(third, await quote(third))
  assert.deepEqual(await run(held), { status: 'acceptance_unknown' })
  assert.deepEqual(await run(held), { status: 'skipped' })
  await funds(998, 50, 'wallet')
  // A daily limit set now counts the charged run and the one without a receipt.
  const limit = dayLimit({ app, db: admin, owner, org })
  await limit.first({ reserved: 50, consumed: 2 })
  const fourth = await create()
  // A new price for the exact authorized model needs a new preview.
  const stale = await quote(fourth)
  const changed = structuredClone(catalog)
  changed.fetchedAt++
  changed.earlier.push({ price: structuredClone(ordered), until: Date.now() + 60_000 })
  changed.models[0]!.price.outputUsdPer1M = '31'
  assert.ok(await app.entry((tx) => agentModels.save(tx, changed, catalog.fetchedAt)))
  await call(fourth, stale, 409)
  await funds(998, 50, 'wallet')
  const current = await call(fourth, { quote: true }, 200)
  assert.ok(current?.status === 'quoted' && current.tariff)
  assert.equal(current.fetchedAt, changed.fetchedAt)
  const stopped = await admit(fourth, await quote(fourth))
  const kept = await admin.query<{ tariff: string }>(
    "SELECT proof->>'tariff' AS tariff FROM jobs.agent_run_price WHERE run_id=$1",
    [stopped],
  )
  assert.equal(kept.rows[0]!.tariff, current.tariff)
  await funds(998, 100, 'agent')
  await maintain(
    urls.migrate,
    epoch,
    Maintenance.parse({
      action: 'revoke-agent-seller',
      confirmed: true,
      organization: org,
      workspace: a,
      email,
      id: terms.id,
    }),
  )
  assert.deepEqual(await run(stopped), { status: 'skipped' })
  await call(fourth, { quote: true }, 409)
  assert.equal(calls, 3)
  await funds(998, 50, 'wallet')
  const receipt = await admin.query<{ ref: string; generation: number }>(
    'SELECT ref,generation FROM billing.agent_dispatch WHERE run_id=$1',
    [held],
  )
  const { ref, generation } = receipt.rows[0]!
  const lease = { runId: held, generation }
  const late = { provider: 'openrouter' as const, hash: digest('vendor-3'), usd: '0.01' }
  await assert.rejects(agentMeter(shared).record(lease, ref, late))
  assert.equal(await agentMeter(worker).record(lease, ref, late), false)
  await assert.rejects(agentMeter(worker).settle(ref, 1))
  assert.deepEqual(await run(held), { status: 'skipped' })
  await funds(998, 50, 'wallet')
  const reconcile = (externalId = 'vendor-3') =>
    maintain(
      urls.migrate,
      epoch,
      Maintenance.parse({
        action: 'reconcile-agent',
        organization: org,
        workspace: a,
        email,
        confirmed: true,
        receipt: {
          runId: held,
          ref,
          externalId,
          outcome: 'charged',
          amountUsd: '0.01',
          evidenceSha256: '8'.repeat(64),
        },
      }),
      { operatorCents, runCents },
    )
  await assert.rejects(reconcile('wrong-vendor-id'))
  assert.deepEqual(await reconcile(), { status: 'reconciled', chargedCents: 0, operatorCents: 1 })
  assert.deepEqual(await reconcile(), { status: 'same', chargedCents: 0, operatorCents: 1 })
  await funds(998, 0)
  await limit.ended(2)
  assert.equal(calls, 3)
  const orders = await checkAgentInvoice(
    urls.migrate,
    epoch,
    org,
    a,
    ['vendor-1', 'vendor-2', 'vendor-3'],
    2,
  )
  assert.partialDeepStrictEqual(
    orders.find((order) => order.ref === digest(reserved)),
    {
      source: 'agent',
      walletReservedCents: 50,
      walletCapturedCents: 0,
      walletReleasedCents: 50,
      walletOpenCents: 0,
    },
  )
})
