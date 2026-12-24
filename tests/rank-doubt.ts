// Rankings that vanish on purpose, bought and measured through the real order path.
import assert from 'node:assert/strict'
import { Detail, type KeywordId } from '@crawlfoundry/contracts/keywords'
import { KeywordDelivery, type RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { ok } from './features.ts'
import { exampleRates, orderFixture } from './keyword-orders.ts'
import { clock, rankings } from './keyword-supplier.ts'
import { refusing } from './ranking-gap.ts'

// hidden: the owner of this place cannot be read.
// refuse: the supplier turns down keywords with this word, unbilled.
type Answer = {
  position: number | null
  hits?: number
  hidden?: number
  spell?: unknown
  refuse?: string
}
type Raw = {
  cost: number
  tasks: { cost: number; data: { keyword: string }; result: Record<string, unknown>[] | null }[]
}

// A supplier that lets positions vanish on purpose. Each measurement is a little
// newer than the one before, all within the minute an order accepts.
export function scripted() {
  const base = rankings()
  let answer: Answer | 'lost' = { position: null }
  let seconds = 55
  const simulate = async (request: ProviderRequest) => {
    if (request.method === 'GET' && answer === 'lost') throw new Error('lost')
    const { refuse } = answer === 'lost' ? {} : answer
    if (request.method === 'POST' && refuse) return refusing(refuse, base.simulate)(request)
    const reply = JSON.parse(await base.simulate(request)) as Raw
    if (request.method !== 'GET' || answer === 'lost') return JSON.stringify(reply)
    const { position, hits, hidden, spell } = answer
    const result = reply.tasks[0]?.result?.[0]
    assert.ok(result)
    const listed = hits ?? (result.items as unknown[]).length
    result.items = Array.from({ length: listed }, (_, i) => ({
      type: 'organic',
      page: Math.floor(i / 10) + 1,
      rank_group: i + 1,
      rank_absolute: i + 1,
      url:
        i + 1 === position
          ? 'https://shop.garten.example/shop'
          : i + 1 === hidden
            ? 'https://www.google.com/url?q=x'
            : 'https://other.example/' + String(i + 1),
    }))
    Object.assign(result, {
      items_count: listed,
      pages_count: Math.ceil(listed / 10),
      datetime: clock(-1000 * seconds),
      ...(spell !== undefined && { spell }),
    })
    return JSON.stringify(reply)
  }
  return {
    calls: base.calls,
    simulate,
    next(value: Answer | 'lost') {
      answer = value
      seconds -= 5
    },
  }
}

export async function doubtSuite(rates = exampleRates()) {
  const t = await orderFixture(rates)
  const { db, site, user, offer, order } = t
  const { a, org } = site.fixture
  const source = scripted()
  const worker = await t.worker()
  const send = (id: string, card = rates) =>
    processKeywordOrder(
      worker,
      KeywordDelivery.parse({ v: 1, id, workspaceId: a, organizationId: org }),
      { rates: card, simulate: source.simulate },
    )
  // Sends an order, reads its result and settles it. A sent order is only read.
  const run = async (id: string, card = rates) => {
    await send(id, card)
    await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1 AND settled_at IS NULL', [
      id,
    ])
    return send(id, card)
  }
  const current = async (ids: KeywordId[]) =>
    Promise.all(
      ids.map(async (id) => ({
        id,
        version: (
          await db.query<{ version: number }>('SELECT version FROM data.keyword WHERE id=$1', [id])
        ).rows[0]!.version,
      })),
    )
  const measure = async (ids: KeywordId[], answer: Answer, depth: RankDepth = 10) => {
    source.next(answer)
    const quote = await offer(await current(ids), { kind: 'tracking', depth, fresh: true })
    assert.equal((await order(quote)).status, 202)
    const state = await run(quote.id)
    return { quote, state }
  }
  const second = async (first: string) =>
    (await db.query<{ id: string }>('SELECT id FROM jobs.keyword_order WHERE verifies=$1', [first])).rows
  const doubts = async (id: KeywordId) =>
    (
      await db.query<{ state: string; before_position: number }>(
        'SELECT state,before_position FROM data.rank_doubt WHERE keyword_id=$1 ORDER BY observed_at',
        [id],
      )
    ).rows.map((d) => [d.state, d.before_position])
  const readings = async (id: KeywordId) =>
    (
      await db.query<{ position: number | null }>(
        "SELECT position FROM data.keyword_reading WHERE keyword_id=$1 AND kind='serp' ORDER BY observed_at",
        [id],
      )
    ).rows.map((r) => r.position)
  // Only the rule, on the terms of a stored order at 01:00 UTC of a coming day. Nothing
  // is purchased. The test rolls its transaction back.
  const start = Math.ceil(Date.now() / 86400000) * 86400000
  const decide = async (
    order: string,
    id: KeywordId,
    day: number,
    { hits, ...value }: { hits: number } & Record<string, unknown>,
  ) => {
    const list = Array.from({ length: hits }, (_, i) => ({
      organic: i + 1,
      absolute: i + 1,
      url: 'https://other.example/' + String(i + 1),
      title: null,
    }))
    const { rows } = await db.query<{ held: boolean }>(
      `SELECT jobs.withhold_ranking(jsonb_populate_record(j,jsonb_build_object('id',gen_random_uuid())),
         $2,$3,$4,NULL,true,$3) AS held FROM jobs.keyword_order j WHERE j.id=$1`,
      [order, id, start + day * 86400000 + 3600000, { depth: hits, results: list, ...value }],
    )
    return rows[0]?.held
  }
  const detail = async (id: KeywordId) => Detail.parse(await ok(await user.call('keywords/' + id)))
  const wallet = async () =>
    (
      await db.query<{ balance: number; reserved: number; charged: number }>(
        `SELECT w.balance::integer,w.reserved::integer,
           (SELECT coalesce(sum(charged),0)::integer FROM jobs.keyword_order) AS charged
         FROM billing.wallet w WHERE organization_id=$1`,
        [org],
      )
    ).rows[0]!
  return { ...t, source, send, run, measure, second, doubts, readings, decide, detail, wallet }
}
