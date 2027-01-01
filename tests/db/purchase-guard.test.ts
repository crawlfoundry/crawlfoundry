// The last check before money is reserved. The rows below are the smallest valid
// orders. How real orders reach the balance is covered by the wallet-*.test.ts files,
// single approvals of keyword orders by cloud-metrics*.test.ts.
import assert from 'node:assert/strict'
import { releaseTexts } from './connect-link-fixture.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { Client } from 'pg'
import type { KeywordQuote, Measurement } from '@crawlfoundry/contracts/keyword-orders'
import { importKeywords, keyword, keywordOrderService } from '@crawlfoundry/core'
import { confirmation } from '../keyword-orders.ts'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { routedModels } from '../../packages/core/src/providers/visibility-models.ts'
import { supplierOf } from '../../packages/core/src/visibility-terms.ts'
import {
  limitConnect,
  purchaseProducts,
  revokeAgreement,
  setPurchaseChannel,
  type SupplierAgreement,
} from '../../packages/database/src/purchase-channel.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { agreedCloud } from '../cloud-purchase.ts'

const digest = 'a'.repeat(64)
type Cloud = Awaited<ReturnType<typeof agreedCloud>>

async function insert(db: Client, table: string, row: Record<string, unknown>) {
  const names = Object.keys(row)
  await db.query(
    `INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map((_name, i) => '$' + (i + 1)).join(',')})`,
    Object.values(row).map((value) =>
      typeof value === 'object' && value !== null ? JSON.stringify(value) : value,
    ),
  )
}

const connectTerms: Pick<SupplierAgreement, 'channel' | 'uses'> = {
  channel: 'connect',
  uses: ['connect', 'wallet', 'app', 'export'],
}

async function connectTexts({ cash, org, owner, epoch, profile }: Cloud, now: number) {
  await releaseTexts(cash)
  await cash.query(
    "SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',policy,true) FROM app.installation",
    [epoch],
  )
  await limitConnect(cash, 100, 'operator')
  await setPurchaseChannel(cash, {
    channel: 'connect',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const grant = randomUUID()
  await cash.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,
       key_hash,price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
     SELECT $1,'cloud',organization_id,user_id,incarnation,$2,gen_random_uuid(),$3,2,$4,$4,2,100,
       'Test','https://site.example',gen_random_uuid()
     FROM app.membership WHERE organization_id=$5 AND user_id=$6`,
    [grant, epoch, digest, now, org, owner.subject],
  )
  // Both sales reserve the same product. Only the part names the kind of text.
  const sale = async (path: 'text/brief' | 'text/review') => {
    const id = randomUUID()
    await insert(cash, 'billing.connect_sale', {
      id,
      grant_id: grant,
      operation_id: randomUUID(),
      fingerprint: fingerprint(id),
      maximum: 10,
      exposure: 8,
      sent_at: now,
      touched_at: now,
      state: 'sent',
      product: 'text',
      supplier: 'openrouter',
      account_hash: profile,
      offer: { externalUsd: '0.08' },
    })
    await cash.query(
      `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,review_at)
       VALUES($1,1,$2,$3,'{}',0.08,'sent',$4,$5)`,
      [id, fingerprint(path), path, now, now + 240000],
    )
    return id
  }
  return { brief: await sale('text/brief'), review: await sale('text/review') }
}

// Both the offer and the reservation require the authenticated application session.
async function keywordPurchases(cloud: Cloud) {
  const { app, owner, a, rates, cash, epoch } = cloud
  const service = keywordOrderService(app, rates)
  const { ids } = await importKeywords(service.db, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: true,
    entries: ['garden', 'orchard', 'flower', 'tree'].map((phrase) => ({ phrase, topic: null })),
  })
  const quotes = new Map<string, KeywordQuote>()
  const quote = async (kind: Measurement) => {
    const id = ids[quotes.size]!
    const version = (await keyword(service.db, owner, a, id)).entry.version
    const offer = await service.quote(owner, a, {
      kind,
      depth: kind === 'metrics' ? null : 10,
      targets: [{ id, version }],
      fresh: true,
    })
    assert.ok(offer.maximumCents > 0)
    quotes.set(offer.id, offer)
    return offer.id
  }
  const agreement = await cloud.agree({ products: ['keywordMetrics', 'organic'] })
  const metrics = await quote('metrics')
  const serp = await quote('serp')
  const tracking = await quote('tracking')
  assert.ok(await revokeAgreement(cash, epoch, agreement))

  // Roll back the reservation and its queue entry together, just like the ledger probes.
  const rollback = new Error('Rollback keyword reservation')
  const reserve = async (id: string) => {
    const offer = quotes.get(id)
    assert.ok(offer)
    try {
      await app.write(owner, async (tx, queue) => {
        const orders = keywordOrderService({ ...app, write: (_, run) => run(tx, queue) }, rates)
        const order = await orders.admit(owner, a, randomUUID(), confirmation(offer))
        assert.equal(order.state, 'queued')
        throw rollback
      })
    } catch (error) {
      if (error === rollback) return true
      assert.equal((error as { code?: string }).code, 'forbidden')
      return false
    }
    assert.fail('Reservation committed')
  }
  return { metrics, serp, tracking, quote, reserve, quotes }
}

// One order of every kind that reserves money, with the one product it buys.
async function everyOrder(cloud: Cloud, keywords: Keywords) {
  const { cash, org, a, owner, epoch, profile, rates, scope } = cloud
  const now = Date.now()
  const actor = owner.subject
  const place = { workspace_id: a, organization_id: org, customer_id: scope.customer }
  const order = {
    ...place,
    epoch,
    actor,
    session_hash: digest,
    access_stamp: 'access',
    modules_stamp: 'modules',
    scope_key: profile,
    state: 'quoted',
    price: 10,
    price_version: 2,
    created_at: now,
    expires_at: now + 300000,
  }
  const market = async (kind: string, organization_id = org) => {
    const id = randomUUID()
    const row = { ...order, id, organization_id, kind, purchase_key: fingerprint(id), plan: {} }
    await insert(cash, 'jobs.market_order', row)
    return id
  }
  const run = randomUUID()
  await cash.query(
    `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,created_by,created_at,updated_at)
     VALUES($1,$2,$3,1,'["Kaffee"]','DE','de','{base}',$4,$5,$5)`,
    [run, a, org, actor, now],
  )
  // With a research, or without one for data that belongs to the website alone.
  const discovery = async (kind: string, products: string[] = []) => {
    const id = randomUUID()
    await insert(cash, 'data.discovery_task', {
      ...place,
      id,
      run_id: kind === 'metrics' ? run : null,
      kind,
      state: 'quoted',
      plan: {
        binding: { accountHash: profile },
        requests: products.map((product) => ({ product, targets: ['firma.example'] })),
      },
      maximum_cents: 10,
      actor,
      created_at: now,
      expires_at: now + 300000,
    })
    return id
  }

  const areaRun = async (surface: 'organic' | 'maps', config: object, points = 9) => {
    const [schedule, id] = [randomUUID(), randomUUID()]
    await insert(cash, 'jobs.area_schedule', {
      ...place,
      id: schedule,
      epoch,
      actor,
      access_stamp: 'access',
      modules_stamp: 'modules',
      config: {
        market: 'DE',
        language: 'de',
        engine: 'google',
        keywords: ['garden'],
        devices: ['mobile'],
        ...config,
      },
      points_count: points,
      units_per_run: points,
      cadence: 'daily',
      maximum_runs: 1,
      created_at: now,
      updated_at: now,
      approved_rates: rates,
    })
    await insert(cash, 'jobs.area_run', {
      ...place,
      id,
      schedule_id: schedule,
      epoch,
      approval_hash: digest,
      slot_at: now,
      accepted_at: now,
      maximum_cents: 10,
      next_check: now,
      surface,
    })
    return id
  }
  const grid = {
    location: 'Berlin Mitte',
    center: { lat: 52.51, lon: 13.4 },
    radiusM: 2000,
    grid: 'ring9',
    depth: 10,
  }
  const area = await areaRun('organic', grid)
  // The same grid on Google Maps and the search for a business. Both share the source of the
  // organic grid, only the product tells them apart.
  const maps = { surface: 'maps', depth: 20 }
  const mapsGrid = await areaRun('maps', {
    ...grid,
    ...maps,
    business: { id: randomUUID(), cid: '1001', placeId: null, name: 'Test' },
  })
  const mapsSearch = await areaRun(
    'maps',
    { ...maps, grid: 'point', place: { code: 1004234, name: 'Teststadt' } },
    1,
  )

  const prompt = randomUUID()
  await insert(cash, 'data.document', {
    workspace_id: a,
    id: prompt,
    kind: 'prompt',
    title: 'Test',
    body: { text: 'Test', market: 'DE', language: 'de' },
    fingerprint: digest,
    created_at: now,
    updated_at: now,
  })
  const answer = async (provider: string) => {
    const id = randomUUID()
    await insert(cash, 'data.visibility_run', {
      id,
      workspace_id: a,
      prompt,
      request: randomUUID(),
      actor,
      authority: digest,
      profile: digest,
      model: 'test-model',
      provider,
      started_at: now,
      // Google answers are not sold one by one yet (billing.guard_visibility_wallet).
      maximum_cents: provider.startsWith('google') ? 0 : 10,
      price_version: 2,
    })
    return id
  }
  const exploration = async (...providers: string[]) => {
    const id = randomUUID()
    await cash.query(
      `INSERT INTO data.visibility_exploration(id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,
         market,language,providers,maximum_cents,created_at)
       VALUES($1,$2,$3,$4,$5,gen_random_uuid(),'Test','Test','DE','de',$6,10,$7)`,
      [
        id,
        a,
        org,
        scope.customer,
        actor,
        JSON.stringify(providers.map((provider) => ({ provider, maximumCents: 0 }))),
        now,
      ],
    )
    return id
  }
  const [batch, rest] = [randomUUID(), randomUUID()]
  await insert(cash, 'jobs.visibility_batch', {
    id: batch,
    rest_id: rest,
    source: 'manual',
    organization_id: org,
    workspace_id: a,
    actor,
    request: randomUUID(),
    payer: 'wallet',
    price_version: 2,
    markup: 1.5,
    maximum_cents: 10,
    budget_micros: 100000,
    measured_at: now,
  })
  const appBatch = randomUUID()
  await insert(cash, 'jobs.visibility_batch', {
    id: appBatch,
    rest_id: randomUUID(),
    source: 'manual',
    organization_id: org,
    workspace_id: a,
    actor,
    request: randomUUID(),
    payer: 'wallet',
    price_version: 2,
    markup: 1.5,
    maximum_cents: 10,
    budget_micros: 100000,
    measured_at: now,
    account_hash: profile,
  })
  // The questions of a run say what it buys: first the waiting ones, the rest those without a receipt.
  for (const [run, provider, state] of [
    [batch, 'openai', 'waiting'],
    [batch, 'anthropic', 'unresolved'],
    [appBatch, 'chatgpt_app', 'waiting'],
  ] as const)
    await insert(cash, 'jobs.visibility_ask', {
      run_id: run,
      prompt: randomUUID(),
      provider,
      model: 'test-model',
      supplier: state === 'waiting' ? null : 'openrouter',
      state,
      maximum_micros: 10,
      touched_at: now,
    })

  const agent = randomUUID()
  await cash.query(
    `INSERT INTO app.agent(id,organization_id,type,role,instructions,work_types,pace,state,budget_cents,model_policy,revision,
       created_by,created_at) VALUES($1,$2,'watcher','watcher','','{}','daily','active',100,'auto',1,$3,1)`,
    [agent, org, 'user:' + actor],
  )
  const work = async (wake: string | null) => {
    const id = randomUUID()
    await insert(cash, 'jobs.agent_run', {
      ...place,
      id,
      agent_id: agent,
      wake_id: wake,
      environment: 'crawlfoundry',
      runner: 'platform',
      provider: 'crawlfoundry',
      model: 'test-model',
      chosen_by: 'user',
      state: 'queued',
      actor: 'agent:' + agent,
      request: randomUUID(),
      playbook_version: '1',
      knowledge_version: '1',
      input_digest: digest,
      maximum_cents: 10,
      price_version: 2,
      created_at: now,
    })
    return id
  }
  // Work the seller approved for this website, as billing.reserve_instruction finds it.
  const approvedWork = async () => {
    const [wake, seller] = [randomUUID(), randomUUID()]
    await insert(cash, 'jobs.task_wake', {
      id: wake,
      organization_id: org,
      workspace_id: a,
      target_agent: agent,
      by_actor: 'user:' + actor,
      reason: 'user_start_now',
      requested_at: now,
    })
    await cash.query(
      `INSERT INTO billing.agent_seller SELECT $1,$2,f.id,'{}',$3,$4,$5,NULL
       FROM billing.cloud_approval f WHERE f.organization_id=$6 AND f.revoked_at IS NULL`,
      [seller, a, actor, now, now + 60000, org],
    )
    await cash.query(`INSERT INTO billing.agent_instruction VALUES($1,$2,gen_random_uuid(),'{}',$3)`, [
      wake,
      seller,
      now + 60000,
    ])
    return { id: await work(wake), seller }
  }
  await cash.query(
    `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
     VALUES (1004234,'DE','Teststadt,Testland,Germany','City','teststadt',true,true,'2026-12-01')`,
  )
  const volume = randomUUID()
  await insert(cash, 'jobs.local_volume_order', {
    ...order,
    id: volume,
    market: 'DE',
    language: 'de',
    place: 1004234,
    phrases: JSON.stringify([{ key: 'garden', phrase: 'garden' }]),
    ordered: 1,
    plan: { simulated: false },
  })
  // A conversation names the key it was sold with.
  await insert(cash, 'app.provider_setting', {
    kind: 'openrouter',
    settings: {},
    sealed: 'simulation-only',
    version: 1,
    grant_id: chatGrant,
    updated_at: now,
  })
  const conversation = randomUUID()
  await insert(cash, 'billing.chat_sale', {
    ...place,
    chat_id: conversation,
    actor,
    terms: { grantId: chatGrant },
    maximum_cents: 10,
    created_at: now,
    holds: '[]',
  })
  const texts = await connectTexts(cloud, now)
  const orders: [source: string, id: string, product: Product][] = [
    ['market', await market('domainSnapshot'), 'domainSnapshot'],
    ['market', await market('marketLinks'), 'marketLinks'],
    ['keyword', keywords.metrics, 'keywordMetrics'],
    ['keyword', keywords.serp, 'organic'],
    ['keyword', keywords.tracking, 'organic'],
    ['discovery', await discovery('metrics'), 'keywordDiscovery'],
    ['discovery', await discovery('search_trends'), 'keywordDiscovery'],
    ['discovery', await discovery('target_check', ['bulkTraffic']), 'domainSnapshot'],
    ['discovery', await discovery('target_check', ['bulkRanks']), 'marketLinks'],
    ['discovery', await discovery('business_profiles'), 'businessProfiles'],
    ['discovery', await discovery('business_reviews'), 'businessProfiles'],
    ['area', area, 'area'],
    ['area', mapsGrid, 'areaMaps'],
    ['area', mapsSearch, 'areaMaps'],
    ['visibility', await answer('anthropic'), 'visibility'],
    ['visibility', await exploration('perplexity'), 'visibility'],
    ['visibility', batch, 'visibility'],
    ['visibility', rest, 'visibility'],
    ['visibility', appBatch, 'visibility_app'],
    ['agent', await work(null), 'agent'],
    ['chat', conversation, 'chat'],
    ['local_volume', volume, 'localKeywordMetrics'],
    ['connect', texts.brief, 'text'],
    ['connect', texts.review, 'text'],
  ]
  return { orders, market, discovery, answer, exploration, approvedWork }
}

type Product = (typeof purchaseProducts)[number]
const chatGrant = randomUUID()
function termsFor(product: Product): Partial<SupplierAgreement> {
  return {
    products: [product],
    ...(['agent', 'chat', 'visibility', 'text'].includes(product) && {
      supplier: 'openrouter' as const,
    }),
    ...(product === 'text' && connectTerms),
    ...(product === 'chat' && {
      accountHash: fingerprint(JSON.stringify(['openrouter/v1', chatGrant])),
    }),
  }
}

type Keywords = Awaited<ReturnType<typeof keywordPurchases>>

// Admission locks the website. Run it before the other rows hold foreign key locks on it.
async function keywordChecks(cloud: Cloud, keywords: Keywords) {
  const { cash, epoch } = cloud
  const allowed = async () => {
    const ids = new Set<string>()
    for (const id of keywords.quotes.keys()) if (await keywords.reserve(id)) ids.add(id)
    return ids
  }
  const results = new Map<Product | undefined, Set<string>>()
  results.set(undefined, await allowed())
  for (const product of purchaseProducts) {
    const id = await cloud.agree(termsFor(product))
    results.set(product, await allowed())
    assert.ok(await revokeAgreement(cash, epoch, id))
  }
  // A follow-up order for the same product and account, after the first one ended.
  const agreement = await cloud.agree(termsFor('keywordMetrics'))
  assert.equal(await keywords.reserve(keywords.metrics), true)
  await cash.query(
    "UPDATE jobs.keyword_order SET state='completed',settled_at=$2,charged=0 WHERE id=$1",
    [keywords.metrics, Date.now()],
  )
  assert.equal(await keywords.reserve(await keywords.quote('metrics')), true)
  assert.ok(await revokeAgreement(cash, epoch, agreement))
  return results
}

async function fixture(resources: AsyncDisposableStack, inspect?: typeof keywordChecks) {
  const cloud = await agreedCloud(resources)
  const { cash, org, owner, epoch, sell } = cloud
  await sell(true)
  const keywords = await keywordPurchases(cloud)
  const checked = await inspect?.(cloud, keywords)
  // The remaining rows stay in one transaction, so the deferred checks of complete
  // orders and postings never run on these minimal rows.
  await cash.query('BEGIN')
  resources.defer(async () => {
    await cash.query('ROLLBACK')
  })
  async function attempt<T>(work: () => Promise<T>) {
    await cash.query('SAVEPOINT attempt')
    try {
      return await work()
    } finally {
      await cash.query('ROLLBACK TO SAVEPOINT attempt; RELEASE SAVEPOINT attempt')
    }
  }
  const reserve = (source: string, id: string) =>
    attempt(async () => {
      try {
        await insert(cash, 'billing.ledger_event', {
          id: randomUUID(),
          organization_id: org,
          kind: 'reserve',
          source,
          source_id: id,
          cents: 10,
          at: Date.now(),
          price_version: 2,
          beneficiary: owner.subject,
        })
        return true
      } catch (error) {
        assert.equal((error as { code?: string }).code, '42501', source)
        return false
      }
    })
  // One agreement for these products.
  const during = (override: Partial<SupplierAgreement>, work: (id: string) => Promise<void>) =>
    attempt(async () => work(await cloud.agree(override)))
  await setPurchaseChannel(cash, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const revoke = (id: string) => revokeAgreement(cash, epoch, id)
  return { cloud, attempt, reserve, during, revoke, checked, ...(await everyOrder(cloud, keywords)) }
}

await test('a reservation needs an agreement for exactly the product its order buys', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, reserve, during, revoke, orders, market, discovery, checked } = await fixture(
    resources,
    keywordChecks,
  )
  const { sell, foreignOrg } = cloud
  assert.ok(checked)
  const allowed = async (product?: Product) => {
    const open: string[] = []
    const admitted = checked.get(product)
    assert.ok(admitted)
    for (const [source, id] of orders) {
      if (source === 'keyword' ? admitted.has(id) : await reserve(source, id)) open.push(id)
    }
    return open
  }
  const buying = (product: string) => orders.filter((o) => o[2] === product).map((o) => o[1])

  assert.deepEqual(await allowed(), [])
  // Our own servers need no supplier.
  assert.equal(await reserve('audit', randomUUID()), true)
  for (const product of purchaseProducts)
    await during(termsFor(product), async () => {
      assert.notEqual(buying(product).length, 0, product)
      assert.deepEqual(await allowed(product), buying(product), product)
    })

  const text = { ...connectTerms, products: ['text' as const], supplier: 'openrouter' as const }
  const refused = async () => {
    for (const id of buying('text')) assert.equal(await reserve('connect', id), false)
  }
  await during({ ...text, products: ['agent'] }, refused)
  await during({ ...text, supplier: 'dataforseo' }, refused)
  await during({ ...text, accountHash: fingerprint(randomUUID()) }, refused)
  await during(text, async (id) => {
    assert.ok(await revoke(id))
    await refused()
  })

  const snapshot = buying('domainSnapshot')[0]!
  const only = { products: ['domainSnapshot' as const] }
  await during({ ...only, accountHash: fingerprint(randomUUID()) }, async () => {
    assert.equal(await reserve('market', snapshot), false, 'another supplier account')
  })
  await during({ ...only, uses: ['app', 'report'] }, async () => {
    assert.equal(await reserve('market', snapshot), false, 'not for sale from the balance')
  })
  await during({ ...only, endsAt: Date.now() + 1500 }, async () => {
    assert.equal(await reserve('market', snapshot), true)
    await delay(1600)
    assert.equal(await reserve('market', snapshot), false, 'expired')
  })
  await during(only, async (id) => {
    assert.equal(await reserve('market', snapshot), true)
    const foreign = await market('domainSnapshot', foreignOrg)
    assert.equal(await reserve('market', foreign), false, 'order of another organization')
    assert.equal(await reserve('market', randomUUID()), false, 'missing order')
    // The identifier of another source is no order of this one.
    assert.equal(await reserve('keyword', snapshot), false)
    await sell(false)
    assert.equal(await reserve('market', snapshot), false, 'closed switch')
    await sell(true)
    assert.ok(await revoke(id))
    assert.equal(await reserve('market', snapshot), false, 'revoked')
  })
  // An order that lost its own account is not sold through another agreement of the supplier.
  await during({ products: ['keywordDiscovery'] }, async () => {
    const research = buying('keywordDiscovery')[0]!
    assert.equal(await reserve('discovery', research), true)
    await cloud.cash.query("UPDATE data.discovery_task SET plan='{}' WHERE id=$1", [research])
    assert.equal(await reserve('discovery', research), false, 'order without an account')
  })
  // A check of visitors and links buys two products and needs the agreement for both.
  const both = await discovery('target_check', ['bulkTraffic', 'bulkRanks'])
  await during(only, async () => assert.equal(await reserve('discovery', both), false))
  await during({ products: ['domainSnapshot', 'marketLinks'] }, async () =>
    assert.equal(await reserve('discovery', both), true),
  )
})

await test('every source of the ledger is known and an unknown one is refused', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, reserve, during } = await fixture(resources)
  const { rows } = await cloud.cash.query<{ definition: string }>(
    "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='ledger_event_source'",
  )
  const list = /source = ANY \(+ARRAY\[([^\]]*)\]/.exec(rows[0]?.definition ?? '')?.[1] ?? ''
  const sources = [...list.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]!)
  assert.ok(sources.includes('market') && sources.includes('agent'))
  // A source without a branch in billing.order_needs raises here.
  for (const source of sources.filter((name) => !['audit', 'connect'].includes(name)))
    assert.equal(
      (
        await cloud.cash.query('SELECT FROM billing.order_needs($1,$2,$3)', [
          source,
          cloud.org,
          randomUUID(),
        ])
      ).rowCount,
      0,
      source,
    )
  await during({}, async () => {
    assert.equal(await reserve('unknown', randomUUID()), false)
  })
})

await test('a mixed order needs an agreement for each of its products', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, reserve, during, orders } = await fixture(resources)
  const snapshot = orders[0]![1]
  // The documented way to let a source sell more: add its rows at the marker.
  await cloud.cash.query(`DO $test$
    DECLARE body text:=pg_get_functiondef('billing.market_needs(uuid,uuid)'::regprocedure);
     marker text:='-- next order of this source';
    BEGIN
     IF length(body)-length(replace(body,marker,''))<>length(marker) THEN RAISE EXCEPTION 'Unexpected marker'; END IF;
     EXECUTE replace(body,marker,'UNION ALL SELECT ''dataforseo'',''marketLinks'',o.scope_key,false
       FROM jobs.market_order o WHERE o.id=p_order AND o.organization_id=p_team
       '||marker);
    END $test$`)
  await during({ products: ['domainSnapshot'] }, async () => {
    assert.equal(await reserve('market', snapshot), false)
  })
  await during({ products: ['marketLinks'] }, async () => {
    assert.equal(await reserve('market', snapshot), false)
  })
  await during({ products: ['domainSnapshot', 'marketLinks'] }, async () => {
    assert.equal(await reserve('market', snapshot), true)
  })
})

await test('agent work sells under its seller approval until that is revoked', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, reserve, approvedWork } = await fixture(resources)
  const { id, seller } = await approvedWork()
  assert.equal(await reserve('agent', id), true)
  await cloud.cash.query('UPDATE billing.agent_seller SET revoked_at=$2 WHERE id=$1', [
    seller,
    Date.now(),
  ])
  assert.equal(await reserve('agent', id), false)
})

await test('a closed OpenRouter channel also stops approved agent work', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, attempt, reserve, approvedWork } = await fixture(resources)
  const { cash } = cloud
  const { id } = await approvedWork()
  const close = (supplier: 'openrouter' | 'dataforseo') =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier, open: false, by: 'operator' })
  await attempt(async () => {
    await close('dataforseo')
    assert.equal(await reserve('agent', id), true, 'another supplier')
  })
  await attempt(async () => {
    await close('openrouter')
    assert.equal(await reserve('agent', id), false)
    // An entry from before a restore says nothing about this installation.
    await cash.query("UPDATE billing.purchase_channel SET epoch=$1 WHERE supplier='openrouter'", [
      randomUUID(),
    ])
    assert.equal(await reserve('agent', id), true, 'entry of another installation')
  })
  await attempt(async () => {
    await cash.query("DELETE FROM billing.purchase_channel WHERE supplier='openrouter'")
    assert.equal(await reserve('agent', id), true, 'no entry')
  })
})

await test('agent work needs an agreement with OpenRouter, not with another supplier', async () => {
  await using resources = new AsyncDisposableStack()
  const { reserve, during, orders } = await fixture(resources)
  const work = orders.find(([source]) => source === 'agent')![1]
  await during({ supplier: 'dataforseo', products: ['agent'] }, async () => {
    assert.equal(await reserve('agent', work), false)
  })
  await during({ supplier: 'openrouter', products: ['agent'] }, async () => {
    assert.equal(await reserve('agent', work), true)
  })
})

await test('an AI answer needs an agreement with every supplier that is asked', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, attempt, reserve, during, answer, exploration } = await fixture(resources)
  const { cash, agree } = cloud
  const google = await answer('google_ai_overview')
  const claude = await answer('anthropic')
  const both = await exploration('google_ai_mode', 'openrouter')
  const free = await exploration('local', 'google_ai_mode')
  const refused = {
    // The makers' own accounts are never resold.
    direct: await answer('openai'),
    unknown: await exploration('google_ai_mode', 'someone'),
    // Nothing was asked that costs money.
    empty: await exploration(),
    local: await exploration('local'),
  }
  const check = async (expected: Record<string, boolean>) => {
    for (const [name, id] of Object.entries({ google, claude, both, free, ...refused }))
      assert.equal(await reserve('visibility', id), expected[name] ?? false, name)
  }
  const sold = { products: ['visibility' as const] }
  await check({})
  await during(sold, () => check({ google: true, free: true }))
  await during({ ...sold, supplier: 'openrouter' }, () => check({ claude: true }))
  await during(sold, async () => {
    await agree({ ...sold, supplier: 'openrouter' })
    await check({ google: true, claude: true, both: true, free: true })
    await attempt(async () => {
      await setPurchaseChannel(cash, {
        channel: 'cloud',
        supplier: 'openrouter',
        open: false,
        by: 'operator',
      })
      await check({ google: true, free: true })
    })
  })
})

// The database and the server must name the same account, or a reservation passes for a
// question that is never sent.
await test('the database and the server agree on the supplier of every AI provider', async () => {
  await using resources = new AsyncDisposableStack()
  const { cash } = await agreedCloud(resources)
  for (const provider of VisibilityProvider.options) {
    const { rows } = await cash.query<{ supplier: string }>(
      'SELECT billing.visibility_supplier($1) AS supplier',
      [provider],
    )
    const via = routedModels[provider] ? ('openrouter' as const) : undefined
    assert.equal(rows[0]?.supplier, supplierOf({ provider, via }), provider)
  }
  const { rows } = await cash.query<{ supplier: string }>(
    'SELECT billing.visibility_supplier(NULL) AS supplier',
  )
  assert.equal(rows[0]?.supplier, 'unknown')
})

await test('each service mode sells through its own channel', async () => {
  await using resources = new AsyncDisposableStack()
  const { cloud, attempt, reserve, during, orders } = await fixture(resources)
  const { cash } = cloud
  // The mode of an installation is fixed. Only this disposable database changes it.
  await cash.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
  await setPurchaseChannel(cash, {
    channel: 'connect',
    supplier: 'dataforseo',
    open: true,
    by: 'operator',
  })
  const inMode = (mode: string, work: () => Promise<void>) =>
    attempt(async () => {
      await cash.query('UPDATE app.installation SET service_mode=$1', [mode])
      await work()
    })
  // The own account pays there. An order must still exist.
  for (const mode of ['selfhost', 'connect-local'])
    await inMode(mode, async () => {
      // Only a seller with an agreement may reserve a Connect sale.
      for (const [source, id] of orders)
        assert.equal(await reserve(source, id), source !== 'connect', mode + source)
      assert.equal(await reserve('audit', randomUUID()), true)
      assert.equal(await reserve('market', randomUUID()), false)
      assert.equal(await reserve('unknown', randomUUID()), false)
    })
  const [, snapshot] = orders[0]!
  await during({ products: ['domainSnapshot'] }, () =>
    inMode('connect-cloud', async () => {
      assert.equal(await reserve('audit', randomUUID()), false)
      assert.equal(await reserve('market', snapshot), false, 'agreement of the Cloud channel')
    }),
  )
  await during({ ...connectTerms, products: ['domainSnapshot'] }, async () => {
    assert.equal(await reserve('market', snapshot), false, 'agreement of the Connect channel')
    await inMode('connect-cloud', async () => {
      assert.equal(await reserve('market', snapshot), true)
      assert.equal(await reserve('market', orders[1]![1]), false)
      assert.equal(await reserve('keyword', orders[2]![1]), false)
    })
  })
})
