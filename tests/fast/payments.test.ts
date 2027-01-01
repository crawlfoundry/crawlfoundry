import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CheckPayment, StartPayment } from '@crawlfoundry/contracts/payments'
import { addresses } from '@crawlfoundry/core'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import {
  events,
  fingerprint,
  polar,
  polarSimulator,
  stripe,
  stripeSimulator,
  type Account,
  type Order,
  type Snapshot,
} from '@crawlfoundry/core/payments'

await test('a payment can remember only a page without actions or secrets', () => {
  const id = randomUUID()
  const back = addresses.appPaths.payment('team', id, 'live')
  assert.equal(back, `/o/team/funds?payment=${id}&left=1`)
  const page = StartPayment.shape.returnPath
  for (const path of ['/', '/o/team/w/example-de/keywords/k/rote%20Schuhe', '/o/team/funds'])
    assert.equal(page.parse(path), path)
  for (const path of [
    '//example.org',
    '/\\example.org',
    'https://example.org',
    '/o/team/../funds',
    '/o/team/%2e%2e',
    '/o/team/%2F',
    '/o/team/%255c',
    '/o/team/%0A',
    '/o/team?payment=cancelled',
    '/o/team#token',
    '/o/team//funds',
  ])
    assert.equal(page.safeParse(path).success, false, path)
  assert.equal(CheckPayment.safeParse({ claimCelebration: 'true' }).success, false)
  assert.equal(CheckPayment.safeParse({ state: 'paid' }).success, false)
})

const firstRound = () => Promise.resolve(0)
const known = { provider: 'stripe', mode: 'test', reference: 'acct_1' } as const
const paid = (extra: Partial<Snapshot> = {}): Snapshot => ({
  checkoutId: 'c1',
  taxVersion: 'de-19',
  state: 'paid',
  refunds: [],
  failedRefunds: [],
  disputes: [],
  payment: {
    id: 'pi_1',
    at: 1000,
    money: { netCents: 1000, taxCents: 190, grossCents: 1190 },
    currency: 'EUR',
    feeCents: null,
    method: 'card',
  },
  ...extra,
})
const keys = (s: Snapshot) => events(known, s).map((e) => e.eventId)

await test('nothing is booked before the provider reports a payment', () => {
  for (const state of ['open', 'processing', 'failed', 'cancelled', 'expired'] as const)
    assert.deepEqual(keys(paid({ state })), [])
  assert.deepEqual(keys(paid({ payment: null })), [])
})
await test('the same state gives the same events, a later state only adds', () => {
  const refunds = [
    { id: 're_1', at: 2000, grossCents: 238 },
    { id: 're_2', at: 3000, grossCents: 357 },
  ]
  const before = events(known, paid({ refunds: refunds.slice(0, 1) }))
  const after = events(
    known,
    paid({
      refunds,
      disputes: [{ id: 'dp', at: 2500, closedAt: 4000, grossCents: 1190, state: 'lost' }],
    }),
  )
  assert.deepEqual(
    after.map((e) => e.eventId),
    ['pay:pi_1', 'refund:re_1', 'refund:re_2', 'dispute:dp:open', 'dispute:dp:lost'],
  )
  assert.deepEqual(before.map(fingerprint), after.slice(0, 2).map(fingerprint))
})
await test('a refund that fails later leaves the others as they were', () => {
  const refunds = [
    { id: 're_1', at: 2000, grossCents: 238 },
    { id: 're_2', at: 3000, grossCents: 238 },
  ]
  const before = events(known, paid({ refunds }))
  const after = events(
    known,
    paid({ refunds: refunds.slice(1), failedRefunds: [{ id: 're_1', at: 2000 }] }),
  )
  assert.deepEqual(
    after.map((e) => e.eventId),
    ['pay:pi_1', 'refund:re_2', 'refund-failed:re_1'],
  )
  assert.equal(fingerprint(after[1]!), fingerprint(before[2]!))
})
await test('a fee or refund that arrives later does not look like a changed event', () => {
  const dispute = { id: 'dp', at: 2500, closedAt: null, grossCents: 1190, state: 'open' } as const
  const early = events(known, paid({ disputes: [dispute] }))
  const late = paid({ disputes: [dispute], refunds: [{ id: 're', at: 2600, grossCents: 100 }] })
  late.payment!.feeCents = 43
  const again = events(known, late)
  for (const e of early)
    assert.equal(fingerprint(again.find((x) => x.eventId === e.eventId)!), fingerprint(e))
})
await test('an inquiry holds nothing', () => {
  const inquiry = { id: 'dp', at: 1, closedAt: null, grossCents: 1190, state: 'inquiry' } as const
  assert.deepEqual(keys(paid({ disputes: [inquiry] })), ['pay:pi_1'])
})

function shop(defaultCurrency = 'eur') {
  const sim = polarSimulator({ defaultCurrency })
  const account: Account = {
    id: randomUUID(),
    provider: 'polar',
    mode: 'test',
    reference: sim.organization,
    product: sim.product,
    seller: 'polar',
    secret: sim.key,
  }
  const order = (extra: Partial<Order['buyer']> = {}): Order => ({
    checkoutId: randomUUID(),
    business: true,
    netCents: 2000,
    tax: null,
    locale: 'de',
    successUrl: 'https://app.example/o/team/funds?payment=1',
    cancelUrl: 'https://app.example/o/team/funds?payment=cancelled',
    buyer: { email: 'buch@nord.example', ...extra },
  })
  return { sim, account, order, api: polar(sim.send) }
}

await test('Polar: the check names what is wrong and creates nothing', async () => {
  const { sim, account, api } = shop()
  assert.equal(await api.identify(account), sim.organization)
  assert.equal(await api.probe(account), 'ok')
  assert.ok(sim.requests.every((r) => r.method === 'GET'))
  assert.equal(await api.probe({ ...account, secret: 'polar_oat_wrong' }), 'auth')
  assert.equal(await api.probe({ ...account, reference: randomUUID() }), 'invalid')
  assert.equal(await api.probe({ ...account, product: null }), 'invalid')
  sim.faults.push(503)
  assert.equal(await api.probe(account), 'unavailable')
})
await test('Polar: the default currency is required only for the catalog', async () => {
  for (const currency of ['eur', 'usd']) {
    const { sim, account, api, order } = shop(currency)
    account.product = null
    const check = await api.inspect(account)
    assert.equal(check.defaultCurrency, currency)
    const made = await api.ensureProduct!(account, 'Credit', check.defaultCurrency)
    assert.ok(made.value)
    account.product = made.value
    const fixed = (price_currency: string) => ({
      amount_type: 'fixed',
      price_amount: 1000,
      price_currency,
    })
    assert.deepEqual(
      sim.products.get(made.value)?.prices,
      currency === 'eur' ? [fixed('eur')] : [fixed('eur'), fixed(currency)],
    )
    const { reference, url } = await api.open(account, order({ country: 'DE', vatId: 'XX1' }))
    assert.equal(await api.resume(account, reference), url)
    assert.partialDeepStrictEqual(sim.checkout(reference), { currency: 'eur', net: 2000 })
    sim.pay(reference)
    assert.partialDeepStrictEqual((await api.read(account, reference))?.payment, {
      currency: 'EUR',
      money: { netCents: 2000 },
    })
  }
})

await test('Polar: a lost creation response requires a bodyless reset after the update', async () => {
  const { sim, account, api } = shop()
  const url = 'https://shop.example/notify'
  const events = ['order.paid']
  sim.setupFaults.set('hook', 'lost')
  assert.equal((await api.ensureHook(account, url, events)).reason, 'unavailable')
  const [endpoint] = sim.endpoints.values()
  assert.ok(endpoint)
  const lost = endpoint.secret
  const hook = await api.ensureHook(account, url, events)
  assert.ok(hook.value && hook.value !== lost && hook.value === endpoint.secret)
  const path = '/v1/webhooks/endpoints'
  assert.deepEqual(sim.requests, [
    { method: 'GET', path },
    { method: 'POST', path },
    { method: 'GET', path },
    { method: 'PATCH', path: path + '/' + endpoint.id },
    { method: 'PATCH', path: path + '/' + endpoint.id + '/secret' },
  ])
})

await test('Polar: a disabled manual endpoint must be enabled before rotating its secret', async () => {
  const { sim, account, api } = shop()
  const url = 'https://shop.example/notify'
  const id = randomUUID()
  const manual = {
    id,
    created_at: new Date().toISOString(),
    url,
    format: 'raw',
    enabled: false,
    events: ['order.created'],
    secret: sim.hookSecret,
  }
  const other = { ...manual, id: randomUUID(), url: url + '/' }
  sim.endpoints.set(other.id, other)
  sim.endpoints.set(id, manual)
  const refused = polar(async (request) => {
    const reply = await sim.send(request)
    if (request.method !== 'PATCH') return reply
    manual.enabled = false
    return JSON.stringify({ ...(JSON.parse(reply) as object), enabled: false })
  })
  const events = ['order.paid']
  assert.equal((await refused.ensureHook(account, url, events)).reason, 'invalid_response')
  assert.ok(sim.requests.every((r) => !r.path.endsWith('/secret')))
  const hook = await api.ensureHook(account, url, events)
  assert.ok(hook.value && hook.value === manual.secret && hook.value !== sim.hookSecret)
  assert.equal(manual.enabled, true)
  assert.deepEqual(manual.events, ['order.created', 'order.paid'])
  assert.equal(sim.endpoints.size, 2)
  assert.equal(other.enabled, false)
  assert.ok(other.secret === sim.hookSecret)
})

await test('Polar simulator hides secrets on reads and updates and rejects supplied secrets', async () => {
  const { sim, account, api } = shop()
  const settings = { format: 'raw', events: ['order.paid'] }
  const hook = await api.ensureHook(account, 'https://shop.example/notify', settings.events)
  const [endpoint] = sim.endpoints.values()
  assert.ok(endpoint && hook.value && endpoint.secret === hook.value)
  assert.equal(sim.requests.length, 2)
  const url = 'https://sandbox-api.polar.sh/v1/webhooks/endpoints'
  const headers = { authorization: 'Bearer ' + sim.key }
  const list = JSON.parse(await sim.send({ url, headers })) as { items: { secret: string }[] }
  assert.equal(list.items[0]?.secret, '')
  const one = { url: url + '/' + endpoint.id, headers }
  const patch = { ...one, method: 'PATCH', body: JSON.stringify({ enabled: false }) } as const
  for (const request of [one, patch]) {
    const reply = JSON.parse(await sim.send(request)) as { secret: string }
    assert.equal(reply.secret, '')
  }
  assert.equal(endpoint.enabled, false)
  const body = JSON.stringify({ ...settings, secret: sim.hookSecret })
  await assert.rejects(sim.send({ ...patch, body }), { status: 422 })
  await assert.rejects(sim.send({ ...patch, url: one.url + '/secret' }), { status: 422 })
  assert.ok(endpoint.secret === hook.value)
})

await test('Polar: personal top-ups use the selected price without company details', async () => {
  const { sim, account, order } = shop()
  const bodies: Record<string, unknown>[] = []
  const api = polar((request) => {
    if (request.body) bodies.push(JSON.parse(request.body) as Record<string, unknown>)
    return sim.send(request)
  })
  for (const netCents of [500, 1700, 20000]) {
    const input = order({ name: 'Studio Nord GmbH', country: 'DE', city: 'Hamburg', vatId: 'XX1' })
    await api.open(account, { ...input, business: false, netCents })
    const body = bodies.at(-1)!
    assert.equal(body.is_business_customer, false)
    assert.equal(body.customer_email, input.buyer.email)
    assert.ok(
      !(
        'customer_tax_id' in body ||
        'customer_billing_name' in body ||
        'customer_billing_address' in body
      ),
    )
    assert.deepEqual(body.prices, {
      [sim.product]: [
        {
          amount_type: 'fixed',
          price_amount: netCents,
          price_currency: 'eur',
          tax_behavior: 'exclusive',
        },
      ],
    })
  }
})

await test('Polar: price, tax and business purchase are fixed by the request', async () => {
  const bodies: Record<string, unknown>[] = []
  const { sim, account, order } = shop()
  const api = polar((request) => {
    if (request.body) bodies.push(JSON.parse(request.body) as Record<string, unknown>)
    return sim.send(request)
  })
  const input = order({ name: 'Studio Nord GmbH', country: 'DE', city: 'Hamburg', vatId: 'XX1' })
  const { reference } = await api.open(account, input)
  // The refused tax number is asked for on the page instead of failing the purchase.
  assert.deepEqual(
    bodies.map((b) => 'customer_tax_id' in b),
    [true, false],
  )
  for (const body of bodies) {
    assert.equal(body.currency, 'eur')
    assert.deepEqual(body.prices, {
      [sim.product]: [
        { amount_type: 'fixed', price_amount: 2000, price_currency: 'eur', tax_behavior: 'exclusive' },
      ],
    })
    assert.deepEqual(
      [body.is_business_customer, body.allow_discount_codes, body.require_billing_address],
      [true, false, true],
    )
  }
  assert.ok(await api.resume(account, reference))
  sim.pay(reference)
  assert.equal(await api.resume(account, reference), undefined)
})
await test('Polar waits for the receipt after a partial refund lost its reply', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { sim, account, order } = shop()
  let stale = false
  let snapshot = ''
  let posts = 0
  const api = polar(async (request) => {
    const reply = await sim.send(request)
    if (new URL(request.url).pathname !== '/v1/refunds/') return reply
    if (!request.body) {
      if (stale) return snapshot
      snapshot = reply
    } else if (++posts === 1) {
      stale = true
      throw new ProviderResponse(503)
    }
    return reply
  })
  const { reference } = await api.open(account, { ...order(), business: false })
  const paymentId = sim.pay(reference)
  const part = { paymentId, requestId: randomUUID(), netCents: 500, grossCents: 595 }
  let reserved = false
  const send = () => {
    if (reserved) return Promise.resolve(null)
    reserved = true
    return Promise.resolve(0)
  }
  await assert.rejects(api.refund(account, part, send), ProviderResponse)
  assert.equal(sim.refunds.size, 1)
  t.mock.timers.tick(300_000)
  const answer = await api.refund(account, part, send)
  stale = false
  const result = await api.read(account, 'order:' + paymentId)
  assert.deepEqual(
    [posts, answer, result?.refunds.map((r) => [r.netCents, r.grossCents])],
    [1, 'absent', [[500, 595]]],
  )
  assert.equal(await api.refund(account, part, () => assert.fail()), 'found')
})

await test('Polar: a purchase, its refunds and its dispute are read completely', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { sim, account, order, api } = shop()
  const input = order()
  const { reference } = await api.open(account, input)
  assert.equal((await api.read(account, reference))?.state, 'open')
  const id = sim.pay(reference)
  const first = await api.read(account, 'order:' + id)
  assert.deepEqual(
    [first?.checkoutId, first?.state, first?.payment?.money, first?.payment?.currency],
    [input.checkoutId, 'paid', { netCents: 2000, taxCents: 380, grossCents: 2380 }, 'EUR'],
  )
  // A lost answer is repeated with the same request and returns the money once.
  const requestId = randomUUID()
  const refund = { requestId, paymentId: id, netCents: 500, grossCents: 595 }
  assert.equal(await api.refund(account, refund, firstRound), 'created')
  assert.equal(await api.refund(account, refund, firstRound), 'found')
  // Distinct creation times. Equal timestamps sort by the random provider ID.
  t.mock.timers.tick(1)
  sim.refund(id, 100)
  const dispute = sim.dispute(id, 'early_warning')
  const later = await api.read(account, reference)
  assert.deepEqual(
    later?.refunds.map((r) => [r.netCents, r.grossCents, r.requestId]),
    [
      [500, 595, requestId],
      [100, 119, undefined],
    ],
  )
  assert.equal(later.disputes[0]?.state, 'inquiry')
  for (const [status, state] of [
    ['under_review', 'open'],
    ['lost', 'lost'],
    ['won', 'won'],
    ['prevented', 'inquiry'],
    ['something_new', 'inquiry'],
  ] as const) {
    sim.dispute(id, status, dispute)
    assert.equal((await api.read(account, reference))?.disputes[0]?.state, state)
  }
  assert.deepEqual(await api.document(account, id), { state: 'pending' })
  assert.equal((await api.document(account, id)).state, 'ready')
})
await test('Polar: orders of another tool in the same organization are no error and never ours', async () => {
  const { sim, account, api } = shop()
  const foreign = sim.foreignOrder()
  assert.equal(await api.read(account, foreign.checkout), undefined)
  assert.equal(await api.read(account, 'order:' + foreign.order), undefined)
  assert.equal(await api.read(account, randomUUID()), undefined)
})
await test('Polar: only a fresh and genuine message counts', () => {
  const { sim, api } = shop()
  const now = Date.now()
  const id = randomUUID()
  const secret = sim.hookSecret
  const read = (m: ReturnType<typeof sim.message>, body = m.body, at = now, by = secret) =>
    api.verify(by, new Headers(m.headers), body, at)
  const good = sim.message(secret, 'checkout.updated', { id }, { at: now, id: 'msg_1' })
  const seen = read(good)
  assert.ok(typeof seen === 'object')
  assert.deepEqual([seen.key, seen.kind, seen.object], ['msg_1', 'checkout.updated', id])
  // Polar's earlier endpoints and its CLI sign with the full secret as UTF-8.
  const legacy = structuredClone(good)
  const stamp = legacy.headers['webhook-timestamp']
  const signature = createHmac('sha256', secret).update(`msg_1.${stamp}.${good.body}`).digest('base64')
  legacy.headers['webhook-signature'] = 'v1,' + signature
  assert.deepEqual(read(legacy), seen)
  assert.equal(read(legacy, good.body + ' '), 'refused')
  assert.equal(read(legacy, good.body, now + 301000), 'refused')
  assert.equal(read(legacy, good.body, now, sim.hookSecret + 'x'), 'refused')
  assert.equal(read(good, good.body + ' '), 'refused')
  assert.equal(read(good, good.body, now + 301_000), 'refused')
  assert.equal(read(good, good.body, now - 301_000), 'refused')
  assert.equal(read(good, good.body, now, 'whsec_' + Buffer.alloc(24).toString('base64')), 'refused')
  assert.equal(read({ ...good, headers: {} }), 'refused')
  assert.equal(read(sim.message(secret, 'customer.created', { id }, { at: now })), 'other')
  const refund = read(
    sim.message(secret, 'refund.created', { id: randomUUID(), order_id: id }, { at: now }),
  )
  assert.equal(typeof refund === 'object' && refund.object, 'order:' + id)
})

function till() {
  const sim = stripeSimulator()
  const account: Account = {
    id: randomUUID(),
    provider: 'stripe',
    mode: 'test',
    reference: sim.account,
    product: null,
    seller: 'operator',
    secret: sim.key,
  }
  const order = (netCents = 2000): Order => ({
    checkoutId: randomUUID(),
    business: true,
    netCents,
    tax: { cents: Math.round(netCents * 0.19), version: 'de-19' },
    locale: 'de',
    successUrl: 'https://app.example/o/team/funds?payment=1',
    cancelUrl: 'https://app.example/o/team/funds?payment=cancelled',
    buyer: { email: 'buch@nord.example' },
  })
  return { sim, account, order, api: stripe(sim.send) }
}

await test('Stripe: the check names what is wrong and creates nothing', async () => {
  const { sim, account, api } = till()
  assert.equal(await api.identify(account), sim.account)
  assert.equal(await api.probe(account), 'ok')
  assert.ok(sim.requests.every((r) => r.method === 'GET'))
  assert.equal(await api.probe({ ...account, secret: 'sk_test_wrong' }), 'auth')
  assert.equal(await api.probe({ ...account, reference: 'acct_other' }), 'invalid')
  // A key that moves real money never fits a test account, and the other way round.
  assert.equal(await api.probe({ ...account, secret: 'sk_live_1' }), 'invalid')
  assert.equal(await api.probe({ ...account, mode: 'live' }), 'invalid')
  await assert.rejects(api.identify({ ...account, mode: 'live' }))
  sim.faults.push(503)
  assert.equal(await api.probe(account), 'unavailable')
})
await test('Stripe: the promised total is the price, a repeated order opens the same page', async () => {
  const { sim, account, order, api } = till()
  const input = order()
  const { reference } = await api.open(account, input)
  assert.equal((await api.open(account, input)).reference, reference)
  const session = sim.checkout(reference)
  assert.deepEqual([session?.amount_total, session?.currency], [2380, 'eur'])
  assert.ok(await api.resume(account, reference))
  await assert.rejects(api.open(account, { ...input, tax: null }))
  sim.pay(reference)
  assert.equal(await api.resume(account, reference), undefined)
})
await test('Stripe: a purchase, its refunds and its dispute are read completely', async () => {
  const { sim, account, order, api } = till()
  const input = order()
  const { reference } = await api.open(account, input)
  assert.equal((await api.read(account, reference))?.state, 'open')
  const id = sim.pay(reference)
  const first = await api.read(account, 'order:' + id)
  assert.deepEqual(
    [first?.checkoutId, first?.taxVersion, first?.payment?.money, first?.payment?.currency],
    [input.checkoutId, 'de-19', { netCents: 2000, taxCents: 380, grossCents: 2380 }, 'EUR'],
  )
  assert.equal(first?.payment?.feeCents, 61)
  const requestId = randomUUID()
  const refund = { requestId, paymentId: id, netCents: 500, grossCents: 595 }
  assert.equal(await api.refund(account, refund, firstRound), 'created')
  assert.equal(await api.refund(account, refund, firstRound), 'found')
  sim.refund(id, 100)
  const dispute = sim.dispute(id, 'warning_needs_response')
  const later = await api.read(account, reference)
  // Only the total is known. The tax of our own sale follows from the order.
  assert.deepEqual(later?.refunds.map((r) => [r.netCents, r.grossCents, r.requestId]).sort(), [
    [undefined, 100, undefined],
    [undefined, 595, requestId],
  ])
  assert.equal(later?.disputes[0]?.state, 'inquiry')
  for (const [status, state] of [
    ['needs_response', 'open'],
    ['under_review', 'open'],
    ['lost', 'lost'],
    ['appeal_under_review', 'open'],
    ['won', 'won'],
    ['prevented', 'inquiry'],
    ['warning_closed', 'inquiry'],
  ] as const) {
    sim.dispute(id, status, dispute)
    assert.equal((await api.read(account, reference))?.disputes[0]?.state, state)
  }
  assert.deepEqual(await api.document(account, id), { state: 'none' })
})
await test('Stripe: a bank debit counts only when the money is there', async () => {
  const { sim, account, order, api } = till()
  const { reference } = await api.open(account, order())
  sim.pay(reference, { way: 'processing' })
  assert.equal((await api.read(account, reference))?.state, 'processing')
  sim.pay(reference, { way: 'bounced' })
  assert.equal((await api.read(account, reference))?.state, 'failed')
  sim.pay(reference, { way: 'cancelled' })
  assert.equal((await api.read(account, reference))?.state, 'cancelled')
  sim.pay(reference)
  assert.equal((await api.read(account, reference))?.state, 'paid')
})
await test('Stripe: an answer to a refund is a refusal, no attempt or unknown', async () => {
  const { sim, account, order, api } = till()
  const { reference } = await api.open(account, order())
  const paymentId = sim.pay(reference)
  const request = () => ({ requestId: randomUUID(), paymentId, netCents: 100, grossCents: 119 })
  const answer = (asked = request(), round = 0) =>
    api.refund(account, asked, () => Promise.resolve(round))
  for (const status of [400, 402, 404]) {
    sim.refundFaults.push({ status })
    assert.equal(await answer(), 'refused')
  }
  for (const [status, reason] of [
    [401, 'invalid_key'],
    [403, 'missing_refunds_write'],
    [429, 'skipped'],
  ] as const) {
    sim.refundFaults.push({ status })
    assert.equal(await answer(), reason)
  }
  for (const status of [409, 500, 503]) {
    sim.refundFaults.push({ status })
    await assert.rejects(answer(), String(status))
  }
  assert.equal(sim.refunds.size, 0)
  // Stripe repeats its first answer to a key, so only the next round gets through.
  const asked = request()
  sim.refundFaults.push({ status: 402 })
  assert.equal(await answer(asked), 'refused')
  assert.equal(await answer(asked), 'refused')
  assert.equal(await answer(asked, 1), 'created')
  // The same key with another amount says nothing about the first order.
  const other = request()
  sim.refundFaults.push({ status: 500 })
  await assert.rejects(answer(other))
  await assert.rejects(answer({ ...other, grossCents: 120 }))
  // Without a round nothing is ordered. The marker finds a refund of any round.
  const sent = sim.requests.filter((r) => r.method === 'POST').length
  assert.equal(await api.refund(account, other, () => Promise.resolve(null)), 'absent')
  assert.equal(await api.refund(account, asked, () => assert.fail()), 'found')
  assert.equal(sim.requests.filter((r) => r.method === 'POST').length, sent)
  assert.equal(await api.refunded(account, paymentId, [other.requestId]), null)
  assert.equal(
    await api.refunded(account, paymentId, [other.requestId, asked.requestId]),
    asked.requestId,
  )
  assert.equal(sim.refunds.size, 1)
})
await test('Stripe: a refund waits for the bank and may fail later', async () => {
  const { sim, account, order, api } = till()
  const { reference } = await api.open(account, order())
  const id = sim.pay(reference)
  sim.refundStates.push('pending')
  const refund = sim.refund(id, 595)
  assert.deepEqual((await api.read(account, reference))?.refunds, [])
  sim.refundTo(refund, 'succeeded')
  const before = await api.read(account, reference)
  sim.refundTo(refund, 'failed')
  const after = await api.read(account, reference)
  const own = { ...account, reference: sim.account }
  assert.deepEqual(
    events(own, before!).map((e) => [e.action, e.refundedGrossCents]),
    [
      ['pay', 0],
      ['refund', 595],
    ],
  )
  assert.deepEqual(
    events(own, after!).map((e) => [e.action, e.refundedGrossCents]),
    [
      ['pay', 0],
      ['cancelRefund', 0],
    ],
  )
})
await test('Stripe: more than one page of refunds is read to the end', async () => {
  const { sim, account, order, api } = till()
  const { reference } = await api.open(account, order(20000))
  const id = sim.pay(reference)
  for (let i = 0; i < 205; i++) sim.refund(id, 1)
  assert.equal((await api.read(account, reference))?.refunds.length, 205)
})
await test('Stripe: purchases of another tool on the same account are never ours', async () => {
  const { sim, account, api } = till()
  const foreign = sim.foreignOrder()
  assert.equal(await api.read(account, foreign.checkout), undefined)
  assert.equal(await api.read(account, 'order:' + foreign.order), undefined)
  assert.equal(await api.read(account, 'cs_test_unknown'), undefined)
  assert.equal(await api.read(account, 'order:pi_unknown'), undefined)
  await assert.rejects(api.read(account, '../account'))
})
await test('Stripe: only a fresh and genuine message counts', () => {
  const { sim, api } = till()
  const now = Date.now()
  const secret = sim.hookSecret
  const read = (m: ReturnType<typeof sim.message>, body = m.body, at = now, by = secret) =>
    api.verify(by, new Headers(m.headers), body, at)
  const good = sim.message(secret, 'checkout.session.completed', { id: 'cs_test_1' }, { at: now })
  const seen = read(good)
  assert.equal(typeof seen === 'object' && seen.object, 'cs_test_1')
  assert.equal(read(good, good.body + ' '), 'refused')
  assert.equal(read(good, good.body, now + 301_000), 'refused')
  assert.equal(read(good, good.body, now - 301_000), 'refused')
  assert.equal(read(good, good.body, now, 'whsec_other'), 'refused')
  assert.equal(read({ ...good, headers: {} }), 'refused')
  // The unsigned hints of the header never count, whatever they contain.
  const unsigned = good.headers['stripe-signature']!.replace(/v1=\w+/, 'secret=' + secret)
  assert.equal(read({ ...good, headers: { 'stripe-signature': unsigned } }), 'refused')
  assert.equal(read(sim.message(secret, 'customer.created', { id: 'cus_1' }, { at: now })), 'other')
  for (const type of ['refund.failed', 'charge.dispute.closed']) {
    const about = (payment_intent: string | null) =>
      read(sim.message(secret, type, { id: 'x_1', payment_intent }, { at: now }))
    const known = about('pi_1')
    assert.equal(typeof known === 'object' && known.object, 'order:pi_1')
    assert.equal(about(null), 'other')
  }
})
