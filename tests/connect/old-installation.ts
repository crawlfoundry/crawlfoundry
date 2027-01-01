import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { LinkCall, SignedReply } from '@crawlfoundry/contracts/connect-link'
import { Keyword } from '@crawlfoundry/contracts/keywords'
import { connectService } from '@crawlfoundry/core/connect-installation'
import {
  linkClient,
  pairing,
  RelayUnavailable,
  type Post,
} from '../../packages/core/src/connect-relay/client.ts'
import { identity } from '../../packages/core/src/connect-relay/signature.ts'
import { readMarketValues } from '../../packages/core/src/providers/dataforseo-market-values.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import { prepareKeywordData } from '../../packages/core/src/providers/keyword-data.ts'
import { VISIBILITY_MODEL_DEFAULTS } from '../../packages/core/src/providers/visibility-models.ts'
import { askOpenRouterVisibility } from '../../packages/core/src/providers/visibility-openrouter.ts'
import { channelCents } from '../../packages/core/src/wallet-purchase.ts'
import { setup } from '../setup.ts'
import type { Exchange } from './old-process.ts'

type Client = ReturnType<typeof linkClient>
type Wallet = { balance: number; reserved: number; sales: number; posts: number }
const origin = 'https://seo.example'
const cloud = 'https://app.crawlfoundry.com'
const market = {
  market: 'DE',
  engine: 'google',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const extended = ['areaMaps', 'localKeywordMetrics', 'businessProfiles', 'visibility_app']

async function quote(client: Client, product: string, usd: string) {
  const price = await client.price([usd])
  assert.ok('maximumCents' in price && price.expiresAt > Date.now())
  assert.ok(!('knowledgeParts' in price))
  assert.deepEqual(price.maximumCents, [channelCents('connect', usd, '0.9')])
  return {
    product,
    supplier: product === 'visibility' ? ('openrouter' as const) : ('dataforseo' as const),
    operation: randomUUID(),
    usd,
    priceVersion: price.priceVersion,
    maximumCents: price.maximumCents[0]!,
  }
}

async function keywords(client: Client, operation: string, kind: 'metrics' | 'tracking') {
  const word = Keyword.parse({
    ...market,
    id: randomUUID(),
    phrase: 'gartenhaus',
    topic: null,
    source: 'manual',
    lists: [],
    tracked: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 1,
  })
  const task = prepareKeywordData({ kind, tag: randomUUID(), keywords: [word] })
  const transport = client.transport(operation, 1)
  const sent = await task.submit(async (request) => {
    const first = await transport(request)
    assert.equal(await transport(request), first)
    return first
  })
  if (kind === 'metrics') assert.equal(sent.items[0]?.state, 'complete')
  else {
    const ticket = sent.items[0]?.ticket
    assert.ok(ticket)
    assert.equal((await task.poll(transport, ticket)).items[0]?.state, 'complete')
  }
}

async function snapshot(client: Client, operation: string, kind: 'marketLinks' | 'domainSnapshot') {
  const day = new Date().toISOString().slice(0, 10)
  const domain = 'shop.example'
  const scope =
    kind === 'domainSnapshot'
      ? { location_code: 2276, language_code: 'de', item_types: ['organic'] }
      : { mode: 'as_is', include_subdomains: true, backlinks_status_type: 'live' }
  const reply = await client.part({
    action: 'send',
    operation,
    part: 1,
    path: products[kind].path,
    body: [{ target: domain, tag: operation, limit: 50, ...scope }],
  })
  assert.equal(reply.state, 'answered', kind)
  const { tasks } = JSON.parse(reply.answer) as { tasks: [{ result: [unknown] }] }
  const selection = { kind, domain, from: day, to: day, page: 1, market }
  assert.equal(readMarketValues(selection, tasks[0].result[0], day, 50).kind, kind)
}

async function question(client: Client, operation: string) {
  const result = await askOpenRouterVisibility(
    { apiKey: 'simulated-simulated' },
    {
      kind: 'prompt',
      text: 'Wer baut Hochbeete?',
      brand: 'GartenHaus',
      market: 'DE',
      language: 'de',
      tracked: true,
    },
    operation,
    () => Promise.resolve(true),
    client.transport(operation, 1),
  )
  assert.equal(result.kind, 'completed')
  assert.match(result.response, /GartenHaus/)
}

async function purchases(client: Client, exchange: Exchange) {
  const wallet = () => exchange<Wallet>({ action: 'wallet' })
  for (const [product, usd, actual] of [
    ['keywordMetrics', '0.01212', '0.01212'],
    ['organic', '0.0006', '0.01'],
    ['marketLinks', '0.0258', '0.024'],
    ['domainSnapshot', '0.018', '0.012'],
    ['visibility', VISIBILITY_MODEL_DEFAULTS.openrouter.maximumUsd, '0.0041'],
  ] as const) {
    const before = await wallet()
    const order = await quote(client, product, usd)
    const { operation, maximumCents } = order
    assert.deepEqual(await client.open(order), { state: 'open' }, product)
    assert.deepEqual(await client.open(order), { state: 'open' })
    assert.deepEqual(await wallet(), { ...before, reserved: maximumCents, sales: before.sales + 1 })
    if (product === 'visibility') await question(client, operation)
    else if (product === 'marketLinks' || product === 'domainSnapshot')
      await snapshot(client, operation, product)
    else await keywords(client, operation, product === 'organic' ? 'tracking' : 'metrics')
    assert.equal((await client.part({ action: 'fetch', operation, part: 1 })).state, 'answered')
    const receipt = await client.close(operation)
    assert.equal(receipt.state, 'completed', product)
    assert.equal(receipt.chargedCents, Math.min(maximumCents, channelCents('connect', actual, '0.9')))
    assert.deepEqual(await client.close(operation), receipt)
    assert.deepEqual(await wallet(), {
      balance: before.balance - receipt.chargedCents,
      reserved: 0,
      posts: before.posts + 1,
      sales: before.sales + 1,
    })
  }
}

async function offers(client: Client, current: boolean) {
  const status = await client.status()
  assert.equal(status.state, 'active')
  assert.ok(!status.products.some(({ product }) => extended.includes(product)))
  for (const product of ['keywordMetrics', 'organic', 'marketLinks', 'domainSnapshot', 'visibility'])
    assert.ok(
      status.products.some((p) => p.product === product && !p.blocked),
      product,
    )
  if (client.mailReady) assert.equal(await client.mailReady(), false)
  if (client.agentModels) assert.equal(await client.agentModels(), null)
  if (client.ranking) assert.equal(await client.ranking(), null)
  if (client.uses) assert.ok(Array.isArray((await client.uses()).uses))
  if (current) {
    assert.equal(await client.questionSources(true), null)
    assert.equal(await client.questionModel(), null)
    assert.deepEqual(await client.mailTemplates(), { ready: false, templates: [] })
    assert.deepEqual(await client.mailKinds(), { templates: [] })
    assert.deepEqual(await client.mailReports(), { templates: [] })
    assert.deepEqual(await client.origin(origin), { verified: false, templates: [] })
    await assert.rejects(client.price(['0.01'], undefined, 50), RelayUnavailable)
  } else {
    assert.equal(LinkCall.safeParse({ action: 'status', catalogue: 2 }).success, false)
    assert.equal(
      LinkCall.safeParse({ action: 'price', usd: ['0.01'], knowledgeParts: 50 }).success,
      false,
    )
    assert.equal(
      LinkCall.safeParse({ action: 'close', operation: randomUUID(), savedQuestion: true }).success,
      false,
    )
    assert.equal(LinkCall.safeParse({ action: 'question-sources', ai: true }).success, false)
    assert.equal(LinkCall.safeParse({ action: 'question-model' }).success, false)
    assert.equal(LinkCall.safeParse({ action: 'mail-ready', templates: true }).success, false)
  }
}

async function separateClient(
  post: Post,
  publicKey: string,
  exchange: Exchange,
  action: 'approve' | 'approveForeign' = 'approve',
) {
  const key = identity()
  const pinned = [{ publicKey }]
  const me = { installation: randomUUID(), epoch: randomUUID(), origin }
  const pair = pairing(post, pinned, me, key)
  assert.equal((await pair.open()).state, 'open')
  assert.deepEqual(await exchange({ action, id: pair.id }), { state: 'approved' })
  const result = await pair.collect()
  assert.equal(result.state, 'approved')
  const link = result.id
  const client = linkClient(post, pinned, { ...me, key, link }, { wait: () => Promise.resolve() })
  return { client, link }
}

async function protectedPurchase(post: Post, publicKey: string, exchange: Exchange) {
  let loseReceipt = false
  let lost: unknown
  const interrupted: Post = async (path, body) => {
    const response = await post(path, body)
    if (!loseReceipt) return response
    loseReceipt = false
    assert.equal(response.status, 200)
    lost = SignedReply.parse(response.body).reply.body
    return { status: 502, body: null }
  }
  const { client, link } = await separateClient(interrupted, publicKey, exchange)
  const { client: foreign } = await separateClient(post, publicKey, exchange, 'approveForeign')
  const wallet = () => exchange<Wallet>({ action: 'wallet' })
  const other = () => exchange<Wallet>({ action: 'foreignWallet' })
  const before = await wallet()
  const outside = await other()
  const status = await foreign.status()
  assert.equal(status.state, 'active')
  assert.equal(status.availableCents, 10000)

  const order = await quote(client, 'keywordMetrics', '0.05')
  const { operation, maximumCents } = order
  assert.deepEqual(await client.open(order), { state: 'open' })
  await exchange({ action: 'reprice' })
  const price = await client.price([order.usd])
  assert.ok('maximumCents' in price)
  assert.notEqual(price.priceVersion, order.priceVersion)
  assert.ok(price.maximumCents[0]! > maximumCents)
  const fresh = {
    ...order,
    operation: randomUUID(),
    priceVersion: price.priceVersion,
    maximumCents: price.maximumCents[0]!,
  }
  const stale = { state: 'refused', reason: 'price' }
  assert.deepEqual(await client.open({ ...fresh, priceVersion: order.priceVersion }), stale)
  assert.deepEqual(await client.open({ ...fresh, maximumCents }), stale)
  assert.deepEqual(await client.open({ ...fresh, operation }), { state: 'refused', reason: 'changed' })
  assert.deepEqual(await client.open(order), { state: 'open' })
  assert.deepEqual(await wallet(), { ...before, reserved: maximumCents, sales: before.sales + 1 })

  const send = (buyer: Client, part: number) =>
    buyer.part({
      action: 'send',
      operation,
      part,
      path: products.metrics.path,
      body: [{ location_code: 2276, language_code: 'de', keywords: ['garten'], tag: randomUUID() }],
    })
  const answer = await send(client, 1)
  assert.equal(answer.state, 'answered')
  const read = { action: 'fetch', operation, part: 1 } as const
  const hidden = { state: 'refused', reason: 'unknown' }
  assert.deepEqual(await foreign.part(read), hidden)
  assert.deepEqual(await send(foreign, 2), hidden)
  assert.deepEqual(await foreign.close(operation), hidden)
  assert.deepEqual(await exchange({ action: 'revoke', id: link }), { state: 'changed' })
  const revoked = { state: 'refused', reason: 'link' }
  assert.deepEqual(await send(client, 2), revoked)
  assert.deepEqual(await client.open(fresh), revoked)
  assert.deepEqual(await client.part(read), answer)

  loseReceipt = true
  const receipt = await client.close(operation)
  assert.equal(receipt.state, 'completed')
  assert.equal(receipt.chargedCents, 2, 'the confirmed rate applies, the new rate would cost 4 cents')
  assert.deepEqual(receipt, lost)
  assert.deepEqual(await foreign.close(operation), hidden)
  const posts = before.posts + 1
  assert.deepEqual(await wallet(), {
    balance: before.balance - 2,
    reserved: 0,
    sales: before.sales + 1,
    posts,
  })
  assert.deepEqual(await other(), { ...outside, posts })
}

export async function exercise(exchange: Exchange, publicKey: string, current: boolean) {
  await using own = await setup()
  const { owner, other } = own.fixture
  await own.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const post: Post = (path, body) => exchange({ path, body })
  const access = { post, keys: [publicKey], cloud }
  const service = connectService(own.app, randomBytes(32), origin, () => Promise.resolve(), { access })
  await assert.rejects(service.act(other, { action: 'start' }), { code: 'forbidden' })
  const connect = async () => {
    const started = await service.act(owner, { action: 'start' })
    const url = started.view.attempt?.url
    assert.ok(url && url.startsWith(cloud + '/connect/'))
    assert.deepEqual(await exchange({ action: 'approve', id: url.slice(-36) }), { state: 'approved' })
    const { view, issue } = await service.act(owner, { action: 'collect' })
    assert.equal(issue, null)
    assert.ok(view.link && view.link.state === 'active' && view.link.contactAt)
    assert.ok(view.link.fundsUrl)
    const funds = new URL(view.link.fundsUrl)
    assert.equal(funds.origin, cloud)
    assert.match(funds.pathname, /^\/o\/[^/]+\/funds$/)
    assert.equal(funds.search, '?connect=' + view.link.id)
    assert.ok(!view.link.products.some((product) => extended.includes(product)))
    assert.deepEqual(await exchange({ action: 'origin', id: view.link.id }), { origin })
    const share = view.organizations.find((team) => team.id === own.fixture.org)
    assert.ok(share)
    if (share.limit !== 4000) {
      const result = await service.act(owner, {
        action: 'share',
        link: view.link.id,
        organizationId: share.id,
        cents: 4000,
        revision: share.revision,
      })
      assert.equal(result.issue, null)
    }
    return view.link
  }
  const link = await connect()
  const client = service.textClient
    ? await service.textClient(link.id)
    : (await separateClient(post, publicKey, exchange)).client
  assert.ok(client)
  const empty = await exchange<Wallet>({ action: 'wallet' })
  assert.deepEqual(empty, { balance: 0, reserved: 0, sales: 0, posts: 0 })
  assert.deepEqual(await client.open(await quote(client, 'organic', '0.0006')), {
    state: 'refused',
    reason: 'balance',
  })
  assert.deepEqual(await exchange({ action: 'wallet' }), empty)
  const gift = await exchange<Wallet>({ action: 'welcome' })
  assert.deepEqual(gift, { ...empty, balance: 500 })
  const refresh = async () => (await service.act(owner, { action: 'refresh' })).view.link
  assert.equal((await refresh())?.availableCents, 200)
  const funded = await exchange<Wallet>({ action: 'payment' })
  assert.equal(funded.balance, gift.balance + 10000)
  const available = (await refresh())?.availableCents
  assert.ok(available && available >= 10000)
  assert.equal(available, (await client.status()).availableCents)
  await offers(client, current)
  assert.deepEqual(await exchange({ action: 'wallet' }), funded)
  await purchases(client, exchange)
  const after = await exchange<Wallet>({ action: 'wallet' })
  if (!service.textClient) assert.equal(await client.leave(), 'changed')
  const ended = await service.act(owner, { action: 'end', link: link.id })
  assert.equal(ended.view.link?.state, 'ended')
  assert.equal((await client.status()).state, 'ended')
  assert.deepEqual(await client.open(await quote(client, 'organic', '0.0006')), {
    state: 'refused',
    reason: 'link',
  })
  const again = await connect()
  assert.equal(again.id, link.id)
  assert.equal(again.availableCents, available - (funded.balance - after.balance))
  assert.deepEqual(await exchange({ action: 'wallet' }), after)
  await protectedPurchase(post, publicKey, exchange)
}
