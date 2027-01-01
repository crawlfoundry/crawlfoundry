import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  PaymentView,
  type CheckPaymentAccount,
  type PaymentFailure,
} from '@crawlfoundry/contracts/payments'
import { ProviderResponse, type Transport } from '@crawlfoundry/core/providers'
import {
  paymentProviders,
  paymentService,
  polarSimulator,
  stripeSimulator,
  runPayments,
} from '@crawlfoundry/core/payments'
import { payments } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { company, preparePayments, type Value } from './payment-setup.ts'

await test('setup checks read only, name each missing right and project only eligible products', async () => {
  await using t = await setup()
  const { other, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  const polar = polarSimulator()
  const stripe = stripeSimulator()
  let denied = ''
  let response: object | undefined
  let calls = 0
  const methods = new Set<string>()
  const send: Transport = async (request) => {
    calls++
    const { hostname, pathname } = new URL(request.url)
    methods.add(request.body ? 'POST' : (request.method ?? 'GET'))
    if (request.headers?.authorization === 'Bearer rk_live_example')
      return JSON.stringify({ id: 'acct_example', charges_enabled: false })
    if (pathname === denied) throw new ProviderResponse(403, 'private reply')
    if (pathname.startsWith('/v1/products/') && response) {
      if (pathname !== '/v1/products/' || 'items' in response) return JSON.stringify(response)
    }
    return hostname === 'api.stripe.com' ? stripe.send(request) : polar.send(request)
  }
  const service = paymentService(t.app, {
    key: randomBytes(32),
    origin: 'https://shop.example',
    providers: paymentProviders(send),
  })
  const base = { id: randomUUID(), version: 0, mode: 'test' } as const
  const input = { ...base, provider: 'polar', key: polar.key } as const
  const card = { ...base, provider: 'stripe', key: stripe.key } as const
  await assert.rejects(service.setup(owner))
  await assert.rejects(service.check(owner, input))
  await assert.rejects(service.save(owner, input))
  await assert.rejects(service.command(owner, { action: 'provision', id: input.id, version: 1 }))
  await assert.rejects(service.command(owner, { action: 'enable', id: input.id, version: 1 }))
  assert.equal(calls, 0)
  async function check(values: CheckPaymentAccount, expected: PaymentFailure) {
    const checked = await service.check(other, values)
    assert.equal(checked.check?.reason, expected)
    assert.equal(checked.board.accounts.length, 0)
    for (const text of [values.key!, 'private reply']) assert.ok(!JSON.stringify(checked).includes(text))
    return checked.check.products
  }
  await check({ ...card, mode: 'live' }, 'test_key_in_live')
  await check({ ...card, key: 'rk_live_example' }, 'live_key_in_test')
  assert.equal(calls, 0)
  await check({ ...card, key: 'rk_live_example', mode: 'live' }, 'charges_disabled')
  await check({ ...card, key: 'rk_test_invalid' }, 'invalid_key')
  await check({ ...input, key: 'polar_oat_invalid' }, 'invalid_key')
  for (const path of [
    'organizations',
    'products',
    'orders',
    'checkouts',
    'refunds',
    'disputes',
  ] as const) {
    denied = '/v1/' + path + '/'
    await check(input, `missing_${path}_read`)
  }
  for (const path of [
    'account',
    'checkout_sessions',
    'payment_intents',
    'charges',
    'balance_transactions',
    'refunds',
    'disputes',
  ] as const) {
    denied = '/v1/' + (path === 'checkout_sessions' ? 'checkout/sessions' : path)
    await check(card, `missing_${path}_read`)
  }
  denied = ''
  polar.faults.push(503)
  await check(input, 'unavailable')
  const product = {
    id: randomUUID(),
    organization_id: polar.organization,
    name: 'One',
    is_recurring: false,
    is_archived: false,
    ignored: 'private reply',
  }
  const selected = { ...input, product: product.id }
  const available = [{ id: polar.product, name: 'Balance' }]
  assert.deepEqual(await check(selected, 'product_not_found'), available)
  const foreign = { ...product, organization_id: randomUUID() }
  const archived = { ...product, is_archived: true }
  const subscription = { ...product, is_recurring: true }
  response = foreign
  await check(selected, 'wrong_organization')
  response = archived
  assert.deepEqual(await check(selected, 'product_archived'), available)
  response = subscription
  await check(selected, 'product_subscription')
  response = { items: [foreign, archived, subscription], pagination: { max_page: 1 } }
  assert.deepEqual(await check(input, 'no_products'), [])
  response = {
    items: [
      foreign,
      archived,
      subscription,
      product,
      ...Array.from({ length: 50 }, () => ({ ...product, id: randomUUID() })),
    ],
    pagination: { max_page: 1 },
  }
  const choices = await check(input, 'product_required')
  assert.equal(choices.length, 50)
  assert.deepEqual(choices[0], { id: product.id, name: 'One' })
  response = { items: [{ ...product, name: input.key }], pagination: { max_page: 1 } }
  await check(input, 'invalid_response')
  // A name is foreign text. It can neither break the list nor write in it.
  const name = '\u202eOne\n\u0000 balance' + 'x'.repeat(600)
  response = {
    items: [
      { ...product, name },
      { ...product, name: '\u200b' },
    ],
    pagination: { max_page: 1 },
  }
  assert.deepEqual(
    (await check(input, 'product_required')).map((p) => p.name),
    ['One balance' + 'x'.repeat(189), product.id],
  )
  const initial = await service.setup(other)
  assert.equal(
    initial.find((s) => s.provider === 'polar' && s.mode === 'live')?.steps.at(-1)?.reason,
    'approval_missing',
  )
  const saved = await service.save(other, card)
  assert.equal(saved.result, 'ok')
  assert.equal(
    (await service.command(other, { action: 'enable', id: card.id, version: 1 })).result,
    'seller_missing',
  )
  const status = (await service.setup(other)).find((s) => s.accountId === card.id)!
  assert.deepEqual([...methods], ['GET'])
  assert.equal(status.next, 'seller')
  assert.equal(status.steps[0]?.reason, 'seller_missing')
  assert.ok(
    status.steps.find((s) => s.id === 'webhook')?.copy.some((c) => c.value === 'charge.dispute.created'),
  )
  response = product
  const stored = await service.save(other, { ...selected, id: randomUUID() })
  const account = stored.board.accounts.find((a) => a.provider === 'polar')!
  assert.equal(account.product, product.id)
  response = foreign
  const refused = await service.command(other, {
    action: 'provision',
    id: account.id,
    version: account.version,
  })
  assert.equal(refused.check?.reason, 'wrong_organization')
  for (const [reply, reason] of [
    [archived, 'product_archived'],
    [undefined, 'product_not_found'],
  ] as const) {
    response = reply
    const result = await service.check(other, {
      id: account.id,
      version: account.version,
      mode: 'test',
      provider: 'polar',
    })
    assert.partialDeepStrictEqual(result.check, { reason, products: available })
    assert.equal(result.board.accounts.find((a) => a.id === account.id)?.testReason, reason)
  }
  assert.deepEqual([...methods], ['GET'])
})

await test('Polar resumes setup after a lost product or endpoint and keeps active sales on', async () => {
  await using t = await setup()
  const { other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await t.admin.query("INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,'de','light')", [
    other.subject,
  ])
  const sim = polarSimulator()
  const origin = 'https://shop.example'
  const service = paymentService(t.app, { origin, key: randomBytes(32), providers: sim.providers() })
  const id = randomUUID()
  const run = (version: number) => service.command(other, { action: 'provision', id, version })
  assert.equal((await run(1)).result, 'not_found')
  sim.products.clear()
  const input = { id, version: 0, mode: 'test', provider: 'polar' } as const
  const draft = await service.save(other, { ...input, key: sim.key })
  assert.deepEqual([draft.result, draft.check?.reason], ['ok', 'no_products'])
  const rights = (await service.setup(other)).find((s) => s.accountId === id)!.steps[0]!.copy
  assert.equal(rights.length, 11)
  for (const value of ['products:write', 'webhooks:read', 'webhooks:write'])
    assert.ok(rights.some((r) => r.value === value))

  for (const [status, result, reason] of [
    [403, 'auth', 'missing_products_write'],
    [422, 'invalid', 'invalid_response'],
    ['lost', 'unavailable', 'unavailable'],
  ] as const) {
    sim.setupFaults.set('product', status)
    const failed = await run(1)
    assert.deepEqual([failed.result, failed.check?.reason], [result, reason])
    assert.partialDeepStrictEqual(failed.board.accounts[0], { product: null, testReason: reason })
    assert.equal(sim.endpoints.size, 0)
  }
  const created = [...sim.products.values()][0]!
  assert.partialDeepStrictEqual(created, { name: 'Guthaben', metadata: { crawl_foundry_product: id } })
  sim.setupFaults.set('read', 403)
  const partial = await run(1)
  assert.equal(partial.result, 'auth')
  assert.partialDeepStrictEqual(partial.board.accounts[0], {
    version: 2,
    testReason: 'missing_webhooks_read',
    testOutcome: 'ok',
    hookReason: 'missing_webhooks_read',
    product: created.id,
    hookSet: false,
    enabled: false,
  })
  const steps = (await service.setup(other)).find((s) => s.accountId === id)!.steps
  assert.equal(steps.find((s) => s.id === 'key')?.state, 'done')
  assert.equal(steps.find((s) => s.id === 'webhook')?.reason, 'missing_webhooks_read')
  assert.equal(steps.find((s) => s.id === 'product')?.state, 'done')
  const before = sim.requests.length
  assert.equal((await run(1)).result, 'conflict')
  assert.equal(sim.requests.length, before)
  sim.setupFaults.set('hook', 403)
  const denied = await run(2)
  assert.deepEqual([denied.result, denied.check?.reason], ['auth', 'missing_webhooks_write'])
  sim.setupFaults.set('hook', 'lost')
  assert.equal((await run(2)).result, 'unavailable')
  const endpoint = [...sim.endpoints.values()][0]!
  assert.equal(endpoint.url, origin + '/api/payments/' + partial.board.accounts[0]!.hook)
  const lost = String(endpoint.secret)
  endpoint.events = ['order.created']
  const done = await run(2)
  const secret = String(endpoint.secret)
  assert.ok(secret !== lost)
  assert.equal(done.result, 'ok')
  assert.partialDeepStrictEqual(done.board.accounts[0], {
    version: 3,
    product: created.id,
    hookSet: true,
    enabled: false,
    testReason: null,
    hookReason: null,
  })
  assert.ok(Array.isArray(endpoint.events))
  for (const event of ['order.created', 'order.paid', 'refund.updated'])
    assert.ok(endpoint.events.includes(event))
  assert.equal(sim.products.size, 1)
  assert.equal(sim.endpoints.size, 1)
  const enabled = await service.command(other, { action: 'enable', id, version: 3 })
  assert.ok(enabled.board.accounts[0]?.enabled)
  const count = sim.requests.length
  const repeat = await run(4)
  assert.partialDeepStrictEqual(repeat.board.accounts[0], { version: 4, enabled: true })
  assert.ok(sim.requests.slice(count).every((r) => r.method === 'GET' && !r.path.includes('webhooks')))
  const order = { id: randomUUID(), checkout_id: randomUUID() }
  const { headers, body } = sim.message(secret, 'order.paid', order)
  assert.equal(await service.receive(done.board.accounts[0]!.hook, new Headers(headers), body), 'stored')
  assert.ok((await service.board(other)).accounts[0]?.hookVerifiedAt)
  const shown = JSON.stringify([done, repeat, await service.setup(other), sim.requests])
  for (const value of [sim.key, secret, lost]) assert.ok(!shown.includes(value))

  created.is_archived = true
  const replaced = await run(4)
  assert.equal(replaced.board.accounts[0]?.enabled, true)
  assert.notEqual(replaced.board.accounts[0]?.product, created.id)
  assert.equal(sim.endpoints.size, 1)
  await service.command(other, { action: 'retire', id, version: 5 })
  assert.equal((await run(6)).result, 'conflict')
})

await test('concurrent local setup creates one product and skips endpoints', async (ctx) => {
  await using t = await setup()
  const { other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  const sim = polarSimulator({ defaultCurrency: 'usd' })
  const options = { origin: 'http://localhost:3101', key: randomBytes(32), providers: sim.providers() }
  const service = paymentService(t.app, options)
  const id = randomUUID()
  const input = { id, version: 0, mode: 'test', provider: 'polar' } as const
  const saved = await service.save(other, { ...input, key: sim.key, product: sim.product })
  const hook = saved.board.accounts[0]!.hook
  sim.products.delete(sim.product)
  const run = () => service.command(other, { action: 'provision', id, version: 1 })
  const pair = await Promise.all([run(), run()])
  assert.deepEqual(pair.map((p) => p.result).sort(), ['conflict', 'ok'])
  assert.equal(sim.products.size, 1)
  assert.equal([...sim.products.values()][0]?.name, 'Credit')
  assert.ok(sim.requests.every((r) => !r.path.includes('webhook')))
  assert.equal(sim.requests.filter((r) => r.method === 'POST').length, 1)

  const origin = 'https://shop.example'
  const remote = paymentService(t.app, { ...options, origin })
  const enabled = await remote.command(other, { action: 'enable', id, version: 2 })
  assert.equal(enabled.result, 'ok')
  const provision = { action: 'provision', id, version: 3 } as const
  sim.setupFaults.set('hook', 403)
  const denied = await remote.command(other, provision)
  assert.partialDeepStrictEqual(denied.board.accounts[0], {
    enabled: true,
    testOutcome: 'ok',
    hookReason: 'missing_webhooks_write',
  })
  assert.equal((await remote.setup(other)).find((s) => s.accountId === id)?.next, 'webhook')
  const target = randomUUID()
  sim.endpoints.set(target, {
    id: target,
    created_at: new Date().toISOString(),
    url: origin + '/api/payments/' + hook,
    format: 'raw',
    enabled: false,
    events: [],
  })
  const timeout = ctx.mock.method(AbortSignal, 'timeout')
  const hidden = paymentService(t.app, {
    ...options,
    origin,
    providers: paymentProviders(async (request) => {
      const reply = await sim.send(request)
      if (!request.url.endsWith('/secret')) return reply
      assert.equal(timeout.mock.calls.find((c) => c.result === request.signal)?.arguments[0], 15_000)
      return JSON.stringify({ ...(JSON.parse(reply) as object), secret: null })
    }),
  })
  const failed = await hidden.command(other, provision)
  assert.equal(failed.check?.reason, 'invalid_response')
  assert.equal(failed.board.accounts[0]?.hookSet, false)
  const result = await remote.command(other, provision)
  assert.equal(result.result, 'ok')
  assert.equal(sim.endpoints.size, 1)
  const secret = String(sim.endpoints.get(target)?.secret)
  const msg = sim.message(secret, 'checkout.updated', { id: randomUUID() })
  assert.equal(await remote.receive(hook, new Headers(msg.headers), msg.body), 'stored')
  assert.ok(!JSON.stringify([result, failed]).includes(secret))
})

await test('Stripe replaces only its own marked endpoint after losing the signing secret', async () => {
  await using t = await setup()
  const { other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  const sim = stripeSimulator()
  const origin = 'https://shop.example'
  const service = paymentService(t.app, { origin, key: randomBytes(32), providers: sim.providers() })
  const id = randomUUID()
  const input = { id, version: 0, mode: 'test', provider: 'stripe' } as const
  const saved = await service.save(other, { ...input, key: sim.key })
  const hook = saved.board.accounts[0]!.hook
  const url = origin + '/api/payments/' + hook
  const metadata = { crawl_foundry_account: id }
  sim.endpoints.set('we_manual', { id: 'we_manual', created: 1, url, metadata: {} })
  sim.endpoints.set('we_other', { id: 'we_other', created: 2, url: url + '/', metadata })
  const run = (version = 1) => service.command(other, { action: 'provision', id, version })
  const setupSteps = (await service.setup(other)).find((s) => s.accountId === id)!.steps
  assert.ok(
    setupSteps.find((s) => s.id === 'key')?.copy.some((c) => c.value === 'webhook_endpoints:write'),
  )
  for (const [step, reason] of [
    ['read', 'missing_webhooks_read'],
    ['hook', 'missing_webhooks_write'],
  ] as const) {
    sim.setupFaults.set(step, 403)
    const result = await run()
    assert.deepEqual([result.result, result.check?.reason], ['auth', reason])
  }
  sim.setupFaults.set('hook', 422)
  assert.equal((await run()).check?.reason, 'invalid_response')
  sim.setupFaults.set('hook', 'lost')
  assert.equal((await run()).result, 'unavailable')
  const lost = [...sim.endpoints.values()].at(-1)!
  assert.partialDeepStrictEqual(lost, { url, metadata })
  assert.equal(sim.endpoints.size, 3)
  sim.setupFaults.set('delete', 403)
  assert.equal((await run()).check?.reason, 'missing_webhooks_write')
  const made = await run()
  assert.equal(made.result, 'ok')
  assert.partialDeepStrictEqual(made.board.accounts[0], { version: 2, enabled: false, hookSet: true })
  assert.ok(sim.endpoints.has('we_manual') && sim.endpoints.has('we_other'))
  assert.ok(!sim.endpoints.has(lost.id))
  assert.equal(sim.endpoints.size, 3)
  const endpoint = [...sim.endpoints.values()].at(-1)!
  assert.ok(Array.isArray(endpoint.enabled_events) && endpoint.enabled_events.includes('refund.updated'))
  const count = sim.requests.length
  const repeat = await run(2)
  assert.equal(repeat.result, 'ok')
  assert.ok(sim.requests.slice(count).every((r) => !r.path.includes('webhook')))
  const send = (secret: string) => {
    const msg = sim.message(secret, 'checkout.session.completed', { id: 'cs_test_example' })
    return service.receive(hook, new Headers(msg.headers), msg.body)
  }
  await assert.rejects(send(String(lost.secret)))
  assert.equal(await send(String(endpoint.secret)), 'stored')
  assert.ok((await service.board(other)).accounts[0]?.hookVerifiedAt)
  const shown = JSON.stringify([made, repeat, await service.setup(other), sim.requests])
  for (const value of [sim.key, String(lost.secret), String(endpoint.secret)])
    assert.ok(!shown.includes(value))
})

await test('only an explicit fresh check switches on, a rejected replacement leaves the account intact', async () => {
  await using t = await setup()
  const { other, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  const sim = polarSimulator()
  const key = randomBytes(32)
  const replacement = polarSimulator()
  const providers = paymentProviders((request) => {
    if (request.headers?.authorization === 'Bearer ' + replacement.key) {
      if (request.url.includes('/refunds/'))
        return Promise.reject(new ProviderResponse(403, 'private reply'))
      return sim.send({ ...request, headers: { authorization: 'Bearer ' + sim.key } })
    }
    return sim.send(request)
  })
  const origin = 'https://shop.example'
  const service = paymentService(t.app, { origin, key, providers })
  const base = { id: randomUUID(), mode: 'test', provider: 'polar' } as const
  const steps = async () =>
    (await service.setup(other)).find((s) => s.provider === 'polar' && s.mode === 'test')!
  const fresh = await steps()
  assert.equal(fresh.next, 'key')
  assert.ok(fresh.steps[0]?.copy.some((c) => c.value === 'organizations:read'))
  const first = await service.save(other, { ...base, version: 0, key: sim.key, enable: true })
  assert.equal(first.check?.reason, 'product_required')
  assert.equal(first.board.accounts[0]?.enabled, false)
  assert.equal((await steps()).next, 'product')
  // Nothing is reported as saved that was not stored, and a refused product is never selected.
  const early = await service.save(other, { ...base, version: 1, hookSecret: replacement.hookSecret })
  assert.deepEqual([early.result, early.board.accounts[0]?.hookSet], ['ok', true])
  const absent = await service.save(other, { ...base, version: 2, product: randomUUID() })
  assert.equal(absent.check?.reason, 'product_not_found')
  assert.deepEqual([absent.board.accounts[0]?.product, absent.board.accounts[0]?.version], [null, 2])
  const picked = await service.save(other, {
    ...base,
    version: 2,
    product: sim.product,
    hookSecret: sim.hookSecret,
    enable: true,
  })
  const account = picked.board.accounts[0]!
  assert.equal(account.enabled, false)
  assert.equal(
    (await service.check(other, { ...base, version: account.version })).board.accounts[0]?.enabled,
    false,
  )
  const enable = { action: 'enable', id: base.id, version: account.version } as const
  await assert.rejects(service.command(owner, enable))
  sim.faults.push(503)
  const failed = await service.command(other, enable)
  assert.equal(failed.check?.reason, 'unavailable')
  assert.equal(failed.board.accounts[0]?.enabled, false)
  const issue = (await steps()).steps[0]!
  assert.deepEqual([issue.state, issue.reason], ['failed', 'unavailable'])
  assert.ok(issue.checkedAt)
  const active = (await service.command(other, enable)).board.accounts[0]!
  assert.equal(active.enabled, true)
  assert.equal((await service.command(other, enable)).result, 'conflict')
  const rejected = await service.save(other, { ...base, version: active.version, key: replacement.key })
  assert.equal(rejected.check?.reason, 'missing_refunds_read')
  assert.deepEqual(rejected.board.accounts[0], active)
  const foreign = paymentService(t.app, { key, origin, providers: replacement.providers() })
  const wrong = await foreign.save(other, { ...base, version: active.version, key: replacement.key })
  assert.equal(wrong.check?.reason, 'wrong_organization')
  assert.deepEqual(wrong.board.accounts[0], active)
  const same = await service.save(other, { ...base, version: active.version })
  assert.equal(same.result, 'ok')
  assert.equal(same.board.accounts[0]?.enabled, true)
  const hook = async () => (await steps()).steps.find((s) => s.id === 'webhook')!
  assert.equal((await hook()).reason, 'waiting_for_message')
  assert.ok((await hook()).copy.some((c) => c.value === origin + '/api/payments/' + account.hook))
  const send = async (secret: string) => {
    const { body, headers } = sim.message(secret, 'test.event', { id: randomUUID() })
    return service.receive(account.hook, new Headers(headers), body)
  }
  await assert.rejects(send(replacement.hookSecret))
  assert.equal((await hook()).checkedAt, null)
  assert.equal(await send(sim.hookSecret), 'other')
  const verified = await hook()
  assert.equal(verified.state, 'done')
  assert.ok(verified.checkedAt)
  const moved = paymentService(t.app, { origin: 'https://other.example', key, providers })
  assert.equal((await moved.board(other)).accounts[0]?.hookVerifiedAt, null)
  const old = same.board.accounts[0].version
  const rotated = await service.save(other, {
    ...base,
    version: old,
    hookSecret: replacement.hookSecret,
  })
  assert.equal(rotated.board.accounts[0]?.enabled, true)
  assert.equal(await payments.confirmHook(t.app, account.hook, old, origin), false)
  await assert.rejects(send(sim.hookSecret))
  assert.equal((await hook()).checkedAt, null)
  // While the account is being changed, a message is stored at once and proves nothing.
  const paid = sim.message(replacement.hookSecret, 'order.paid', {
    id: randomUUID(),
    checkout_id: randomUUID(),
  })
  await t.admin.query('BEGIN')
  await t.admin.query('UPDATE billing.payment_account SET updated_at=updated_at')
  assert.equal(await service.receive(account.hook, new Headers(paid.headers), paid.body), 'stored')
  await t.admin.query('ROLLBACK')
  assert.equal((await hook()).checkedAt, null)
  assert.equal(await send(replacement.hookSecret), 'other')
  assert.equal((await steps()).next, null)
  const shown = JSON.stringify([rejected, rotated, await steps()])
  for (const value of [
    sim.key,
    sim.hookSecret,
    replacement.key,
    replacement.hookSecret,
    'private reply',
  ])
    assert.ok(!shown.includes(value))
  // After a restore nobody can open the old secret for messages. It has to be entered again.
  await t.admin.query(
    `UPDATE billing.payment_account SET epoch=gen_random_uuid(),hook_verified_at=NULL,hook_origin=NULL`,
  )
  const { version } = (await service.board(other)).accounts[0]!
  const stale = await service.command(other, { action: 'provision', id: base.id, version })
  assert.equal(stale.result, 'secret_required')
  const restored = await service.save(other, { ...base, version, key: sim.key })
  assert.partialDeepStrictEqual(restored.board.accounts[0], { hookSet: false, enabled: false })
  assert.equal((await hook()).reason, 'hook_secret_required')
  assert.ok(sim.requests.every((r) => r.method === 'GET'))
})

await test('replacing access resumes the same merchant and its open checkout with a new key', async () => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)
  const sim = polarSimulator()
  const replacement = polarSimulator()
  let replaced = false
  const providers = paymentProviders(async (request) => {
    if (!replaced) return sim.send(request)
    if (request.headers?.authorization !== 'Bearer ' + replacement.key) throw new ProviderResponse(401)
    return sim.send({ ...request, headers: { authorization: 'Bearer ' + sim.key } })
  })
  const key = randomBytes(32)
  const service = paymentService(t.app, { key, providers, origin: 'https://app.example' })
  const id = randomUUID()
  const draft = { id, version: 0, mode: 'test', provider: 'polar', product: sim.product } as const
  const first = await service.save(x.other, { ...draft, key: sim.key })
  const enable = (version: number) => service.command(x.other, { action: 'enable', id, version })
  const active = (await enable(first.board.accounts[0]!.version)).board.accounts[0]!
  const buyer = await x.signed(x.owner)
  const made = await service.start(buyer, x.org, {
    accountId: id,
    requestId: randomUUID(),
    netCents: 2000,
    grossCents: null,
    business: true,
    locale: 'de',
  })
  assert.ok(made.ok)
  const retired = await service.command(x.other, { action: 'retire', id, version: active.version })
  const previous = retired.board.accounts[0]!
  assert.ok(previous.retiredAt && previous.writeProven)
  replaced = true
  const input = { ...draft, id: randomUUID(), key: replacement.key, enable: true }
  const failed = await service.save(x.other, { ...input, key: 'polar_oat_invalid' })
  assert.equal(failed.check?.reason, 'invalid_key')
  assert.deepEqual(failed.board.accounts, [previous])
  const resumed = await service.save(x.other, input)
  assert.equal(resumed.result, 'ok')
  assert.equal(resumed.board.accounts.length, 1)
  assert.partialDeepStrictEqual(resumed.board.accounts[0], {
    id,
    version: previous.version + 1,
    enabled: false,
    retiredAt: null,
    openCount: 1,
    writeProven: false,
    hook: active.hook,
  })
  assert.equal((await service.save(x.other, input)).result, 'conflict')
  assert.equal((await enable(previous.version)).result, 'conflict')
  sim.pay(made.url.split('/').at(-1)!)
  await service.status(buyer, x.org, made.id, true)
  await runPayments(x.worker, key, providers)
  assert.equal((await service.status(buyer, x.org, made.id, false)).state, 'paid')
  const enabled = await enable(previous.version + 1)
  assert.equal(enabled.board.accounts[0]?.enabled, true)
  assert.equal(enabled.board.accounts[0]?.writeProven, false)
})

await test('payment providers', async (s) => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)

  await s.test(
    'a verified payment posts once, whatever arrives twice, late or out of order',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-first' }
      assert.equal(await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar'), 'ok')
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', polar.id, 1, 'enable'),
        'not_ready',
      )
      await x.enable(polar.id)
      const start = Number((await x.state()).balanceCents)

      // Tax is unknown until the provider confirms it.
      const id = await x.order(polar.id, 2000)
      const { rows } = await t.admin.query('SELECT tax,gross,seller FROM billing.checkout WHERE id=$1', [
        id,
      ])
      assert.deepEqual(rows, [{ tax: null, gross: null, seller: 'polar' }])
      const p = x.purchase(polar, id, { net: 2000, tax: 380 })
      assert.equal(await p.refund(595, 500), 'waiting')
      assert.equal((await x.state()).balanceCents, start)
      assert.deepEqual(await Promise.all([p.pay(), p.pay(), p.pay()]), ['applied', 'applied', 'applied'])
      assert.equal((await x.state()).balanceCents, start + 1500)
      assert.equal(await p.refund(595, 500), 'applied')
      assert.equal((await x.state()).balanceCents, start + 1500)

      // A tax-only correction returns money to the buyer, never balance.
      assert.equal(await p.refund(285, 0), 'applied')
      assert.equal((await x.state()).balanceCents, start + 1500)

      // A different net amount or a second purchase on the same payment stops.
      const wrong = await x.order(polar.id, 1000)
      assert.equal(await x.purchase(polar, wrong, { net: 900, tax: 171 }).pay(), 'quarantined')
      const reused = await x.order(polar.id, 2000)
      assert.equal(
        await x.purchase(polar, reused, { net: 2000, tax: 380 }, p.paymentId).pay(),
        'quarantined',
      )
      assert.equal((await x.state()).balanceCents, start + 1500)

      // The provider's clock may be up to five minutes behind ours.
      for (const [behind, outcome, booked] of [
        [300_001, 'quarantined', 1500],
        [300_000, 'applied', 2500],
      ] as const) {
        const early = await x.order(polar.id, 1000)
        const {
          rows: [made],
        } = await t.admin.query<{ at: string }>(
          'SELECT created_at AS at FROM billing.checkout WHERE id=$1',
          [early],
        )
        assert.equal(
          await x
            .purchase(polar, early, { net: 1000, tax: 190 }, undefined, Number(made!.at) - behind)
            .pay(),
          outcome,
        )
        assert.equal((await x.state()).balanceCents, start + booked)
      }

      // Paid after the session expired: the money arrived, so it is booked.
      const late = await x.order(polar.id, 1000)
      await t.admin.query(
        'UPDATE billing.checkout SET created_at=created_at-172800000,expires_at=expires_at-172800000 WHERE id=$1',
        [late],
      )
      assert.equal(await x.purchase(polar, late, { net: 1000, tax: 0 }).pay(), 'applied')
      assert.equal((await x.state()).balanceCents, start + 3500)
    },
  )

  await s.test(
    'gross refunds round once and disputes hold, lose, win late and reopen only for a new case',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_first' }
      assert.equal(await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator'), 'ok')
      await x.enable(stripe.id)
      const start = Number((await x.state()).balanceCents)
      const p = x.purchase(stripe, await x.order(stripe.id, 1000, true), { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      assert.equal(await p.refund(595), 'applied')
      assert.equal((await x.state()).balanceCents, start + 500)
      // A failed refund that never counted changes nothing.
      assert.equal(await p.failed('re_never'), 'ignored')
      assert.equal((await x.state()).balanceCents, start + 500)
      assert.equal(await p.dispute('lose', 'dp_1', 595), 'waiting')
      assert.equal(await p.dispute('dispute', 'dp_1', 595), 'applied')
      assert.equal((await x.state()).balanceCents, start)
      assert.equal(await p.dispute('win', 'dp_1', 595), 'applied')
      assert.equal((await x.state()).availableCents, start + 500)
      assert.equal(await p.dispute('dispute', 'dp_1', 595), 'applied')
      assert.equal((await x.state()).availableCents, start + 500)
      assert.equal(await p.dispute('dispute', 'dp_2', 595), 'applied')
      assert.equal((await x.state()).availableCents, start)
      assert.equal(await p.dispute('lose', 'dp_2', 100), 'quarantined')
      assert.equal((await x.state()).availableCents, start)
    },
  )

  await s.test(
    'changing the provider keeps the old account working until its purchases are settled',
    async () => {
      const first = { id: randomUUID(), provider: 'stripe', reference: 'acct_old' }
      const next = { id: randomUUID(), provider: 'stripe', reference: 'acct_new' }
      await x.save(first.id, 0, 'stripe', 'test', first.reference, 'operator')
      await x.enable(first.id)
      const start = Number((await x.state()).balanceCents)
      const id = await x.order(first.id, 5000, true)
      await x.save(next.id, 0, 'stripe', 'test', next.reference, 'operator')
      assert.deepEqual(
        await x.run(
          t.app,
          await x.signed(x.owner),
          'begin_checkout',
          x.org,
          randomUUID(),
          1000,
          first.id,
          1190,
          'true',
        ),
        { error: 'unavailable' },
      )
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', first.id, 3, 'forget'),
        'in_use',
      )
      const p = x.purchase(first, id, { net: 5000, tax: 950 })
      assert.equal(await p.pay(), 'applied')
      assert.equal((await x.state()).balanceCents, start + 5000)
      assert.equal(await p.refund(5950), 'applied')
      assert.equal((await x.state()).balanceCents, start)
      assert.equal(await x.run(t.app, x.other, 'change_payment_account', first.id, 3, 'forget'), 'ok')
      await assert.rejects(p.refund(5951))
    },
  )

  await s.test('the inbox stores before it confirms and retries without losing a delivery', async () => {
    const id = randomUUID()
    await x.save(id, 0, 'polar', 'test', 'org-polar', 'polar')
    const accounts = (await x.run(t.app, x.other, 'payment_accounts')) as { id: string; hook: string }[]
    const account = accounts.find((row) => row.id === id)
    assert.equal(JSON.stringify(account).includes('sealed-'), false)
    const accept = (key: string, hash: string, hook = account!.hook) =>
      x.run(t.app, null, 'accept_delivery', hook, key, 'order.paid', 'ord_1', hash)
    assert.equal(await accept('evt_1', 'a'.repeat(64)), 'stored')
    assert.equal(await accept('evt_1', 'a'.repeat(64)), 'known')
    assert.equal(await accept('evt_1', 'b'.repeat(64)), 'conflict')
    await assert.rejects(accept('evt_2', 'a'.repeat(64), randomUUID()))
    const job = (await x.run(x.worker, null, 'claim_delivery')) as { id: string; attempts: number }
    assert.equal(job.attempts, 1)
    assert.equal(await x.run(x.worker, null, 'claim_delivery'), null)
    await t.admin.query('UPDATE billing.payment_delivery SET due_at=1')
    assert.equal(((await x.run(x.worker, null, 'claim_delivery')) as { attempts: number }).attempts, 2)
    await x.run(x.worker, null, 'finish_delivery', job.id, 'applied')
    await t.admin.query('UPDATE billing.payment_delivery SET received_at=1,done_at=1,conflict_hash=NULL')
    assert.equal(await x.run(x.worker, null, 'sweep_deliveries'), 1)
  })

  await s.test(
    'thirty days after an order ran out a person decides about our own sale, the buyer details are gone',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_late' }
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-late' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      for (const account of [stripe, polar]) await x.enable(account.id)
      // An order is open for one day, so 30 days back is inside the limit and 32 is outside.
      const aged = async (account: string, days: number, ours = false) => {
        const id = await x.order(account, 1000, ours)
        await t.admin.query(
          'UPDATE billing.checkout SET created_at=created_at-$2::bigint,expires_at=expires_at-$2::bigint WHERE id=$1',
          [id, days * 86_400_000],
        )
        return id
      }
      const inside = await aged(stripe.id, 30, true)
      const outside = await aged(stripe.id, 32, true)
      const foreign = await aged(polar.id, 32)
      const start = Number((await x.state()).availableCents)

      await x.run(x.worker, null, 'schedule_checks')
      const checked = await t.admin.query<{ object: string }>(
        "SELECT object FROM billing.payment_delivery WHERE delivery_key LIKE 'daily:%' AND object=ANY($1)",
        [[inside, outside, foreign].map((id) => 'cs_' + id)],
      )
      assert.deepEqual(checked.rows, [{ object: 'cs_' + inside }])
      // The key stays as long as a bank debit can still pay an order.
      assert.equal(await x.run(t.app, x.other, 'change_payment_account', stripe.id, 2, 'retire'), 'ok')
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', stripe.id, 3, 'forget'),
        'in_use',
      )
      await x.run(x.worker, null, 'sweep_deliveries')
      const kept = await t.admin.query(
        'SELECT checkout_id AS id FROM billing.invoice_request WHERE checkout_id=ANY($1)',
        [[inside, outside]],
      )
      assert.deepEqual(kept.rows, [{ id: inside }])

      const money = { net: 1000, tax: 190 }
      assert.equal(await x.purchase(stripe, outside, money).pay(), 'quarantined')
      assert.equal((await x.state()).availableCents, start)
      assert.equal(await x.purchase(stripe, inside, money).pay(), 'applied')
      // Polar sold it and has written the invoice. We only owe the balance.
      assert.equal(await x.purchase(polar, foreign, money).pay(), 'applied')
      assert.equal((await x.state()).availableCents, start + 2000)
    },
  )

  await s.test(
    'a payment first settles spending that a chargeback left open, a late win gives it back',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-debt' }
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      await x.enable(polar.id)
      const first = x.purchase(polar, await x.order(polar.id, 1000), { net: 1000, tax: 190 })
      assert.equal(await first.pay(), 'applied')
      // Everything the organization owns is spent.
      const at = Date.now() + 1000
      const all = Number((await x.state()).availableCents)
      const job = randomUUID()
      await t.admin.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,$4,$4,1,$5)", [
        x.org,
        job,
        x.owner.subject,
        all,
        at,
      ])
      await t.admin.query("SELECT billing.wallet_settle($1,'audit',$2,$3,$4)", [x.org, job, all, at + 1])
      assert.equal((await x.state()).availableCents, 0)
      await first.dispute('dispute', 'dp_x')
      assert.equal(await first.dispute('lose', 'dp_x'), 'applied')
      assert.equal((await x.state()).debtCents, 1000)
      const id = await x.order(polar.id, 5000)
      const second = x.purchase(polar, id, { net: 5000, tax: 950 })
      assert.equal(await second.pay(), 'applied')
      const settled = await x.state()
      assert.deepEqual([settled.debtCents, settled.availableCents], [0, 4000])
      assert.equal(await first.dispute('win', 'dp_x'), 'applied')
      assert.equal((await x.state()).availableCents, 5000)
      assert.equal(await second.refund(5950, 5000), 'applied')
      const receipt = await x.run(t.app, await x.signed(x.owner), 'payment_status', x.org, id)
      assert.partialDeepStrictEqual(receipt, {
        creditedCents: 5000,
        before: { availableCents: 0 },
        after: { availableCents: 4000 },
        refundedNetCents: 5000,
      })
      const end = await x.state()
      assert.deepEqual([end.debtCents, end.matched], [0, true])
      // The first payment pays for the ten euros that were really spent.
      assert.equal(end.availableCents, 0)
    },
  )

  await s.test(
    'the page shows what was paid, the operator sees what waits, nobody else reads either',
    async () => {
      const account = { id: randomUUID(), provider: 'polar', reference: 'org-view' }
      await x.save(account.id, 0, 'polar', 'test', account.reference, 'polar')
      await x.enable(account.id)
      const mine = await x.signed(x.owner)
      const view = async () => PaymentView.parse(await x.run(t.app, mine, 'payment_view', x.org, 1))
      const before = await view()
      assert.ok(before.accounts.some((a) => a.id === account.id))
      const id = await x.order(account.id, 2000)
      assert.equal((await view()).total, before.total)
      const status = async () =>
        ((await x.run(t.app, mine, 'payment_status', x.org, id)) as { state: string }).state
      assert.equal(await status(), 'checking')
      assert.equal(await x.purchase(account, id, { net: 2000, tax: 380 }).pay(), 'applied')
      assert.equal(await status(), 'paid')
      const after = await view()
      assert.deepEqual(
        [after.total, after.confirmed, after.privateBuyer],
        [before.total + 1, true, false],
      )
      const item = after.items.find((i) => i.id === id)!
      assert.deepEqual(
        [item.netCents, item.grossCents, item.refundableCents, item.review],
        [2000, 2380, 2000, false],
      )
      assert.equal(await x.run(t.app, mine, 'request_refund', x.org, id, item.version, 500), 'ok')
      const board = (await x.run(t.app, x.other, 'operator_payments')) as {
        refunds: Record<string, unknown>[]
        recent: { id: string }[]
        reviews: unknown[]
      }
      const asked = board.refunds.find((r) => r.id === id)!
      assert.deepEqual([asked.netCents, asked.grossCents], [500, 595])
      assert.ok(board.recent.some((r) => r.id === id) && board.reviews.length > 0)
      assert.deepEqual(await x.run(t.app, x.other, 'transfer_quote', x.org, 5000), { grossCents: 5950 })
      const buyer = (await x.run(t.app, mine, 'payment_buyer', x.org)) as { profile: { name: string } }
      assert.equal(buyer.profile.name, company.name)
      for (const [name, ...args] of [
        ['payment_view', x.org, 1],
        ['payment_status', x.org, id],
        ['payment_buyer', x.org],
      ] as [string, ...Value[]][])
        await assert.rejects(x.run(t.app, await x.signed(x.reader), name, ...args), name)
      await assert.rejects(x.run(t.app, mine, 'payment_view', x.foreignOrg, 1))
      await assert.rejects(x.run(t.app, x.owner, 'operator_payments'))
      await assert.rejects(x.run(t.app, x.owner, 'transfer_quote', x.org, 5000))
    },
  )
})

// Webhook, return and daily check reach the same payment through four workers. Each has
// read the paid order before the first one books it.
await test('webhook, return and daily check meet: the payment posts once', async () => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)
  const sim = polarSimulator()
  const real = sim.providers().polar
  const reads = { count: 0, together: Promise.withResolvers<void>() }
  const polar = {
    ...real,
    read: async (...args: Parameters<typeof real.read>) => {
      const state = await real.read(...args)
      if (++reads.count === 4) reads.together.resolve()
      await Promise.race([
        reads.together.promise,
        delay(20_000, undefined, { ref: false }).then(() => {
          throw new Error('The four never met')
        }),
      ])
      return state
    },
  }
  const key = randomBytes(32)
  const service = paymentService(t.app, { origin: 'https://app.example', key, providers: { polar } })
  const accountId = randomUUID()
  const saved = await service.save(x.other, {
    id: accountId,
    provider: 'polar',
    mode: 'test',
    version: 0,
    enable: true,
    key: sim.key,
    hookSecret: sim.hookSecret,
    product: sim.product,
  })
  assert.equal(saved.result, 'ok')
  assert.equal(saved.board.accounts[0]?.enabled, false)
  const enabled = await service.command(x.other, {
    action: 'enable',
    id: accountId,
    version: saved.board.accounts[0].version,
  })
  assert.equal(enabled.result, 'ok')
  assert.equal(enabled.board.accounts[0]?.enabled, true)
  const { hook } = saved.board.accounts[0]
  const buyer = await x.signed(x.owner)
  const before = Number((await x.state()).balanceCents)
  const made = await service.start(buyer, x.org, {
    requestId: randomUUID(),
    accountId,
    netCents: 2000,
    grossCents: null,
    business: true,
    locale: 'de',
  })
  assert.ok(made.ok)
  const session = made.url.split('/').at(-1)!
  const order = sim.pay(session)

  const second = await t.worker()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => second.close())
  const messages = [
    sim.message(sim.hookSecret, 'order.paid', { id: order, checkout_id: session }),
    sim.message(sim.hookSecret, 'checkout.updated', { id: session }),
  ]
  await Promise.all([
    ...messages.map(({ headers, body }) => service.receive(hook, new Headers(headers), body)),
    service.status(buyer, x.org, made.id, true),
    payments.scheduleChecks(x.worker),
  ])
  await Promise.all([x.worker, second, x.worker, second].map((db) => runPayments(db, key, { polar })))

  assert.equal(reads.count, 4)
  const { rows: inbox } = await t.admin.query(
    'SELECT outcome,count(*)::integer AS n FROM billing.payment_delivery GROUP BY outcome',
  )
  assert.deepEqual(inbox, [{ outcome: 'applied', n: 4 }])
  const { rows: booked } = await t.admin.query(
    "SELECT cents FROM billing.ledger_event WHERE kind='paid' AND tranche=$1",
    [made.id],
  )
  assert.deepEqual(booked, [{ cents: 2000 }])
  assert.equal((await x.state()).balanceCents, before + 2000)

  // The free check cannot try the right to write. The operator learns it from the first order.
  sim.faults.push(403)
  await assert.rejects(
    service.start(await x.signed(x.owner), x.org, {
      requestId: randomUUID(),
      accountId,
      netCents: 1000,
      grossCents: null,
      business: true,
      locale: 'de',
    }),
  )
  const [shown] = (await service.board(x.other)).accounts
  assert.deepEqual(
    [shown?.enabled, shown?.testOutcome, shown?.testReason, shown?.writeProven],
    [true, 'auth', 'checkout_refused', false],
  )
  const steps = (await service.setup(x.other)).find((s) => s.accountId === accountId)!
  assert.deepEqual([steps.next, steps.steps[0]?.state], ['key', 'failed'])
  assert.equal(
    await payments.noteRefusal(t.app, accountId, shown!.version + 1, 'checkout_refused'),
    false,
  )
})
