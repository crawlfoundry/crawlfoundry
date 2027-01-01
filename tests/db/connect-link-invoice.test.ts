// The supplier's invoice against the sales of lasting links, in a real cloud
// database with a simulated supplier. No outside network, no purchases.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { connect, connectLinks, monthlyUsage, readFunds } from '@crawlfoundry/database'
import { checkRequest } from '../../packages/core/src/connect-relay/catalogue.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { purchases } from '../../packages/core/src/connect-relay/purchase.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { askOpenRouterVisibility } from '../../packages/core/src/providers/visibility-openrouter.ts'
import { secret } from '../../tools/postgres.ts'
import { connectDeposit, installation } from '../connect-installation.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { finishedCheck } from './connect-check-fixture.ts'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const config = relayConfig({
  cloud: 'https://app.crawlfoundry.com',
  key: exportKey(identity().privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: { apiKey: 'simulated-simulated' },
})
const search = (keyword: string) => ({
  keyword,
  location_code: 2276,
  language_code: 'de',
  device: 'desktop',
  depth: 10,
  max_crawl_pages: 1,
  tag: hash(randomUUID()),
  priority: 1,
  resolve_poisoned_results: false,
  load_async_ai_overview: false,
})
// The request the adapter really sends for one question to a model.
async function question() {
  let body: unknown
  await askOpenRouterVisibility(
    { apiKey: 'simulated-simulated' },
    { id: randomUUID(), text: 'Welches Tool?', brand: 'Demo', market: 'DE', language: 'de' } as never,
    randomUUID(),
    () => Promise.resolve(true),
    (request) => {
      body = JSON.parse(request.body!)
      return Promise.reject(new Error('only listening'))
    },
  ).catch(() => undefined)
  return { path: 'chat/completions', body }
}

type Item = {
  provider: 'dataforseo' | 'openrouter'
  externalId: string
  amountUsd: string
  baseFeeUsd?: string
}

await test('a supplier invoice is checked against the sales of a lasting link', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const { db, sql, epoch, fixture, call } = await installation(stack, 'connect-cloud', secret())
  const { owner, org, foreignOrg, other, a: workspace } = fixture
  await sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const at = Date.now() - 10
  const deposit = await connectDeposit(sql, {
    org,
    epoch,
    actor: owner.subject,
    accountHash: hash('former account'),
    at,
  })
  await deposit.credit(secret())

  // One order of the former kind, sold before the installation switched to a link.
  const former = await deposit.reserve()
  const invoice = {
    supplierTag: secret(),
    supplierTask: randomUUID(),
    actualCents: 2,
    costUsd: '0.01428',
  }
  assert.equal(
    await db.entry((tx) =>
      connect.mark(tx, former, deposit.grant, invoice.supplierTag, secret(), [0, 200, 400]),
    ),
    true,
  )
  await db.entry((tx) => connect.finish(tx, former, { ...invoice, chargedCents: 0, delivered: 0 }))

  for (const [supplier, sold] of [
    ['dataforseo', ['organic', 'keywordMetrics']],
    ['openrouter', ['visibility']],
  ] as const) {
    await sql.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
       VALUES($1,'connect',$2,$3,$4,'{connect,wallet,app,export}',$5,$6,$7,$7)`,
      [epoch, supplier, config.accounts[supplier], sold, 'test-' + supplier, hash(supplier), at],
    )
    await sql.query("SELECT billing.set_purchase_channel('connect',$1,true,'test')", [supplier])
  }

  type Caller = connectLinks.Caller
  const credential = (grant: string) =>
    sql.query('INSERT INTO billing.connect_credential VALUES($1,$2,1,$3,$4)', [
      hash(grant),
      grant,
      'spki-'.padEnd(44, '.'),
      at,
    ])
  const link = async (label: string, team = org, person = owner.subject): Promise<Caller> => {
    const caller = { link: randomUUID(), installation: randomUUID(), epoch: randomUUID() }
    await sql.query(
      `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
         price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
       SELECT $1,'cloud',$2,user_id,incarnation,$3,$4,$5,2,$6,$6,2,100000,$7,'https://link.example',$8
       FROM app.membership WHERE organization_id=$2 AND user_id=$9`,
      [
        caller.link,
        team,
        epoch,
        caller.installation,
        hash(caller.link),
        at,
        label,
        caller.epoch,
        person,
      ],
    )
    await credential(caller.link)
    return { ...caller, key: hash(caller.link) }
  }

  // Everything the supplier charged goes on its invoice, whatever became of it.
  let billed: Item[] = []
  let costs: string[] = []
  let gone = false
  const network = (request: ProviderRequest) => {
    if (request.method === 'GET') return Promise.resolve(priceReply(1000))
    if (gone) return Promise.reject(new Error('connection lost'))
    if (request.url.endsWith('chat/completions')) {
      const id = 'gen-' + randomUUID(),
        cost = costs.shift()!
      billed.push({ provider: 'openrouter', externalId: id, amountUsd: cost })
      return Promise.resolve(`{"id":"${id}","usage":{"cost":${cost}}}`)
    }
    const tasks = (JSON.parse(request.body!) as { tag: string }[]).map(({ tag }) => {
      const id = randomUUID()
      billed.push({ provider: 'dataforseo', externalId: id, amountUsd: '0.0006', baseFeeUsd: '0' })
      return `{"id":"${id}","status_code":20100,"cost":0.0006,"data":{"tag":"${tag}"}}`
    })
    const total = sumUsd(tasks.map(() => '0.0006'))
    return Promise.resolve(`{"status_code":20000,"cost":${total},"tasks":[${tasks.join(',')}]}`)
  }
  const store = connectLinks.relayStore(db)
  const relay = purchases({
    config,
    db,
    store,
    supplier: supplierAccount(config, network),
    patience: 400,
  })
  type Request = { path: string; body: unknown }
  async function open(caller: Caller, product: string, usd: string) {
    const offer = relay.price({ action: 'price', usd: [usd] })
    assert.ok('maximumCents' in offer)
    const operation = randomUUID()
    const cents = offer.maximumCents[0]!
    assert.deepEqual(
      await relay.open(caller, 'active', {
        action: 'open',
        operation,
        product,
        supplier: product === 'visibility' ? 'openrouter' : 'dataforseo',
        usd,
        maximumCents: cents,
        priceVersion: 2,
      }),
      { state: 'open' },
    )
    return { operation, cents, saleId: (await store.sale(caller, operation))!.saleId }
  }
  async function sell(caller: Caller, product: string, requests: Request[]) {
    const seller = product === 'visibility' ? 'openrouter' : 'dataforseo'
    const order = await open(
      caller,
      product,
      sumUsd(requests.map(({ path, body }) => checkRequest(product, seller, path, body)!.maximumUsd)),
    )
    const states = []
    for (const [i, request] of requests.entries())
      states.push(
        (
          await relay.send(caller, 'active', {
            action: 'send',
            operation: order.operation,
            part: i + 1,
            ...request,
          })
        ).state,
      )
    return { ...order, states }
  }
  const close = (caller: Caller, operation: string) =>
    relay.close(caller, { action: 'close', operation })

  const scope = {
    organization: org,
    workspace,
    fromMs: at - 1000,
    untilMs: Date.now() + 3_600_000,
  }
  const cmd = { action: 'check-invoice', email: 'owner@demo.example', ...scope } as const
  const check = async (grant: string, items = billed) =>
    compareInvoice(
      Invoice.parse({
        ...scope,
        grant,
        currency: 'USD',
        totalUsd: sumUsd(items.map((i) => i.amountUsd)),
        items,
      }),
      await call({ ...cmd, grant }),
    )
  type Report = Awaited<ReturnType<typeof check>>
  const issues = (report: Report, saleId?: string) =>
    report.findings.filter((f) => !saleId || f.order === hash(saleId)).map((f) => f.issue)
  const row = (report: Report, saleId: string) => report.orders.filter((o) => o.ref === hash(saleId))

  let main = await link('Agentur Nord')
  await suite.test('several answers: each on the invoice, one rounded price', async () => {
    costs = ['0.0041', '0.0042', '0.0043']
    const ask = await question()
    const order = await sell(main, 'visibility', [ask, ask, ask])
    assert.deepEqual(order.states, ['answered', 'answered', 'answered'])
    const closed = await close(main, order.operation)
    assert.ok(closed.state === 'completed')
    // 0.0126 USD at 0.9 and our margin are 1.59 cents. Three rounded answers would be 3.
    assert.equal(closed.chargedCents, 2)
    assert.equal(billed.length, 3)
    const report = await check(main.link)
    assert.deepEqual(report.findings, [])
    assert.equal(report.matched, true)
    assert.equal(report.orders.length, 1)
    assert.partialDeepStrictEqual(row(report, order.saleId), [
      {
        source: 'connect',
        internalUsd: '0.0126',
        invoicedUsd: '0.0126',
        operatorCents: 2,
        walletReservedCents: order.cents,
        walletCapturedCents: 2,
        walletReleasedCents: order.cents - 2,
        walletOpenCents: 0,
      },
    ])
    const missing = await check(main.link, billed.slice(1))
    assert.deepEqual(issues(missing, order.saleId), ['missing_invoice'])
  })

  await suite.test('two tasks of one request, and an answer lost on our side', async () => {
    const order = await sell(main, 'organic', [
      { path: products.serp.path, body: [search('seo'), search('tool')] },
    ])
    assert.equal((await close(main, order.operation)).state, 'completed')
    assert.equal(billed.length, 5)

    const lost = await open(main, 'keywordMetrics', '0.01212')
    await store.partOpen(main, {
      operation: lost.operation,
      n: 1,
      hash: hash('body'),
      path: products.metrics.path,
      tags: [hash('tag')],
      maximumUsd: '0.01212',
    })
    const receipt = { id: randomUUID(), usd: '0.01212', base: '0.012' }
    await store.partClose(lost.saleId, 1, 'failed', '0.01212', [receipt], null)
    assert.equal((await close(main, lost.operation)).state, 'failed')
    billed.push({
      provider: 'dataforseo',
      externalId: receipt.id,
      amountUsd: receipt.usd,
      baseFeeUsd: receipt.base,
    })
    const report = await check(main.link)
    assert.deepEqual(report.findings, [])
    assert.partialDeepStrictEqual(row(report, order.saleId), [{ internalUsd: '0.0012' }])
    assert.partialDeepStrictEqual(row(report, lost.saleId), [
      { internalUsd: '0.01212', walletCapturedCents: 0, walletReleasedCents: lost.cents },
    ])
    const free = await open(main, 'organic', '0.0006')
    assert.equal((await close(main, free.operation)).state, 'failed')
    assert.deepEqual(row(await check(main.link), free.saleId), [], 'nothing was sent, nothing to check')
  })

  await suite.test('a wrong receipt or price is named', async () => {
    const { rows } = await sql.query<{ sale_id: string; receipts: { usd: string }[] }>(
      "SELECT sale_id,receipts FROM billing.connect_part WHERE receipts->0->>'usd'='0.0041'",
    )
    const { sale_id: sale, receipts } = rows[0]!
    const write = (value: unknown) =>
      sql.query(
        "UPDATE billing.connect_part SET receipts=$2 WHERE sale_id=$1 AND receipts->0->>'id'=$3",
        [sale, JSON.stringify(value), (receipts[0] as { id?: string }).id],
      )
    await write([{ ...receipts[0], usd: '0.004' }])
    assert.deepEqual(new Set(issues(await check(main.link), sale)), new Set(['receipt', 'amount']))
    await write(receipts)
    await sql.query('UPDATE billing.connect_sale SET charged=3 WHERE id=$1', [sale])
    assert.ok(issues(await check(main.link), sale).includes('conversion'))
    await sql.query('UPDATE billing.connect_sale SET charged=2 WHERE id=$1', [sale])
    assert.equal((await check(main.link)).matched, true)
  })

  await suite.test('still complete after a new key, a disconnection and a restore', async () => {
    assert.equal(await store.rotate(main, hash('next'), 'next-'.padEnd(44, '.')), 'renewed')
    main = { ...main, key: hash('next') }
    costs = ['0.0051']
    const order = await sell(main, 'visibility', [await question()])
    assert.equal((await close(main, order.operation)).state, 'completed')
    const before = await call({ ...cmd, grant: main.link })
    const report = await check(main.link)
    assert.equal(report.matched, true)
    assert.equal(report.orders.length, 4)
    assert.equal(await store.leave(main), 'changed')
    assert.deepEqual(await call({ ...cmd, grant: main.link }), before)
    await sql.query('ALTER TABLE billing.connect_grant DISABLE TRIGGER connect_side_bound')
    await sql.query('UPDATE billing.connect_grant SET epoch=gen_random_uuid() WHERE id=$1', [main.link])
    await sql.query('ALTER TABLE billing.connect_grant ENABLE TRIGGER connect_side_bound')
    assert.deepEqual(await call({ ...cmd, grant: main.link }), before)
  })

  await suite.test('only the operator sees sales, and only of the own organization', async () => {
    const foreign = await link('Fremd', foreignOrg, other.subject)
    await assert.rejects(call({ ...cmd, grant: foreign.link }), /scope mismatch/)
    await assert.rejects(
      call({ ...cmd, organization: foreignOrg, grant: foreign.link }),
      /Organization mismatch/,
    )
    await assert.rejects(
      call({ ...cmd, email: 'other@demo.example', grant: main.link }),
      /installation owner/,
    )
    // Without a connection the check names those that sold in this period.
    assert.partialDeepStrictEqual(await call(cmd), {
      orders: [],
      connections: [{ grant: main.link, label: 'Agentur Nord' }],
    })
  })

  await suite.test('uncollected texts and agent turns still need their supplier receipts', async () => {
    const own = await link('Texte')
    billed = []
    for (const product of ['text', 'agent']) {
      const { operation, saleId } = await open(own, 'visibility', '0.01')
      await store.partOpen(own, {
        operation,
        n: 1,
        hash: hash('question'),
        path: 'chat/completions',
        tags: [],
        maximumUsd: '0.01',
      })
      const id = 'gen-' + randomUUID()
      const usd = '0.004'
      await store.partClose(saleId, 1, 'answered', usd, [{ id, usd, base: null }], '{}')
      await sql.query('UPDATE billing.connect_sale SET product=$2 WHERE id=$1', [saleId, product])
      assert.partialDeepStrictEqual(await close(own, operation), { state: 'failed', chargedCents: 0 })
      billed.push({ provider: 'openrouter', externalId: id, amountUsd: usd })
      assert.deepEqual((await check(own.link)).findings, [])
      await sql.query('UPDATE billing.connect_part SET served_at=closed_at WHERE sale_id=$1', [saleId])
      assert.ok(issues(await check(own.link), saleId).includes('receipt'))
      await sql.query('UPDATE billing.connect_part SET served_at=NULL WHERE sale_id=$1', [saleId])
    }
  })

  await suite.test('an unclear purchase stays unclear', async () => {
    const own = await link('Agentur West')
    billed = []
    gone = true
    const order = await sell(own, 'visibility', [await question()])
    gone = false
    assert.deepEqual(order.states, ['pending'])
    const waiting = await check(own.link)
    assert.deepEqual(new Set(issues(waiting)), new Set(['pending', 'unknown']))
    assert.partialDeepStrictEqual(row(waiting, order.saleId), [
      { internalUsd: null, invoicedUsd: null, walletOpenCents: order.cents },
    ])
    await store.partClose(order.saleId, 1, 'lost', null, [], null)
    assert.equal((await close(own, order.operation)).state, 'unresolved')
    const unresolved = await check(own.link)
    assert.deepEqual(new Set(issues(unresolved)), new Set(['pending', 'unknown']))
    assert.partialDeepStrictEqual(row(unresolved, order.saleId), [
      { internalUsd: null, walletCapturedCents: 0, walletReleasedCents: order.cents },
    ])
  })

  await suite.test('a former pairing that became a link keeps both kinds of sales', async () => {
    billed = [{ provider: 'dataforseo', externalId: invoice.supplierTask, amountUsd: '0.01428' }]
    const before = await check(deposit.grant)
    assert.equal(before.matched, true)
    assert.equal(before.orders.length, 1)
    const peer = randomUUID()
    await sql.query(
      `UPDATE billing.connect_grant SET term=2,expires_at=NULL,monthly_limit=1000,daily_limit=NULL,label='Alt',
         origin='https://old.example',peer_epoch=$2 WHERE id=$1`,
      [deposit.grant, peer],
    )
    await credential(deposit.grant)
    const caller = {
      link: deposit.grant,
      installation: deposit.installation,
      key: hash(deposit.grant),
      epoch: peer,
    }
    const order = await sell(caller, 'organic', [{ path: products.serp.path, body: [search('seo')] }])
    assert.equal((await close(caller, order.operation)).state, 'completed')
    const report = await check(deposit.grant)
    assert.deepEqual(report.findings, [])
    assert.equal(report.orders.length, 2)
  })

  await suite.test('one invoice with domain checks and a sale holds every order once', async () => {
    billed = []
    const own = await link('Agentur Süd')
    const order = await sell(own, 'organic', [{ path: products.serp.path, body: [search('seo')] }])
    assert.equal((await close(own, order.operation)).state, 'completed')
    const actor = owner.subject
    const site = await finishedCheck(sql, { org, actor, site: workspace })
    const free = await finishedCheck(sql, { org, actor, site: null })
    const invoice: Item[] = [...billed, site.item, free.item]
    const compare = async (extra: { grant?: string; checks?: true }, items: Item[]) =>
      compareInvoice(
        Invoice.parse({
          ...scope,
          ...extra,
          currency: 'USD',
          totalUsd: sumUsd(items.map((i) => i.amountUsd)),
          items,
        }),
        await call({ ...cmd, ...extra }),
      )
    const found: string[] = []
    for (const [extra, items, source, id] of [
      [{ grant: own.link }, billed, 'connect', order.saleId],
      [{}, [site.item], 'check', site.id],
      [{ checks: true }, [free.item], 'check', free.id],
    ] as const) {
      const report = await compare(extra, [...items])
      assert.deepEqual(report.findings, [])
      assert.deepEqual(
        report.orders.map((o) => [o.source, o.ref]),
        [[source, hash(id)]],
      )
      found.push(...report.orders.map((o) => o.ref))
      // Read against the whole invoice, only the lines of the other two parts are left over.
      const { findings } = await compare(extra, invoice)
      assert.deepEqual(
        findings.map((f) => f.issue),
        ['missing_receipt', 'missing_receipt'],
      )
    }
    assert.equal(new Set(found).size, 3)

    // The sale is named in the bookings of the payer and is no work for a customer.
    const { bookings } = await db.read(owner, (tx) => readFunds(tx, org))
    const booked = bookings.filter((row) => row.reference === order.saleId)
    assert.ok(booked.length > 1)
    assert.ok(booked.every((row) => row.purpose === 'connect' && row.domain === null))
    await sql.query("UPDATE app.customer SET name='Kunde' WHERE id=$1", [fixture.customerA])
    const { lines } = await db.read(owner, (tx) =>
      monthlyUsage(tx, org, {
        customerId: fixture.customerA,
        month: new Date().toISOString().slice(0, 7),
        markupBps: 0,
      }),
    )
    assert.deepEqual(
      lines.map((row) => [row.service, row.basis, row.count]),
      [['market', 'direct', 1]],
    )
  })
})
