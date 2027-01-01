import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService, policy } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { connect, openDatabase } from '@crawlfoundry/database'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { connectDeposit, installation, licenseConnect } from '../connect-installation.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { metrics } from '../keyword-supplier.ts'

type Counter = { kind: string; period: string; reserved: number; consumed: number }

await test('a direct keyword purchase stops at the limits of its website and customer', async () => {
  // Every reply of the supplier is a fixture. There is no network access.
  await using pg = await sharedPostgres()
  const { urls, epoch } = await testDatabase(pg)
  const { owner, org, a, customerA } = await seed(urls.migrate, epoch)
  const transport = (request: ProviderRequest) =>
    Promise.resolve(
      request.url.endsWith('/appendix/user_data') ? priceReply() : metrics(request, { cost: 0.0102 }),
    )
  const source = keywordSource(
    productionSupplier.parse({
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
    }),
    transport,
  )
  assert.ok(source)
  await using open = new AsyncDisposableStack()
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  open.defer(() => db.end())
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  open.defer(() => app.close())
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  open.defer(() => worker.close())
  const limit = (kind: 'customer' | 'workspace', period: 'daily' | 'monthly', maximum: number) =>
    db.query(
      `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),$1,$2,'cents',$3,$4)
       ON CONFLICT(kind,subject,unit,period) DO UPDATE SET maximum=excluded.maximum`,
      [kind, kind === 'customer' ? customerA : a, period, maximum],
    )
  const counters = async () =>
    (
      await db.query<Counter>(
        `SELECT b.kind,b.period,c.reserved,c.consumed FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
         WHERE b.unit='cents' AND (b.kind,b.subject) IN (('customer',$1),('workspace',$2)) ORDER BY b.kind,b.period`,
        [customerA, a],
      )
    ).rows
  const service = keywordOrderService(app, source.rates)
  const quote = async (phrase: string) => {
    const id = KeywordId.parse(randomUUID())
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES($1,$2,$3,$3,'DE','de','mobile','google','','manual',true,'{}',$4,$4)`,
      [a, id, phrase, Date.now()],
    )
    return service.quote(owner, a, {
      kind: 'metrics',
      depth: null,
      targets: [{ id, version: 0 }],
      fresh: true,
    })
  }
  type Offer = Awaited<ReturnType<typeof quote>>
  const buy = ({ id, maximumCents, externalUsd, priceVersion }: Offer) =>
    service.admit(owner, a, randomUUID(), {
      id,
      maximumCents,
      externalUsd,
      priceVersion,
      confirmed: true,
    })

  await limit('workspace', 'daily', 1)
  await limit('customer', 'monthly', 100)
  const first = await quote('rosen')
  assert.equal(first.availability?.reason, 'limit')
  assert.deepEqual(first.limit, {
    scope: 'workspace',
    period: 'daily',
    remainingCents: 1,
    canRaise: false,
    raise: null,
  })
  await assert.rejects(buy(first), { code: 'limit_reached' })
  await limit('workspace', 'daily', 100)
  await limit('customer', 'monthly', 1)
  assert.deepEqual((await quote('iris')).limit, {
    scope: 'customer',
    period: 'monthly',
    remainingCents: 1,
    canRaise: true,
    raise: {
      budgetKind: 'customer',
      target: customerA,
      revision: (
        await db.query<{ revision: number }>('SELECT revision FROM app.organization WHERE id=$1', [org])
      ).rows[0]!.revision,
      currentCents: 1,
      ceilingCents: null,
      neededCents: 2,
    },
  })
  await assert.rejects(buy(first), { code: 'limit_reached' })
  await limit('customer', 'monthly', 3)
  await buy(first)
  assert.deepEqual(await counters(), [
    { kind: 'customer', period: 'monthly', reserved: 2, consumed: 0 },
    { kind: 'workspace', period: 'daily', reserved: 2, consumed: 0 },
  ])
  // An open purchase counts as well.
  await assert.rejects(buy(await quote('tulpen')), { code: 'limit_reached' })
  const job = { v: 1 as const, id: first.id, workspaceId: a, organizationId: org }
  await processKeywordOrder(worker, job, source)
  const { rows } = await db.query<{ state: string; cost: number }>(
    "SELECT state,(receipt->>'costCents')::int AS cost FROM jobs.keyword_order WHERE id=$1",
    [first.id],
  )
  assert.equal(rows[0]?.state, 'completed')
  const spent = rows[0].cost
  assert.deepEqual(await counters(), [
    { kind: 'customer', period: 'monthly', reserved: 0, consumed: spent },
    { kind: 'workspace', period: 'daily', reserved: 0, consumed: spent },
  ])
})

await test('a Connect purchase stops at the monthly limit of the paying organization', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, sql, epoch, fixture } = await installation(resources, 'connect-cloud')
  const { owner, org } = fixture
  await sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const deposit = await connectDeposit(sql, {
    org,
    epoch,
    actor: owner.subject,
    accountHash: hash('account'),
    at: Date.now() - 1000,
  })
  await deposit.credit(hash('payment'))
  await licenseConnect(sql, { epoch, fixture: { org } }, deposit.grant, deposit.agreement)
  const limit = (maximum: number) =>
    sql.query(
      "UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='monthly'",
      [org, maximum],
    )
  const month = async () =>
    (
      await sql.query<{ reserved: number; consumed: number }>(
        `SELECT coalesce(sum(c.reserved),0)::int AS reserved,coalesce(sum(c.consumed),0)::int AS consumed
         FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
         WHERE b.kind='organization' AND b.subject=$1 AND b.unit='cents' AND b.period='monthly'`,
        [org],
      )
    ).rows[0]
  const purchase = async (price: number) =>
    (
      await sql.query<{ sale: string | null }>(
        'SELECT billing.connect_purchase($1,$2,$3,$4,$5,$6,$7,2,$8,500) AS sale',
        [
          deposit.grant,
          deposit.installation,
          hash(deposit.grant),
          randomUUID(),
          hash(randomUUID()),
          price,
          1,
          org,
        ],
      )
    ).rows[0]!.sale
  assert.equal((await limit(150)).rowCount, 1)
  assert.equal(await purchase(151), null)
  const sale = await purchase(100)
  assert.ok(sale)
  assert.deepEqual(await month(), { reserved: 100, consumed: 0 })
  assert.equal(await purchase(51), null)
  const tag = hash('tag')
  assert.equal(
    await db.entry((tx) => connect.mark(tx, sale, deposit.grant, tag, hash('request'), [0, 60, 100])),
    true,
  )
  await db.entry((tx) =>
    connect.finish(tx, sale, {
      supplierTag: tag,
      supplierTask: randomUUID(),
      actualCents: 1,
      chargedCents: 60,
      delivered: 1,
      costUsd: '0.01',
      values: [
        {
          observedAt: Date.now(),
          volume: 40,
          difficulty: 25,
          competition: 0.2,
          cpc: {},
          intent: 'commercial',
          trend: [1],
        },
        // The supplier returned nothing for the second phrase.
        {},
      ],
    }),
  )
  // Only the captured part counts, the rest is free again.
  assert.deepEqual(await month(), { reserved: 0, consumed: 60 })
  assert.equal(await purchase(91), null)
  assert.ok(await purchase(90))
})
