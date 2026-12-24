import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService, policy } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processKeywordOrder, reconcileKeywordReceipt } from '@crawlfoundry/core/worker'
import { keywordWork, openDatabase } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { installationKeywordReview } from '@crawlfoundry/worker/run'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { priceReply } from '../dataforseo-rates.ts'

for (const timing of ['missing', 'before settlement', 'stale worker'] as const) {
  await test(`direct keyword invoice (${timing}) survives logout and restore without a second purchase or delivery`, () =>
    checkInvoice(timing))
}

async function checkInvoice(timing: 'missing' | 'before settlement' | 'stale worker') {
  await using pg = await sharedPostgres()
  const original = await testDatabase(pg)
  const { owner, org, a, b, customerA, customerB } = await seed(original.urls.migrate, original.epoch)
  const profile = {
    provider: 'dataforseo',
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    keywords: true,
    validUntil: Date.now() + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 50,
    eurPerUsd: '0.95',
    login: 'test@example.org',
    password: randomUUID(),
  }
  const paths: string[] = []
  let response = ''
  const transport = (request: ProviderRequest) => {
    paths.push(new URL(request.url).pathname)
    return Promise.resolve(request.url.endsWith('/appendix/user_data') ? priceReply() : response)
  }
  const installation = timing === 'missing' ? { account: randomUUID() } : {}
  const sourceFor = (change: Partial<typeof profile>) =>
    keywordSource({ ...productionSupplier.parse({ ...profile, ...change }), ...installation }, transport)
  const source = sourceFor({})
  assert.ok(source)
  await using before = new AsyncDisposableStack()
  const db = new Client({ connectionString: original.urls.migrate })
  await db.connect()
  before.defer(() => db.end())
  const app = await openDatabase({ url: original.urls.app, role: 'app', epoch: original.epoch, policy })
  const worker = await openDatabase({
    url: original.urls.worker,
    role: 'worker',
    epoch: original.epoch,
    policy,
  })
  before.defer(() => app.close())
  before.defer(() => worker.close())
  await db.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'organization',$1,'cents','daily',50)",
    [org],
  )
  const phrases = ['rosen', 'tulpen']
  const targets = phrases.map(() => ({ id: KeywordId.parse(randomUUID()), version: 0 }))
  for (const [index, { id }] of targets.entries())
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
      VALUES ($1,$2,$3,$3,'DE','de','mobile','google','','manual',true,'{}',$4,$4)`,
      [a, id, phrases[index], Date.now()],
    )
  const service = keywordOrderService(app, source.rates)
  const monthly = async (client: Client) =>
    (
      await client.query<{ reserved: number; consumed: number }>(
        `SELECT reserved,consumed FROM billing.counter c JOIN billing.budget b ON c.budget=b.id
         WHERE b.kind='organization' AND b.subject=$1 AND b.unit='cents' AND c."window"='monthly'`,
        [org],
      )
    ).rows
  const limit = (maximum: number) =>
    db.query(
      `UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1
       AND unit='cents' AND period='monthly'`,
      [org, maximum],
    )
  await limit(1)
  const { id, maximumCents, externalUsd, priceVersion, availability } = await service.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    targets,
    fresh: true,
  })
  assert.equal(availability?.availableCents, 1)
  assert.equal(availability?.reason, 'limit')
  const buy = () =>
    service.admit(owner, a, randomUUID(), {
      id,
      maximumCents,
      externalUsd,
      priceVersion,
      confirmed: true,
    })
  await assert.rejects(buy(), { code: 'limit_reached' })
  await limit(2)
  await buy()
  assert.deepEqual(await monthly(db), [{ reserved: 2, consumed: 0 }])
  const job = { v: 1 as const, id, workspaceId: a, organizationId: org }
  assert.equal(await processKeywordOrder(worker, job, source), 'acceptance_unknown')
  await db.query('DELETE FROM auth.session WHERE id=$1', [owner.sessionId])
  const evidence = await db.query<{ tag: string; at: string; tags: { id: string; tag: string }[] }>(
    `UPDATE jobs.keyword_order SET sent_at=sent_at-86400001,lease_until=NULL,next_check_at=0 WHERE id=$1
    RETURNING tags#>>'{0,tag}' AS tag,sent_at::text AS at,tags`,
    [id],
  )
  const post = evidence.rows[0]
  assert.ok(post)
  const taskId = randomUUID()
  const save = (generation: number) =>
    keywordWork.save(worker, job, generation, {
      action: 'acceptance_unknown',
      progress: null,
      readings: [],
      proof: {
        costCents: 1,
        costUsd: '0.01',
        tickets: post.tags.map(({ id, tag }) => ({ id, tag, taskId, costUsd: '0.01' })),
        statuses: post.tags.map(({ id }) => ({ id, state: 'failed' })),
      },
    })
  if (timing === 'before settlement') {
    const claim = await keywordWork.claim(worker, job, source.rates)
    assert.ok(claim)
    assert.equal(await save(claim.generation), 'unresolved')
  } else {
    assert.equal(await processKeywordOrder(worker, job, source), 'unresolved')
    if (timing === 'stale worker') assert.equal(await save(1), null)
  }
  await before.disposeAsync()

  const copy = await pg.create(original.name)
  const epoch = await restore(copy.urls.migrate, policy)
  assert.notEqual(epoch, original.epoch)
  await using after = new AsyncDisposableStack()
  const admin = new Client({ connectionString: copy.urls.migrate })
  await admin.connect()
  after.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET paused=false')
  const resumed = await openDatabase({ url: copy.urls.worker, role: 'worker', epoch, policy })
  after.defer(() => resumed.close())
  const summary = async () =>
    (
      await admin.query<{
        state: string
        charged: number
        delivered: number
        usd: string | null
        reserved: number
        consumed: number
        readings: boolean
        debited: boolean
      }>(
        `SELECT j.state,j.charged,j.delivered,j.receipt->>'costUsd' AS usd,
     c.reserved,c.consumed,EXISTS(SELECT FROM data.keyword_reading WHERE order_id=j.id) AS readings,
     EXISTS(SELECT FROM billing.keyword_journal WHERE order_id=j.id AND amount<>0) AS debited
     FROM jobs.keyword_order j JOIN billing.keyword_hold h ON h.order_id=j.id JOIN billing.budget b ON b.id=h.budget
     JOIN billing.counter c ON c.budget=b.id AND c."window"=h."window" WHERE j.id=$1 AND b.unit='cents' AND b.kind='organization' AND b.period='daily'`,
        [id],
      )
    ).rows
  const unknown = {
    state: 'unresolved',
    charged: 0,
    delivered: 0,
    usd: timing === 'missing' ? null : '0.01',
    reserved: 0,
    consumed: 2,
    readings: false,
    debited: false,
  }
  assert.deepEqual(await summary(), [unknown])
  assert.deepEqual(await monthly(admin), [{ reserved: 0, consumed: 2 }])
  for (const change of [{ grantId: randomUUID() }, { login: 'other@example.org' }, { workspaceId: b }]) {
    const wrong = sourceFor(change)
    assert.ok(wrong)
    assert.equal(await reconcileKeywordReceipt(resumed, wrong), false)
  }
  const pricesChanged = sourceFor({ eurPerUsd: '2', priceVersion: 2 })
  assert.ok(pricesChanged)
  const request = '/v3/dataforseo_labs/google/keyword_overview/live'
  const lookup = '/v3/dataforseo_labs/id_list'
  const receipt = (status: string, cost: number) => {
    const ok = { status_code: 20000, cost: 0 }
    const item = {
      id: taskId,
      url: request.slice(1),
      status,
      cost,
      datetime_posted:
        new Date(Number(post.at)).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
      metadata: {
        api: 'dataforseo_labs',
        function: 'keyword_overview',
        se_type: 'google',
        tag: post.tag,
        keywords: phrases,
        location_code: 2276,
        language_code: 'de',
      },
    }
    return JSON.stringify({
      ...ok,
      tasks_count: 1,
      tasks_error: 0,
      tasks: [{ ...ok, path: lookup.slice(1).split('/'), result_count: 1, result: [item] }],
    })
  }
  for (const invalid of [receipt('20100', 0), receipt('20000', 0.02)]) {
    response = invalid
    assert.equal(await reconcileKeywordReceipt(resumed, pricesChanged), false)
    assert.deepEqual(await summary(), [unknown])
    await admin.query('UPDATE jobs.keyword_order SET lease_until=NULL WHERE id=$1', [id])
  }
  response = receipt('20000', 0.01)
  if (installation.account) {
    const first = sourceFor({ workspaceId: b, customerId: customerB, grantId: randomUUID() })
    assert.ok(first)
    assert.equal(first.rates.accountId, pricesChanged.rates.accountId)
    const review = installationKeywordReview(resumed, new AbortController().signal)
    assert.equal(await review([]), false)
    const previous = paths.length
    assert.equal(await review([first, pricesChanged]), false)
    assert.equal(paths.length, previous)
    assert.equal(await review([first, pricesChanged]), true)
    assert.equal(await review([first, pricesChanged]), false)
  } else assert.equal(await reconcileKeywordReceipt(resumed, pricesChanged), true)
  assert.equal(await reconcileKeywordReceipt(resumed, pricesChanged), false)
  assert.deepEqual(paths, ['/v3/appendix/user_data', request, lookup, lookup, lookup])
  assert.deepEqual(await summary(), [{ ...unknown, state: 'failed', usd: '0.01', consumed: 1 }])
  assert.deepEqual(await monthly(admin), [{ reserved: 0, consumed: 1 }])
  const stored = await admin.query<{ proof: string }>(
    'SELECT receipt::text AS proof FROM jobs.keyword_order WHERE id=$1',
    [id],
  )
  assert.doesNotMatch(stored.rows[0]?.proof ?? '', /rosen|tulpen|keywords/)
}
