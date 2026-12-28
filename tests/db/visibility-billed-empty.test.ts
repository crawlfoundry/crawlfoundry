import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import { storeDocument, visibilityService } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { visibilityRuns } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { providerReceipt } from '../../packages/core/src/providers/receipt.ts'
import { invoiceEvidence } from '../../packages/database/src/maintenance-invoice.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'

const prompt = {
  text: 'Welche Fahrräder bietet RadHaus an?',
  brand: 'RadHaus',
  market: 'DE',
  language: 'de',
} as const
const overview = 'google_ai_overview'
const mode = 'google_ai_mode'

function liveReply(request: ProviderRequest) {
  const [submitted] = z
    .tuple([
      z.object({
        keyword: z.string(),
        location_code: z.int(),
        language_code: z.string(),
        tag: z.uuid(),
      }),
    ])
    .parse(JSON.parse(request.body!))
  const type = request.url.includes('/organic/') ? 'organic' : 'ai_mode'
  const items = type === 'organic' ? [{ type: 'organic', url: 'https://example.org/' }] : []
  const cost = '0.002'
  const result = {
    keyword: submitted.keyword,
    location_code: submitted.location_code,
    language_code: submitted.language_code,
    type,
    items,
    item_types: items.map((item) => item.type),
    items_count: items.length,
  }
  const task = {
    id: randomUUID(),
    status_code: 20000,
    cost,
    result_count: 1,
    path: ['v3', 'serp', 'google', type, 'live', 'advanced'],
    data: { api: 'serp', function: 'live', se: 'google', se_type: type, ...submitted },
    result: [result],
  }
  return { status_code: 20000, tasks_count: 1, tasks_error: 0, cost, tasks: [task] }
}

await test('verified Live costs without an AI answer close only the operator reservation', async (suite) => {
  await using t = await setup()
  const { owner, a, org } = t.fixture
  const binding = { grantId: randomUUID(), version: 1, priceVersion: 1, validUntil: Date.now() + 600000 }
  await t.admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,price_version,valid_until,updated_at)
    VALUES('dataforseo','{"aiSearch":true,"monthlyLimitCents":200,"dailyLimitCents":200}','simulated',$1,1,1,$2,1)`,
    [binding.grantId, binding.validUntil],
  )
  let purchases = 0
  let preflights = 0
  let lookups = 0
  let lastTag = ''
  let lastId = ''
  let delayedProfile: string | undefined
  let rejected = 0
  let mutate = (reply: ReturnType<typeof liveReply>) => reply
  const unexpected: string[] = []
  const sender = async (request: ProviderRequest) => {
    if (request.url.endsWith('/appendix/user_data') && request.method === 'GET') {
      preflights++
      return priceReply()
    }
    if (request.url.endsWith('/serp/id_list')) {
      lookups++
      const result = [
        {
          id: lastId,
          status: '20000',
          cost: 0.002,
          url: 'v3/serp/google/organic/live/advanced',
          metadata: { function: 'live', tag: lastTag },
        },
      ]
      return JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result }] })
    }
    if (!request.url.endsWith('/live/advanced') || request.method === 'GET') {
      unexpected.push(request.url)
      throw new Error('unexpected supplier operation')
    }
    purchases++
    const reply = liveReply(request)
    lastTag = reply.tasks[0]!.data.tag
    lastId = reply.tasks[0]!.id
    if (delayedProfile) {
      await t.admin.query('UPDATE data.visibility_run SET started_at=1 WHERE id=$1', [lastTag])
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
      const profile = delayedProfile
      const proof = {
        liveNoAnswer: true,
        settlesWithResult: true,
        payer: 'operator',
        statusCode: 20000,
        missing: 'ai_answer',
        costBasis: 'reported',
        tag: lastTag,
        requestId: lastTag,
        provider: overview,
        supplier: providerReceipt('dataforseo', lastId, '0.002'),
        taskId: lastId,
        costUsd: '0.002',
        costCents: 1,
      }
      for (const fields of [
        { taskId: randomUUID() },
        { tag: randomUUID() },
        { statusCode: 20100 },
        { costCents: 0 },
        { costUsd: '0.003' },
        { costUsd: '0.011', supplier: providerReceipt('dataforseo', lastId, '0.011') },
      ]) {
        await assert.rejects(
          moduleCommand('visibility', t.app, owner, a, (tx) =>
            visibilityRuns.finish(tx, DocumentId.parse(lastTag), profile, {
              issue: 'unavailable',
              confirmedUnbilled: false,
              receipt: { ...proof, ...fields },
            }),
          ),
          (error: unknown) =>
            error instanceof Error &&
            error.cause instanceof Error &&
            'code' in error.cause &&
            error.cause.code === '23514',
        )
        rejected++
      }
    }
    return JSON.stringify(mutate(reply))
  }
  const service = visibilityService(t.app, {
    transports: { google_ai_overview: sender, google_ai_mode: sender },
  })
  service.configure(
    { dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '0.5', binding } },
    installationMeter(t.app),
  )
  const call = (input: unknown) =>
    service.change(owner, a, VisibilityAction.parse(input), new AbortController().signal)
  const doc = await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Räder',
    body: { ...prompt, kind: 'prompt', tracked: true },
  })
  const single = async () => {
    const target = { action: 'run', provider: overview, prompt: doc.id, version: doc.version }
    const quote = (await call({ action: 'quote', target }))?.quote
    assert.ok(quote?.affordable)
    return {
      ...target,
      request: quote.approval.request,
      approval: quote.approval,
      maximumCents: 0,
      priceVersion: quote.priceVersion,
      profile: quote.lines[0]!.profile,
      confirmed: true,
    }
  }
  const explore = async (text: string, providers = [overview]) => {
    const params = { ...prompt, text, providers }
    const quote = (await call({ action: 'explorer-quote', ...params }))?.explorationQuote
    assert.ok(quote?.affordable)
    return {
      action: 'explorer-run',
      ...params,
      request: quote.approval.request,
      approval: quote.approval,
      maximumCents: 0,
      priceVersion: quote.priceVersion,
      profiles: quote.lines.map((line) => line.profile),
      confirmed: true,
    }
  }
  const usage = async () =>
    (
      await t.admin.query<{
        holds: number
        closed: number
        cost: number
      }>(`SELECT count(*)::int AS holds,count(cost_cents)::int AS closed,
    sum(cost_cents)::int AS cost FROM app.provider_usage`)
    ).rows
  const start = Date.now() - 1000
  await suite.test('one Live receipt closes a single run without publishing an answer', async () => {
    const request = await single()
    await call(request)
    await call(request)
    await call({ action: 'reconcile', runId: lastTag, prompt: doc.id })
    assert.equal(purchases, 1)
    assert.equal(lookups, 0)
    assert.deepEqual(
      (
        await t.admin.query(
          `SELECT failure,charged_cents,actual_usd,
      receipt->>'costBasis' AS basis, receipt->>'missing' AS missing,
      EXISTS(SELECT FROM data.document WHERE id=$1) AS answer FROM data.visibility_run WHERE id=$1`,
          [lastTag],
        )
      ).rows,
      [
        {
          failure: 'unavailable',
          charged_cents: 0,
          actual_usd: '0.002',
          basis: 'reported',
          missing: 'ai_answer',
          answer: false,
        },
      ],
    )
    assert.deepEqual(await usage(), [{ holds: 1, closed: 1, cost: 1 }])
  })
  await suite.test(
    'both known empty results remain unavailable, their exact costs add up for invoice checks',
    async () => {
      const request = await explore(prompt.text, [overview, mode])
      const result = (await call(request))?.exploration
      assert.equal(result?.state, 'failed')
      assert.equal(result?.actualUsd, '0.004')
      assert.equal(result?.chargedCents, 0)
      assert.equal(result?.results.length, 2)
      for (const entry of result.results) {
        assert.equal(entry.state, 'unavailable')
        assert.equal(entry.response, null)
        assert.equal(entry.actualUsd, '0.002')
      }
      await call(request)
      await call({ action: 'reconcile', explorationId: result.id })
      assert.equal(purchases, 3)
      assert.equal(lookups, 0)
      assert.deepEqual(await usage(), [{ holds: 3, closed: 3, cost: 3 }])
      const evidence = await invoiceEvidence(t.admin, {
        action: 'check-invoice',
        email: 'owner@demo.example',
        organization: org,
        workspace: a,
        fromMs: start,
        untilMs: Date.now() + 1000,
      })
      const orders = z
        .array(
          z.object({
            valid: z.literal(true),
            pending: z.literal(false),
            charged: z.literal(0),
            captured: z.literal(0),
            reserved: z.literal(0),
          }),
        )
        .parse(evidence.orders)
      assert.equal(orders.length, 2)
    },
  )
  await suite.test('a response racing timeout recovery still closes once', async () => {
    const request = await single()
    delayedProfile = request.profile
    await call(request)
    await call(request)
    delayedProfile = undefined
    assert.equal(rejected, 6)
    assert.equal(purchases, 4)
    assert.deepEqual(await usage(), [{ holds: 4, closed: 4, cost: 4 }])
  })
  await suite.test(
    'incomplete or contradictory evidence never turns into a billed non-answer',
    async () => {
      const ambiguous: (typeof mutate)[] = [
        (reply) => ({ ...reply, cost: '0.002000000000000001' }),
        (reply) => ({ ...reply, tasks_error: 1 }),
        (reply) => {
          reply.tasks[0]!.cost = '0'
          return reply
        },
        (reply) => {
          reply.tasks[0]!.data.tag = randomUUID()
          return reply
        },
        (reply) => {
          reply.tasks[0]!.result[0]!.location_code = 2840
          return reply
        },
        (reply) => {
          reply.tasks[0]!.result[0]!.keyword = 'Anderer Auftrag'
          return reply
        },
        (reply) => {
          reply.tasks[0]!.result[0]!.items_count = 2
          return reply
        },
        (reply) => {
          reply.tasks[0]!.result[0]!.item_types = ['ai_overview']
          return reply
        },
        (reply) => {
          reply.tasks[0]!.result[0]!.item_types = ['ai_overview']
          reply.tasks[0]!.result[0]!.items[0]!.type = 'ai_overview'
          return reply
        },
        (reply) => {
          reply.tasks[0]!.result = []
          return reply
        },
        (reply) => {
          reply.tasks[0]!.cost = reply.cost = '0.010000000000000001'
          return reply
        },
      ]
      for (const [index, alter] of ambiguous.entries()) {
        mutate = alter
        const request = await explore('Testfrage ' + index)
        const result = (await call(request))?.exploration
        assert.equal(result?.state, 'unresolved', 'case ' + index)
        assert.equal(result?.actualUsd, null)
        assert.equal(result?.results[0]?.chargedCents, null)
        await call({ action: 'reconcile', explorationId: result.id })
      }
      await call(await single())
      await call({ action: 'reconcile', runId: lastTag, prompt: doc.id })
      await assert.rejects(call(await explore(prompt.text)), { code: 'conflict' })
      assert.equal(lookups, ambiguous.length + 1)
      assert.equal(purchases, 4 + ambiguous.length + 1)
      assert.deepEqual(await usage(), [{ holds: purchases, closed: 4, cost: 4 }])
      assert.equal(preflights, purchases)
      assert.deepEqual(unexpected, [])
    },
  )
  await suite.test('both Google lines wait for the account before locking its settings', async () => {
    const meter = installationMeter(t.app)
    const reserve = (id: string, maximum = 1) => meter.reserve('dataforseo', id, maximum, binding)
    const first = randomUUID()
    await t.admin.query('BEGIN')
    await t.admin.query("SELECT pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'))")
    const pending = Promise.all([reserve(first), reserve(randomUUID())])
    try {
      for (let i = 0; ; i++) {
        const { rowCount } = await t.admin.query(
          `SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted
           AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`,
        )
        if (rowCount === 2) break
        assert.ok(i < 100, 'both reservations must wait for the account lock')
        await sleep(20)
      }
      // A settings writer holding the account lock must still be able to take the row.
      await t.admin.query("SELECT FROM app.provider_setting WHERE kind='dataforseo' FOR UPDATE NOWAIT")
    } finally {
      await t.admin.query('ROLLBACK')
    }
    assert.deepEqual(await pending, ['ok', 'ok'])
    assert.equal(await reserve(first), 'ok')
    assert.equal(await reserve(first, 2), 'conflict')
    assert.equal(await reserve(randomUUID(), 201), 'limit')
  })
})
