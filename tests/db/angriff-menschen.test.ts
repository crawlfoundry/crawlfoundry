// People buy the same market data in the app that programs buy through a budget. Two prices for
// one thing, whoever asked for them, are one purchase.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  BuyEvaluation,
  type AskEvaluation,
  type EvaluationKind,
} from '@crawlfoundry/contracts/evaluations'
import { evaluationService } from '@crawlfoundry/core/evaluations'
import { resultOrders } from '@crawlfoundry/core/result-pages'
import { evaluationShop, place, refused, type Evaluation } from '../evaluations.ts'
import { signIn } from './route-access-fixture.ts'

type World = Awaited<ReturnType<typeof evaluationShop>>
type Price = { id: string; maximumCents: number; priceVersion: number }
const Consent = BuyEvaluation.omit({ kind: true })
type Consent = Omit<BuyEvaluation, 'kind'>
type Way = {
  // What a person asks for in the app, with the price that they saw.
  ask: (n: number) => Promise<{ offer: Consent; buy: () => Promise<{ id: string }> }>
  // The same request of a program.
  path: string
  body: (n: number) => object
}
const consent = (offer: Price | null): Consent => {
  assert.ok(offer)
  const { id, maximumCents, priceVersion } = offer
  return Consent.parse({ id, maximumCents, priceVersion, confirmed: true })
}
function ways(t: World): Record<string, Way> {
  const { owner, a: site } = t.fixture
  const evaluations = evaluationService(t.app, t.research)
  const results = resultOrders(t.app, t.research)
  const evaluated = (kind: EvaluationKind, name: Evaluation, path: string): Way => ({
    async ask(n) {
      const wish = { kind, ...t.wish(name, n) } as AskEvaluation
      const offer = consent((await evaluations.quote(owner, site, wish)).offer)
      return { offer, buy: () => evaluations.buy(owner, site, randomUUID(), { kind, ...offer }) }
    },
    path,
    body: (n) => t.wish(name, n),
  })
  const looked = (kind: 'serps' | 'serp_history', path: string): Way => ({
    async ask(n) {
      const phrases = [`seite ${n}`]
      const page = { device: 'desktop', location: null, depth: 10 } as const
      const wish =
        kind === 'serps'
          ? { kind, ...place, ...page, phrases, fresh: false }
          : { kind, ...place, phrases, fresh: false }
      const offer = consent((await results.quote(owner, site, wish)).offer)
      return { offer, buy: () => results.confirm(owner, site, randomUUID(), { kind, ...offer }) }
    },
    path,
    body: (n) => ({ ...place, phrases: [`seite ${n}`] }),
  })
  return {
    pages: looked('serps', '/serp-lookups/preview'),
    history: looked('serp_history', '/serp-history/preview'),
    trends: evaluated('research.trends', 'trends', '/search-trends/preview'),
    bulk: evaluated('domains.check', 'check', '/bulk-checks/preview'),
    profiles: evaluated('local.profiles', 'profiles', '/local/profiles/preview'),
    reviews: evaluated('local.reviews', 'reviews', '/local/reviews/preview'),
  }
}
const reserved = async (t: World) => (await t.wallet())?.reserved ?? assert.fail()
// Prices are limited to a few each minute, which is not what this is about.
const nextMinute = (t: World) => t.admin.query("DELETE FROM data.discovery_usage WHERE purpose='quote'")
const outcome = (settled: PromiseSettledResult<unknown>[]) =>
  settled
    .map((one) => (one.status === 'fulfilled' ? 'bought' : (one.reason as { code?: string }).code))
    .toSorted()

await test('two windows with a price for the same thing buy it once', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  for (const [name, { ask }] of Object.entries(ways(t)))
    await suite.test(name, async () => {
      await nextMinute(t)
      const before = await reserved(t)
      const [first, second, third] = [await ask(1), await ask(1), await ask(1)]
      assert.deepEqual(outcome(await Promise.allSettled([first.buy(), second.buy()])), [
        'bought',
        'conflict',
      ])
      assert.equal(await reserved(t), before + first.offer.maximumCents)
      // What is there by now is no reason to buy it at the old price either.
      await t.drain()
      await assert.rejects(third.buy(), { code: 'conflict' })
      // Something else is still for sale.
      await (await ask(2)).buy()
    })
})

await test('a person and a program buy the same thing once', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('api')
  await t.agree(program)
  for (const [name, { ask, path, body }] of Object.entries(ways(t)))
    await suite.test(name, async () => {
      await nextMinute(t)
      const offered = async (n: number) => {
        const { status, body: found, text } = await t.send(program, path, body(n))
        assert.equal(status, 200, text)
        return (found.data as { previewId: string }).previewId
      }
      const buy = (previewId: string) => t.send(program, '/purchases', { previewId })
      const before = await reserved(t)
      const [late, later] = [await offered(1), await offered(1)]
      const person = await ask(1)
      await person.buy()
      assert.deepEqual(refused(await buy(late)), [409, 'conflict'])
      assert.equal(await reserved(t), before + person.offer.maximumCents)
      await t.drain()
      assert.deepEqual(refused(await buy(later)), [409, 'conflict'])
      // And the other way round.
      const slow = await ask(2)
      assert.equal((await buy(await offered(2))).status, 202)
      await assert.rejects(slow.buy(), { code: 'conflict' })
    })
})

await test('a part of it is not bought twice either', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { owner, a: site } = t.fixture
  const service = evaluationService(t.app, t.research)
  const ask = (phrases: string[]) =>
    service.quote(owner, site, { kind: 'research.trends', ...place, phrases })
  const buy = async ({ offer }: Awaited<ReturnType<typeof ask>>) =>
    service.buy(owner, site, randomUUID(), { kind: 'research.trends', ...consent(offer) })
  const [one, both, other] = [await ask(['hecke']), await ask(['hecke', 'beet']), await ask(['zaun'])]
  await buy(one)
  await assert.rejects(buy(both), { code: 'conflict' })
  await buy(other)
  // A new price names only what is missing.
  const rest = await ask(['hecke', 'beet'])
  assert.deepEqual([rest.running, rest.offer?.lines[0]?.quantity], [1, 1])
  await buy(rest)
})

await test('whoever only reads a website learns nothing of its costs', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { owner, a: site } = t.fixture
  const results = resultOrders(t.app, t.research)
  const { reader } = await signIn(t)
  const { id } = await (await ways(t).pages!.ask(1)).buy()
  await t.drain()
  assert.ok((await results.order(owner, site, id)).chargedCents)
  assert.equal((await results.order(reader, site, id)).chargedCents, null)
  await assert.rejects(
    results.quote(reader, site, {
      ...{ kind: 'serp_history', ...place, phrases: ['neu'], fresh: false },
    }),
    { code: 'forbidden' },
  )
})
