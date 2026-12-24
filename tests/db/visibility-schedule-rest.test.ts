// What a run holds for an answer without a receipt, sold under a written agreement. Outside the example
// installation the database checks that agreement again at every reservation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { storeDocument, visibilityService } from '@crawlfoundry/core'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { visibilityRuns } from '@crawlfoundry/database'
import { revokeAgreement } from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'

const signal = new AbortController().signal
const hour = 3_600_000
const Sent = z.tuple([z.object({ tag: z.string() })])

await test('a run holds money for a missing receipt', { timeout: 240_000 }, async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { app, cash, owner, a, epoch, agree, sell, wallet } = await agreedCloud(resources)
  await sell(true)
  const agreement = await agree()

  // Every run asks two providers. The overview answers, the response of the other one is lost.
  let lost = ''
  let found = false
  let purchases = 0
  let beforeLoss = () => Promise.resolve()
  let answered = Promise.withResolvers<void>()
  const answer = (tag: string) => ({
    id: 'one',
    status_code: 20000,
    data: { tag },
    cost: 0.004,
    result: [{ items: [{ type: 'ai_overview', text: 'GartenHaus bietet Hochbeete.' }] }],
  })
  // An answer that arrives more than two minutes after its question is not published. Before a test moves
  // the clock, the overview must be stored, or it would age while it is still on its way.
  async function overviewStored() {
    for (let n = 0; n < 200; n++) {
      const { rowCount } = await cash.query(
        "SELECT FROM data.visibility_run WHERE provider='google_ai_overview' AND finished_at IS NULL",
      )
      if (!rowCount) return
      await setTimeout(25)
    }
    assert.fail('the overview was not stored')
  }
  const reply = (task: object) => JSON.stringify({ status_code: 20000, tasks: [task] })
  const supplier = async (request: ProviderRequest) => {
    if (request.url.endsWith('/appendix/user_data')) return priceReply()
    if (request.url.endsWith('/id_list'))
      return reply({ status_code: 20000, result: found ? [{ id: 'one', tag: lost }] : [] })
    if (request.url.includes('/task_get/')) return reply(answer(lost))
    purchases++
    const [{ tag }] = Sent.parse(JSON.parse(request.body ?? ''))
    if (!request.url.includes('/ai_mode/')) {
      answered.resolve()
      return reply(answer(tag))
    }
    await answered.promise
    await overviewStored()
    lost = tag
    await beforeLoss()
    throw new Error('simulated dropped response')
  }
  const ai = visibilityService(app, {
    dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '1' },
    transports: { google_ai_overview: supplier, google_ai_mode: supplier },
  })

  async function tick(times = 1) {
    for (let n = 0; n < times; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
  }
  // Moves everything that has happened so far into the past.
  async function pass(hours: number) {
    const ms = hours * hour
    await cash.query(
      'UPDATE jobs.visibility_batch SET measured_at=measured_at-$1::bigint,rest_until=rest_until-$1::bigint',
      [ms],
    )
    await cash.query(
      'UPDATE data.visibility_run SET started_at=started_at-$1::bigint,sent_at=sent_at-$1::bigint',
      [ms],
    )
    await cash.query('UPDATE jobs.visibility_ask SET touched_at=touched_at-$1::bigint', [ms])
  }
  const newest = async () => {
    const run = (await ai.schedulePage(owner, a))?.runs[0]
    assert.ok(run)
    const { rows } = await cash.query<{ rest: string; until: number | null; sent: number }>(
      `SELECT b.rest_id AS rest,b.rest_until::float8 AS until,r.sent_at::float8 AS sent
       FROM jobs.visibility_batch b JOIN data.visibility_run r ON r.plan=b.id AND r.provider='google_ai_mode'
       WHERE b.id=$1`,
      [run.id],
    )
    assert.equal(rows.length, 1)
    return { ...run, ...rows[0]! }
  }
  const bookings = async (ref: string) =>
    (
      await cash.query<{ kind: string; cents: number }>(
        `SELECT e.kind,e.cents::int AS cents FROM billing.ledger_event r
         JOIN billing.ledger_event e ON e.id=r.id OR e.link=r.id
         WHERE r.kind='reserve' AND r.source='visibility' AND r.source_id=$1 ORDER BY e.kind`,
        [ref],
      )
    ).rows
  // Buys one run, sends both questions and settles the run.
  async function buy(text: string) {
    found = false
    answered = Promise.withResolvers<void>()
    const doc = await storeDocument(app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
    })
    const target = {
      action: 'run-batch' as const,
      prompts: [{ prompt: doc.id, version: doc.version }],
      providers: ['google_ai_overview' as const, 'google_ai_mode' as const],
    }
    const quote = (await ai.change(owner, a, { action: 'quote', target }, signal))?.quote
    assert.ok(quote)
    await ai.change(
      owner,
      a,
      {
        ...target,
        approval: quote.approval,
        profiles: quote.lines.map((line) => line.profile),
        maximumCents: quote.totalMaximumCents,
        priceVersion: quote.priceVersion,
        confirmed: true,
        request: quote.approval.request,
      },
      signal,
    )
    const sent = purchases
    await tick(3)
    assert.equal(purchases, sent + 2)
    const run = await newest()
    assert.equal(run.status, 'partial')
    // 0.004 USD with the markup of the Cloud, rounded up once for the run.
    assert.equal(run.costCents, 1)
    assert.deepEqual(await bookings(run.id), [
      { kind: 'capture', cents: 1 },
      { kind: 'reserve', cents: 3 },
      { kind: 'return', cents: 2 },
    ])
    return run
  }
  const start = async () => {
    const before = await wallet()
    assert.ok(before)
    assert.equal(before.reserved, 0)
    return before.balance
  }

  await suite.test('a receipt within the day is charged once and frees the rest', async () => {
    const balance = await start()
    const run = await buy('Wer baut Hochbeete?')
    assert.equal(run.restCents, 2)
    assert.equal(run.until, run.sent + 24 * hour)
    assert.deepEqual(await wallet(), { balance: balance - 1, reserved: 2 })
    found = true
    await pass(1)
    await tick(3)
    const after = await newest()
    assert.equal(after.status, 'completed')
    assert.equal(after.costCents, 2)
    assert.equal(after.restCents, null)
    assert.deepEqual(await bookings(run.rest), [
      { kind: 'capture', cents: 1 },
      { kind: 'reserve', cents: 2 },
      { kind: 'return', cents: 1 },
    ])
    assert.deepEqual(await wallet(), { balance: balance - 2, reserved: 0 })
  })

  await suite.test('the day starts when the question was sent, not when the run ended', async () => {
    const balance = await start()
    beforeLoss = () => pass(5)
    const run = await buy('Welche Hochbeete halten lange?')
    assert.equal(run.until, run.sent + 24 * hour)
    assert.ok(run.until < Date.now() + 19 * hour)
    await pass(18)
    await tick(2)
    assert.deepEqual(await wallet(), { balance: balance - 1, reserved: 2 })
    await pass(1)
    await tick(2)
    assert.deepEqual(await wallet(), { balance: balance - 1, reserved: 0 })
    assert.equal((await newest()).restCents, null)
    assert.deepEqual(await bookings(run.rest), [
      { kind: 'reserve', cents: 2 },
      { kind: 'return', cents: 2 },
    ])
  })

  await suite.test('a run settled more than a day later holds nothing', async () => {
    const balance = await start()
    beforeLoss = () => pass(25)
    const run = await buy('Was kostet ein Hochbeet?')
    assert.equal(run.restCents, null)
    assert.equal(run.until, null)
    assert.deepEqual(await bookings(run.rest), [])
    assert.deepEqual(await wallet(), { balance: balance - 1, reserved: 0 })
    // The late answer is still stored, but free.
    found = true
    await pass(1)
    await tick(3)
    const after = await newest()
    assert.equal(after.status, 'completed')
    assert.equal(after.costCents, 1)
    assert.deepEqual(await wallet(), { balance: balance - 1, reserved: 0 })
  })

  await suite.test('an agreement revoked during the run ends it without a rest', async () => {
    const balance = await start()
    beforeLoss = async () => {
      assert.equal(await revokeAgreement(cash, epoch, agreement), true)
    }
    const run = await buy('Welches Holz passt für Hochbeete?')
    assert.equal(run.restCents, null)
    assert.equal(run.until, null)
    assert.deepEqual(await bookings(run.rest), [])
    const settled = { balance: balance - 1, reserved: 0 }
    assert.deepEqual(await wallet(), settled)
    // Settling again finds nothing to do.
    assert.equal(await app.entry(visibilityRuns.settleBatch), null)
    await tick(2)
    assert.equal((await newest()).costCents, 1)
    assert.equal((await bookings(run.id)).length, 3)
    assert.deepEqual(await wallet(), settled)
  })
})
