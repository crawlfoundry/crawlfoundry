import assert from 'node:assert/strict'
import { role, value } from './connect-link-fixture.ts'
import { pairInstallation, relaySettings, restoredOrder } from './connect-linked-fixture.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { digest } from '../../packages/core/src/digest.ts'
import { liveAnswerRequest } from '../../packages/core/src/providers/dataforseo-ai-tools.ts'
import { simulateChecks } from '../../packages/core/src/providers/check-simulator.ts'
import { connectShop } from './domain-checks-shop.ts'
import { dayLimit } from './daily-limit-fixture.ts'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { CheckRequest } from '@crawlfoundry/contracts/domain-checks'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'

await test('Connect fetches a lost first answer by operation and part after restart', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const price = await t.quoteCheck(true)
  const { number } = await t.buyCheck(price)
  const actions: string[] = []
  let lost = false
  t.wire.line = async (action, forward) => {
    actions.push(action)
    const reply = await forward()
    if (action !== 'send' || lost) return reply
    lost = true
    return Response.json({})
  }
  await t.runCheck()
  assert.equal((await t.entry(number)).state, 'running')
  assert.equal(t.paths.length, 1)
  await t.own.admin.query(
    "UPDATE jobs.check_call SET sent_at=sent_at-91000 WHERE order_id=$1 AND state='sent'",
    [price.id],
  )
  await t.upkeep()
  assert.equal((await t.sale(price.id)).charged, null)
  await t.runCheck()
  assert.equal((await t.entry(number)).state, 'complete')
  assert.deepEqual(
    actions.filter((action) => ['open', 'send'].includes(action)),
    ['open', 'send', 'send'],
  )
  assert.ok(
    actions.indexOf('send') < actions.indexOf('fetch') &&
      actions.indexOf('fetch') < actions.lastIndexOf('send'),
  )
  assert.equal(t.paths.length, 2)
  assert.equal(new Set(t.paths).size, 2)
  await t.upkeep()
  assert.equal((await t.sale(price.id)).charged, price.maximumCents)
})

await test('Connect prices stored mentions and the whole brand check including judgement and mood', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const place = { market: 'DE', language: 'de' } as const
  const domain = 'gartenwerk.example'
  const buy = async (check: CheckRequest['check'], requests: number) => {
    const offer = await t.checks.quote(t.actor, t.team, { check, place })
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    assert.equal(maximumCents, offer.cents)
    const { number } = await t.buyCheck({ id, maximumCents, priceVersion })
    const before = t.paths.length
    await t.runCheck()
    await t.runCheck()
    assert.equal((await t.entry(number)).state, 'complete')
    assert.equal(t.paths.length - before, requests)
    await t.upkeep()
    const { charged } = await t.sale(id)
    assert.ok(charged && charged <= maximumCents)
  }
  await buy({ kind: 'mentions', domain, topic: 'Blumen', rows: 100 }, 1)
  await buy(
    {
      kind: 'brand',
      domain,
      brand: 'Gartenwerk',
      facts: [],
      engines: ['gemini'],
      mood: true,
      questions: {
        known: 'Wer ist Gartenwerk?',
        facts: 'Was bietet Gartenwerk?',
        tone: 'Wie ist Gartenwerk?',
        advice: 'Wer verkauft Stauden?',
      },
    },
    6,
  )
})

await test('Connect counts three free attempts and continues after one terminal failure', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const price = await t.quoteCheck(true)
  const { number } = await t.buyCheck(price)
  const account = t.hub.checkAccount()
  assert.ok(account?.relay)
  const original = account.relay.part
  const parts: number[] = []
  account.relay.part = async (call, again) => {
    parts.push(call.part)
    if (call.part === 1) return { state: 'refused', reason: 'busy' }
    if (call.part === 2) return { state: 'refused', reason: 'supplier' }
    if (call.part === 3) return { state: 'failed', free: true }
    return original(call, again)
  }
  const run = () => checkRunner(t.worker, () => account, new AbortController().signal)()
  for (const n of [1, 2, 3]) {
    await run()
    assert.equal(parts.length, n)
    assert.equal((await t.entry(number)).state, 'running')
  }
  await run()
  assert.deepEqual(parts, [1, 2, 3, 4])
  assert.equal(t.paths.length, 1)
  assert.equal((await t.entry(number)).state, 'partial')
})

for (const state of ['lost', 'failed', 'refused'] as const) {
  await test('Connect skips just one part on ' + state, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await connectShop(resources)
    const { number } = await t.buyCheck(await t.quoteCheck(true))
    const account = t.hub.checkAccount()
    assert.ok(account?.relay)
    const original = account.relay.part
    const parts: number[] = []
    account.relay.part = async (call, again) => {
      parts.push(call.part)
      if (call.part !== 1) return original(call, again)
      return state === 'refused' ? { state, reason: 'invalid' } : { state }
    }
    await checkRunner(t.worker, () => account, new AbortController().signal)()
    assert.deepEqual(parts, [1, 2])
    assert.equal((await t.entry(number)).state, 'partial')
    assert.equal(t.paths.length, 1)
  })
}

for (const cost of [0.041, 0.12, 0.121]) {
  await test('Connect checks the Claude receipt against the part cap at ' + String(cost), async () => {
    await using resources = new AsyncDisposableStack()
    const t = await connectShop(resources, true, cost)
    const offer = await t.checks.quote(t.actor, t.team, {
      check: {
        kind: 'prompt',
        question: 'Welche Blumen blühen im Mai?',
        domain: null,
        brand: null,
        engines: ['claude'],
      },
      place: { market: 'DE', language: 'de' },
    })
    assert.ok(offer.state === 'offer')
    const { id, priceVersion, maximumCents } = offer.quote
    assert.equal(maximumCents, 16)
    await t.buyCheck({ id, priceVersion, maximumCents })
    await t.runCheck()
    const { app, admin, fixture } = t.own
    const limit = dayLimit({ app, db: admin, owner: fixture.owner, org: t.team })
    await limit.first({ reserved: maximumCents, consumed: 0 })
    await t.upkeep()
    const sale = await t.sale(id)
    assert.equal(sale.charged, cost > 0.12 ? 0 : Math.ceil(cost * 126))
    await limit.ended(sale.charged)
    assert.equal(t.paths.length, 1)
    const part = await t.cloud.admin.query<{ usd: number; state: string }>(
      'SELECT cost_usd::float8 AS usd,state FROM billing.connect_part WHERE sale_id=$1',
      [sale.id],
    )
    assert.deepEqual(part.rows, [{ usd: cost, state: cost > 0.12 ? 'failed' : 'answered' }])
    const worker = await role(resources, t.cloud.urls.worker, t.cloud.epoch)
    assert.equal(await worker(null, 'EXISTS(SELECT FROM billing.connect_price_warning())'), cost > 0.12)
  })
}

await test('twenty over-cap answers stop only that link, without consuming the next part', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources, true, 0.121)
  const relay = t.hub.checkAccount()?.relay
  assert.ok(relay)
  const operation = randomUUID()
  const offer = {
    operation,
    product: 'visibility' as const,
    supplier: 'dataforseo' as const,
    usd: '2.4',
    maximumCents: 303,
    priceVersion: relaySettings.priceVersion,
  }
  assert.equal((await relay.open(offer)).state, 'open')
  const send = (part: number) => {
    const { path, body } = liveAnswerRequest(
      'claude',
      'Welche Blumen blühen im Mai?',
      { market: 'DE', language: 'de' },
      digest(String(part)),
    )
    return relay.part({ action: 'send', operation, part, path, body })
  }
  for (let part = 1; part <= 20; part++) assert.deepEqual(await send(part), { state: 'failed' })
  assert.equal(t.paths.length, 20)
  assert.equal(
    await value(
      t.cloud.admin,
      `count(*)::int FROM billing.connect_part p
       JOIN billing.connect_sale s ON s.id=p.sale_id WHERE s.operation_id=$1
       AND p.state='failed' AND p.cost_usd=0.121 AND p.maximum_usd=0.12`,
      [operation],
    ),
    20,
  )
  const next = { ...offer, operation: randomUUID(), usd: '0.12', maximumCents: 16 }
  const used = () => value<number>(t.cloud.admin, 'billing.connect_supply_used(billing.now_ms())::int')
  assert.equal(await used(), 216)
  assert.deepEqual(await relay.open(next), { state: 'refused', reason: 'blocked' })
  assert.deepEqual(await send(1), { state: 'failed' })
  assert.equal(t.paths.length, 20)
  const other = await pairInstallation(
    resources,
    t.cloud,
    t.cloudDb,
    relayConfig(relaySettings),
    simulateChecks(),
  )
  assert.equal((await other.hub.checkAccount()?.relay?.open(next))?.state, 'open')
  assert.equal(await used(), 227)
  const allowed = (days: number) =>
    value<boolean>(t.cloud.admin, "billing.connect_losses_ok($1,billing.now_ms()+$2,'visibility')", [
      t.link,
      days * 86400000,
    ])
  assert.equal(await allowed(0), false)
  assert.equal(await allowed(1), true)
})

await test('a restored check releases the local hold only after eight days', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const price = await t.quoteCheck()
  await t.buyCheck(price)
  assert.ok((await t.held()) > 0)
  await restoredOrder(resources, t.own, 'check')
  assert.equal(await t.held(), 0)
  assert.equal(t.paths.length, 0)
})

await test('only costly AI answers that were unusable or never collected count', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const price = await t.quoteCheck(true)
  await t.buyCheck(price)
  await t.runCheck()
  await t.upkeep()
  const { id } = await t.sale(price.id)
  const admin = t.cloud.admin
  const allowed = async () => {
    const { rows } = await admin.query<{ ok: boolean }>(
      'SELECT billing.connect_losses_ok(grant_id,billing.now_ms()) AS ok FROM billing.connect_sale WHERE id=$1',
      [id],
    )
    return rows[0]!.ok
  }
  await admin.query(
    `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,closed_at,cost_usd)
     SELECT sale_id,nr,request_hash,path,tags,maximum_usd,state,sent_at,closed_at,cost_usd
     FROM billing.connect_part CROSS JOIN generate_series(3,22) nr WHERE sale_id=$1 AND n=1`,
    [id],
  )
  for (const product of ['visibility', 'visibility_app']) {
    await admin.query('UPDATE billing.connect_sale SET product=$2 WHERE id=$1', [id, product])
    assert.equal(await allowed(), false)
    await admin.query('UPDATE billing.connect_part SET served_at=closed_at WHERE sale_id=$1 AND n=3', [
      id,
    ])
    assert.equal(await allowed(), true)
    await admin.query('UPDATE billing.connect_part SET served_at=NULL WHERE sale_id=$1 AND n=3', [id])
  }
  // An answer nobody could use is a loss as soon as the supplier was paid for it.
  await admin.query("UPDATE billing.connect_part SET state='failed' WHERE sale_id=$1 AND n>=3", [id])
  assert.equal(await allowed(), false)
  await admin.query('UPDATE billing.connect_part SET cost_usd=0 WHERE sale_id=$1 AND n>=3', [id])
  assert.equal(await allowed(), true)
})
