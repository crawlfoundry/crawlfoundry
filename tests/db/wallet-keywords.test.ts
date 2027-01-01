import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { importKeywords, keyword, keywordOrderService } from '@crawlfoundry/core'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import type { Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder, warnAgreements } from '@crawlfoundry/core/worker'
import { revokeAgreement } from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation } from '../keyword-orders.ts'
import { metrics, rankings } from '../keyword-supplier.ts'

const day = 86400000

await test('one written agreement opens keyword figures and rankings, warns before it ends and closes them when it is revoked', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, owner, a, org, other, foreignOrg, rates, secret, origin, epoch, cash, wallet } =
    cloud
  let posts = 0
  const { simulate } = rankings()
  // The simulator names a flat price. Our tariff is 0.0006 USD per result page.
  const send: Transport = async (request) => {
    if (request.url.endsWith('/appendix/user_data')) return priceReply()
    if (request.method === 'POST') posts++
    if (request.url.includes('/keyword_overview/')) return metrics(request, { cost: 0.01212 })
    return (await simulate(request)).replaceAll('"cost":0.01', '"cost":0.0006')
  }
  const source = cloudKeywordSource(secret, origin, epoch, send)
  const orders = keywordOrderService(app, rates)
  const enabled = async () => (await orders.list(owner, a)).enabled
  const add = async (phrase: string) => {
    const { ids } = await importKeywords(orders.db, owner, a, {
      market: 'DE',
      language: 'de',
      device: 'mobile',
      engine: 'google',
      location: null,
      source: 'manual',
      list: null,
      maximumCents: 0,
      tracked: true,
      entries: [{ phrase, topic: null }],
    })
    return ids.map((id) => ({ id, version: 0 }))
  }
  const targets = await add('blumen')
  const quote = async (kind: 'metrics' | 'serp', at = targets, actor = owner) =>
    orders.quote(actor, a, {
      kind,
      depth: kind === 'serp' ? 10 : null,
      targets: await Promise.all(
        at.map(async ({ id }) => ({
          id,
          version: (await keyword(orders.db, owner, a, id)).entry.version,
        })),
      ),
      fresh: true,
    })
  const run = async (id: string) => {
    const job = KeywordDelivery.parse({ id, organizationId: org, workspaceId: a, v: 1 })
    await cash.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1 AND next_check_at>1', [
      id,
    ])
    return processKeywordOrder(worker, job, source)
  }

  assert.equal(await enabled(), false)
  const contract = {
    products: ['keywordMetrics'] as 'keywordMetrics'[],
    endsAt: Date.now() + 20 * day,
  }
  const short = await cloud.agree(contract)
  assert.equal(await enabled(), false)
  await cloud.sell(true)
  assert.equal(await enabled(), true)
  // The contract names no rankings, so nobody can buy them.
  await assert.rejects(quote('serp'), { code: 'not_configured' })

  // The operator hears of the end once per step, and not at all after a renewal.
  assert.equal(await warnAgreements(worker), 1)
  assert.equal(await warnAgreements(worker), 0)
  const full = await cloud.agree()
  assert.equal(await revokeAgreement(cash, epoch, short), true)
  assert.equal(await warnAgreements(worker), 0)

  const figures = await quote('metrics')
  assert.equal(figures.externalUsd, null)
  await orders.admit(owner, a, randomUUID(), confirmation(figures))
  assert.equal(await run(figures.id), 'completed')
  assert.deepEqual(await wallet(), { balance: 1000 - figures.maximumCents, reserved: 0 })

  // Cloud purchases and the operator's own provider allowance are separate.
  await cash.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
  const until = Date.now() + day
  const report = await operatorBoardService(app).figures(owner, { from: until - 2 * day, until })
  assert.partialDeepStrictEqual(
    report.products.find((row) => row.product === 'keywordMetrics'),
    {
      channel: 'cloud',
      revenueCents: figures.maximumCents,
      giftCents: 0,
      supplierCents: 2,
      marginCents: figures.maximumCents - 2,
      openCount: 0,
    },
  )
  const { rows: spent } = await cash.query("SELECT app.provider_spent('dataforseo',0) AS spent")
  assert.deepEqual(spent, [{ spent: '0' }])
  // Two pages for 0.0006 USD each cost the customer 0.18 cents, rounded up once.
  const before = (await wallet())!.balance
  const ranking = await quote('serp')
  assert.equal(ranking.maximumCents, 1)
  const key = randomUUID()
  await orders.admit(owner, a, key, confirmation(ranking))
  await orders.admit(owner, a, key, confirmation(ranking))
  assert.deepEqual(await wallet(), { balance: before, reserved: 1 })
  const sent = posts
  for (let i = 0; i < 4; i++) await run(ranking.id)
  assert.equal(posts, sent + 1)
  assert.deepEqual(await wallet(), { balance: before - 1, reserved: 0 })
  assert.deepEqual(await cloud.spent(ranking.id), [{ kind: 'paid', cents: 1 }])

  // Too little balance: the price is there, the purchase is not.
  await cash.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,$4,2,$5)", [
    org,
    randomUUID(),
    owner.subject,
    before - 1,
    Date.now(),
  ])
  const poor = await quote('serp')
  // The position is known now, so the price covers one possible second measurement.
  assert.equal(poor.recheck?.maximumCents, 1)
  assert.equal(poor.maximumCents, 2)
  await assert.rejects(orders.admit(owner, a, randomUUID(), confirmation(poor)), {
    code: 'limit_reached',
  })
  await cash.query(
    `SELECT billing.purchase_settle($1,'audit',source_id,0,$2) FROM billing.ledger_event
     WHERE kind='reserve' AND source='audit'`,
    [org, Date.now()],
  )

  await assert.rejects(quote('serp', targets, other), {
    code: 'not_found',
  })
  assert.deepEqual(await wallet(foreignOrg), { balance: 0, reserved: 0 })

  // Revoking between the order and the first request costs nobody anything.
  const waiting = await quote('serp', await add('tulpen'))
  await orders.admit(owner, a, randomUUID(), confirmation(waiting))
  assert.equal(await revokeAgreement(cash, epoch, full), true)
  await run(waiting.id)
  assert.equal(posts, sent + 1)
  assert.deepEqual(await wallet(), { balance: before - 1, reserved: 0 })
  assert.equal(await enabled(), false)

  const users = operatorUserService(app, origin)
  const gift = { requestId: randomUUID(), reason: 'Kulanz', cents: 100 }
  await Promise.all([users.credit(owner, org, gift), users.credit(owner, org, gift)])
  assert.deepEqual(await wallet(), { balance: before + 99, reserved: 0 })
  const proof = await cash.query(
    'SELECT kind,cents,billing.funding_proof(organization_id,id) AS valid FROM billing.ledger_event WHERE id=$1',
    [gift.requestId],
  )
  assert.deepEqual(proof.rows, [{ kind: 'gift', cents: 100, valid: true }])
})
