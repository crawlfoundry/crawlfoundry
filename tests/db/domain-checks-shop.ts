// The purchase of a check step by step, as the app, the worker and the test play it.
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { organizations, type Principal } from '@crawlfoundry/database'
import { domainCheckService } from '@crawlfoundry/core/domain-checks'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { simulateChecks } from '../../packages/core/src/providers/check-simulator.ts'
import { setup } from '../setup.ts'

type Query = ReturnType<typeof sql>
// Every function of the purchase answers with one of these. A wrong field is undefined.
type Answer = {
  id: string
  number: number
  state: string
  maximumCents: number
  blocked: string | null
  affordable: boolean
  availableCents: number | null
  mayBuy: boolean
  total: number
  rows: number
  items: { number: number }[]
}
export type Place = { site: string; domain: string }
type Row = {
  n: number
  state: string
  site: string
  domain: string
  reserved: number
  consumed: number
}
export const first = (rows: Row[]) => {
  assert.ok(rows[0])
  return rows[0]
}
const value = (rows: { value: Answer }[]) => {
  assert.ok(rows[0])
  return rows[0].value
}
export async function shop(resources: AsyncDisposableStack) {
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { owner, org } = t.fixture
  const app = async (who: Principal, query: Query) =>
    value((await t.app.write(who, (tx) => tx.execute<{ value: Answer }>(query))).rows)
  const run = async (query: Query) =>
    value((await worker.process((tx) => tx.execute<{ value: Answer }>(query))).rows)
  const admin = async (text: string, values: unknown[] = []) =>
    (await t.admin.query<Row>(text, values)).rows
  const day = new Date().toISOString().slice(0, 10)
  // 3 requests with 1,000 links each: 0.18 USD × 0.92 × 1.5 = 24.84 cents, rounded up.
  const input = (extra = {}) => ({
    kind: 'links',
    domain: 'fremd.example',
    market: 'global',
    simulated: true,
    scope: { modules: [{ module: 'links', rows: 3000 }] },
    ...extra,
  })
  const offer = (extra = {}) => ({
    payer: 'wallet',
    channel: 'cloud',
    scope: 'a'.repeat(64),
    priceVersion: 1,
    eurPerUsd: '0.92',
    externalUsd: '0.18',
    maximumCents: 25,
    expiresAt: Date.now() + 600000,
    ...extra,
  })
  const quote = (who: Principal = owner, ask = input(), price = offer(), team: string = org) =>
    app(
      who,
      sql`SELECT jobs.quote_check(${team},${JSON.stringify(ask)}::jsonb,${JSON.stringify(price)}::jsonb) AS value`,
    )
  const accept = (
    id: string,
    who: Principal = owner,
    cents = 25,
    version = 1,
    team: string = org,
    account: string | null = offer().scope,
  ) => app(who, sql`SELECT jobs.accept_check(${team},${id},${cents},${version},${account}) AS value`)
  const send = (id: string, step: number, usd = '0.06', module = 'links') =>
    run(sql`SELECT jobs.send_check(${id},${module},${step},${usd}::numeric) AS value`)
  const receive = (
    call: string,
    usd = '0.06',
    page: object | null = {
      body: { domain: 'fremd.example', date: day },
      rows: 1000,
      total: 48200,
      cursor: 'weiter',
    },
  ) =>
    run(
      sql`SELECT jobs.receive_check(${call},${usd}::numeric,'t',${page && JSON.stringify(page)}::jsonb) AS value`,
    )
  const settle = (id: string, outcome = 'complete', why: string | null = null) =>
    run(sql`SELECT jobs.settle_check(${id},${outcome},${why}) AS value`)
  const wallet = async () =>
    (await admin('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org]))[0]
  const state = async (n: number) =>
    (
      await admin('SELECT state FROM data.domain_check WHERE organization_id=$1 AND number=$2', [org, n])
    )[0]?.state
  return { t, app, run, admin, day, input, offer, quote, accept, send, receive, settle, wallet, state }
}

// The real signed relay with a played supplier. One order can have many requests.
export async function connectShop(
  resources: AsyncDisposableStack,
  visibility = true,
  claudeCost?: number,
) {
  const paths: string[] = []
  const { linkedInstallation } = await import('./connect-linked-fixture.ts')
  const play = simulateChecks()
  const t = await linkedInstallation(
    resources,
    visibility ? ['marketLinks', 'visibility'] : ['marketLinks'],
    async (request) => {
      if (request.method === 'POST') paths.push(request.url)
      const raw = await play(request)
      if (claudeCost !== undefined && request.url.endsWith('/claude/llm_responses/live')) {
        const answer = JSON.parse(raw) as { cost: number; tasks: [{ cost: number }] }
        answer.cost = claudeCost
        answer.tasks[0].cost = claudeCost
        return JSON.stringify(answer)
      }
      if (!request.url.endsWith('/appendix/user_data')) return raw
      const reply = JSON.parse(raw) as { tasks: [{ result: [{ price: Record<string, unknown> }] }] }
      const rate = (cost: number) => ({ priority_normal: [{ cost_type: 'per_request', cost }] })
      const scraper = { llm_scraper: { live: { advanced: rate(0.004) } } }
      const { price } = reply.tasks[0].result[0]
      price.ai_optimization = {
        chat_gpt: { ...scraper, llm_responses: { live: rate(0.002) } },
        claude: { llm_responses: { live: rate(0.005) } },
        perplexity: { llm_responses: { live: rate(0.001) } },
        gemini: scraper,
        llm_mentions: {
          search_mentions: {
            live: {
              priority_normal: [
                { cost_type: 'per_request', cost: 0.1 },
                { cost_type: 'per_result', cost: 0.001 },
              ],
            },
          },
        },
      }
      price.content_analysis = { summary: { live: rate(0.03) } }
      return JSON.stringify(reply)
    },
  )
  const { own, hub, team, worker } = t
  const { owner } = own.fixture
  const info = await own.app.read(owner, (tx) => organizations.info(tx, team))
  assert.ok(owner.kind === 'session' && info)
  const actor = { ...owner, expectedAccess: info.accessRevision }
  const checks = domainCheckService(own.app, hub.checkAccount)
  const quoteCheck = async (prompt = false) => {
    const offer = await checks.quote(
      actor,
      team,
      prompt
        ? {
            check: {
              kind: 'prompt',
              question: 'Welche Blumen blühen im Mai?',
              domain: null,
              brand: null,
              engines: ['chatgpt', 'gemini'],
            },
            place: { market: 'DE', language: 'de' },
          }
        : {
            check: {
              kind: 'links',
              domain: 'fremd.example',
              modules: [
                { module: 'linkTotals', rows: 1 },
                { module: 'anchors', rows: 1000 },
              ],
            },
          },
    )
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    assert.equal(maximumCents, offer.cents)
    assert.equal(offer.payer, 'connect')
    assert.equal(offer.markupPercent, 40)
    assert.ok(offer.quote.availableCents !== null && offer.quote.availableCents >= maximumCents)
    return { id, maximumCents, priceVersion }
  }
  const runCheck = () => checkRunner(worker, () => hub.checkAccount(), new AbortController().signal)()
  const buyCheck = async (price: Awaited<ReturnType<typeof quoteCheck>>) => {
    const { number } = await checks.buy(actor, team, price)
    assert.ok(number)
    return { number }
  }
  const entry = (number: number) => checks.entry(actor, team, { number, site: null })
  return { ...t, paths, checks, actor, quoteCheck, buyCheck, runCheck, entry }
}
