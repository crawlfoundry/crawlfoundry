// Every kind of purchase a program knows, against the same budget and the same rights: figures,
// result pages, evaluations, lists of domains and checks of any domain.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, digest, trashService } from '@crawlfoundry/core'
import { everyRight, without, type Program } from '../agent.ts'
import { evaluationShop, place, refused } from '../evaluations.ts'

type World = Awaited<ReturnType<typeof evaluationShop>>
type Way = { area: AgentArea; path: string; body: (n: number) => object | Promise<object> }
const ways = (t: World): Record<string, Way> => {
  const evaluated = (kind: Parameters<World['wish']>[0]) => (n: number) => t.wish(kind, n)
  return {
    figures: {
      ...{ area: 'keywords', path: '/keywords/data/preview' },
      body: async (n) => ({ keywordIds: await t.add([`zahl ${n}`]) }),
    },
    pages: {
      ...{ area: 'research', path: '/serp-lookups/preview' },
      body: (n) => ({ ...place, phrases: [`seite ${n}`] }),
    },
    history: {
      ...{ area: 'research', path: '/serp-history/preview' },
      body: (n) => ({ ...place, phrases: [`verlauf ${n}`] }),
    },
    trends: { area: 'research', path: '/search-trends/preview', body: evaluated('trends') },
    bulk: { area: 'domains', path: '/bulk-checks/preview', body: evaluated('check') },
    profiles: { area: 'local', path: '/local/profiles/preview', body: evaluated('profiles') },
    reviews: { area: 'local', path: '/local/reviews/preview', body: evaluated('reviews') },
    rivals: {
      ...{ area: 'competitors', path: '/competitors/previews' },
      body: (n) => ({ domains: [`rivale${n}.example`], parts: ['keyword_gap'], rows: 100 }),
    },
    lists: {
      ...{ area: 'domains', path: '/domains/liste.example/previews' },
      body: (n) => ({ parts: ['keywords'], rows: 100 + n, fresh: false }),
    },
    links: {
      ...{ area: 'backlinks', path: '/backlinks/previews' },
      body: (n) => ({ domain: `liste${n}.example`, parts: ['linking_domains'], rows: 100 }),
    },
    check: {
      ...{ area: 'backlinks', path: '/domain-checks/previews' },
      body: (n) => ({ domain: `fremd${n}.example`, parts: ['link_figures'], rows: 100 }),
    },
  }
}
const reserved = async (t: World) => (await t.wallet())?.reserved ?? assert.fail()
async function price(t: World, program: Program, { path, body }: Way, n: number) {
  const reply = await t.send(program, path, await body(n))
  assert.equal(reply.status, 200, `${path} ${reply.text}`)
  return PurchasePreview.parse(reply.body.data)
}

await test('one budget holds for all kinds of purchases at the same moment', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('api')
  const kinds = Object.entries(ways(t))
  const known = []
  for (const [, way] of kinds) known.push((await price(t, program, way, 0)).maximumCents)
  // Enough for the dearest one alone, so each is ready and all together are not.
  const limit = Math.max(...known) + 1
  assert.ok(known.reduce((sum, cents) => sum + cents, 0) > 2 * limit, known.join())
  await t.agree(program, { perPurchaseCents: limit, perPeriodCents: limit, totalCents: limit })
  const offers = []
  for (const [name, way] of kinds) offers.push({ name, ...(await price(t, program, way, 1)) })
  assert.deepEqual(
    offers.filter(({ state }) => state !== 'ready').map(({ name }) => name),
    [],
  )
  const answers = await Promise.all(
    offers.map(({ previewId }) => t.send(program, '/purchases', { previewId })),
  )
  const bought = answers.map(({ body }) => Purchase.safeParse(body.data).data?.state === 'accepted')
  const spent = offers.reduce((sum, { maximumCents }, n) => sum + (bought[n] ? maximumCents : 0), 0)
  assert.ok(bought.includes(true))
  assert.ok(spent <= limit, `${spent} of ${limit}`)
  assert.equal(await reserved(t), spent)
  // Nobody presses again until it fits: what was refused stays refused.
  for (const [n, { previewId }] of offers.entries())
    if (!bought[n]) await t.send(program, '/purchases', { previewId })
  assert.ok((await reserved(t)) <= limit)
})

await test('two previews of the same thing buy it once, whatever it is', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('api')
  const other = await t.server.connect('api')
  await t.agree(program)
  await t.agree(other)
  for (const [name, way] of Object.entries(ways(t)))
    await suite.test(name, async () => {
      const wish = await way.body(1)
      const same = { ...way, body: () => wish }
      const before = await reserved(t)
      // The second connection of the website is no way around it.
      const offers = []
      for (const who of [program, program, other])
        offers.push({ who, ...(await price(t, who, same, 1)) })
      const answers = await Promise.all(
        offers.map(({ who, previewId }) => t.send(who, '/purchases', { previewId })),
      )
      assert.deepEqual(
        answers.map(({ status }) => status).toSorted((a, b) => a - b),
        [202, 409, 409],
        answers.map(({ text }) => text).join('\n'),
      )
      assert.equal(await reserved(t), before + (offers[0]?.maximumCents ?? 0))
    })
})

await test('no kind of purchase outlives the right to buy in its area', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { owner, org } = t.fixture
  const program = await t.server.connect('api')
  const other = await t.server.connect('api')
  await t.agree(program)
  await t.agree(other)
  const change = (rights: ConnectionRights) =>
    agentConnections.changeConnection(t.app, owner, org, program.connection.id, { rights })
  for (const [name, way] of Object.entries(ways(t)))
    await suite.test(name, async () => {
      const { previewId, state } = await price(t, program, way, 2)
      assert.equal(state, 'ready')
      const before = await reserved(t)
      const buy = (by: Program) => t.send(by, '/purchases', { previewId })
      // The number of an offer is no key: it belongs to the connection that asked.
      assert.deepEqual(refused(await buy(other)), [404, 'not_found'])
      await change(without(way.area, 'buy'))
      const { status, text } = await buy(program)
      assert.ok(status >= 400, text)
      assert.ok((await t.send(program, way.path, await way.body(3))).status >= 400)
      assert.equal(await reserved(t), before)
      await change(everyRight)
    })
})

await test('the number of a check of another customer opens nothing', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { a, b, org, customerB } = t.fixture
  const theirs = await t.server.connect('api', { customer: customerB, sites: [b] })
  const ours = await t.server.connect('api')
  await t.agree(theirs)
  const wish = { domain: 'geheim.example', parts: ['link_figures'], rows: 100 }
  const path = '/domain-checks/previews'
  const offer = PurchasePreview.parse((await t.send(theirs, path, wish, b)).body.data)
  const bought = await t.send(theirs, '/purchases', { previewId: offer.previewId }, b)
  assert.equal(Purchase.parse(bought.body.data).state, 'accepted')
  const asked = await t.send(ours, path, { ...wish, check: 1 }, a)
  assert.deepEqual(refused(asked), [404, 'not_found'], asked.text)
  // Nor does the answer to the plain question say that somebody else is asking right now.
  const plain = PurchasePreview.parse((await t.send(ours, path, wish, a)).body.data)
  assert.deepEqual([plain.running, plain.reused.count], [[], 0])

  // Its numbers are counted for the whole organization and easy to guess, also in the trash.
  const item = { kind: 'backlinks.check', ids: ['1'] }
  const first = async (by: Program, way: string, site: string) => {
    const { status, body, text } = await t.send(by, way, item, site)
    assert.equal(status, 200, text)
    return (body.data as { items: { result: string }[] }).items[0]?.result
  }
  assert.equal(await first(ours, '/trash', a), 'failed')
  await t.admin.query(
    "UPDATE data.domain_check SET state='failed',reason='stopped',finished_at=created_at",
  )
  assert.equal(await first(ours, '/trash', a), 'failed')
  assert.equal(await first(theirs, '/trash', b), 'deleted')
  assert.equal(await first(ours, '/trash/restore', a), 'failed')
  const seen = ({ token, channel, address }: Program) =>
    trashService(t.app)
      .organization.list(
        {
          ...{ kind: channel, digest: digest(token), client: '', resource: t.server.origin + address },
          ...{ area: 'backlinks', right: 'write' },
        },
        org,
        { limit: 10 },
      )
      .then(({ items }) => items.map(({ label }) => label.split(',')[0]))
  assert.deepEqual([await seen(ours), await seen(theirs)], [[], ['geheim.example']])
  assert.equal(await first(theirs, '/trash/restore', b), 'restored')
})
