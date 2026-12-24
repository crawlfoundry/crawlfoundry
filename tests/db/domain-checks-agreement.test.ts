// Outside the example installation: every kind of check is sold under its own product.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { revokeAgreement } from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'

type Query = ReturnType<typeof sql>
type Answer = { id: string; state: string; reason: string; blocked: string | null }
type Kind = 'links' | 'brand'
const value = (rows: { value: Answer }[]) => {
  assert.ok(rows[0])
  return rows[0].value
}

const untouched = { balance: 1000, reserved: 0 }
const denied = { code: '42501' }

async function seller(resources: AsyncDisposableStack) {
  const { app, worker, cash, owner, org, epoch, profile, agree, sell, wallet } =
    await agreedCloud(resources)
  const write = async (query: Query) =>
    value((await app.write(owner, (tx) => tx.execute<{ value: Answer }>(query))).rows)
  const work = async (query: Query) =>
    value((await worker.process((tx) => tx.execute<{ value: Answer }>(query))).rows)
  // 0.06 USD × 1 × 1.5 = 9 cents.
  const quote = (kind: Kind) => {
    const input = {
      kind,
      domain: 'fremd.example',
      market: kind === 'links' ? 'global' : 'DE|de',
      simulated: false,
      scope:
        kind === 'links'
          ? { modules: [{ module: 'links', rows: 1000 }] }
          : { brand: 'Fremd', modules: [{ module: 'brandKnown' }] },
    }
    const offer = {
      payer: 'wallet',
      channel: 'cloud',
      scope: profile,
      priceVersion: 2,
      eurPerUsd: '1',
      externalUsd: '0.06',
      maximumCents: 9,
      expiresAt: Date.now() + 600000,
    }
    return write(
      sql`SELECT jobs.quote_check(${org},${JSON.stringify(input)}::jsonb,${JSON.stringify(offer)}::jsonb) AS value`,
    )
  }
  const accept = (id: string) =>
    write(sql`SELECT jobs.accept_check(${org},${id},9,2,${profile}) AS value`)
  const send = (id: string, module: string) =>
    work(sql`SELECT jobs.send_check(${id},${module},1,0.06) AS value`)
  const refused = async (kind: Kind, reason: string) => {
    const q = await quote(kind)
    assert.equal(q.blocked, reason)
    assert.deepEqual(await accept(q.id), { state: 'blocked', reason })
  }
  // The booking itself, as if a caller had checked nothing. Everything is taken back.
  const book = async (id: string, source: 'market' | 'visibility', other = false) => {
    await cash.query('BEGIN')
    try {
      if (other)
        await cash.query('UPDATE jobs.check_order SET organization_id=$2 WHERE id=$1', [
          id,
          randomUUID(),
        ])
      const { rows } = await cash.query<{ state: string }>(
        'SELECT billing.purchase_reserve($1,$2,$3,$4,9,2,$5) AS state',
        [org, source, id, owner.subject, Date.now()],
      )
      return rows[0]?.state
    } finally {
      await cash.query('ROLLBACK')
    }
  }
  return {
    cash,
    epoch,
    agree,
    sell,
    wallet,
    work,
    quote,
    accept,
    send,
    refused,
    book,
  }
}

await test('an agreement for one product never opens another one', async () => {
  await using resources = new AsyncDisposableStack()
  const { cash, epoch, agree, sell, wallet, work, quote, accept, send, refused, book } =
    await seller(resources)

  await refused('links', 'closed')
  await sell(true)
  await refused('links', 'agreement')
  // Overviews are booked under the same source as links, yet they are another product.
  await agree({ products: ['domainSnapshot', 'visibility'] })
  await refused('links', 'agreement')
  await assert.rejects(book((await quote('links')).id, 'market'), denied)
  assert.deepEqual(await wallet(), untouched)
  const brand = await quote('brand')
  assert.equal(brand.blocked, null)
  assert.equal((await accept(brand.id)).state, 'ok')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 9 })

  const links = await agree({ products: ['marketLinks'] })
  const bought = await quote('links')
  assert.equal(bought.blocked, null)
  assert.equal((await accept(bought.id)).state, 'ok')
  // Withdrawn between the purchase and the request: nothing leaves, everything returns.
  assert.equal(await revokeAgreement(cash, epoch, links), true)
  assert.equal((await send(bought.id, 'links')).state, 'blocked')
  assert.equal(await work(sql`SELECT jobs.settle_check(${bought.id},'failed','blocked') AS value`), 0)
  await refused('links', 'revoked')
  // The other product is still for sale.
  assert.equal((await send(brand.id, 'brandKnown')).state, 'send')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 9 })
  const calls = await cash.query('SELECT module FROM jobs.check_call')
  assert.deepEqual(calls.rows, [{ module: 'brandKnown' }])
})

await test('the booking refuses a check without its agreement or of another organization', async () => {
  await using resources = new AsyncDisposableStack()
  const { quote, refused, book, agree, sell, wallet } = await seller(resources)
  await sell(true)
  await agree({ products: ['marketLinks'] })
  // Links are for sale, an AI check is not.
  await refused('brand', 'agreement')
  const links = await quote('links')
  const brand = await quote('brand')
  assert.equal(links.blocked, null)
  assert.equal(await book(links.id, 'market'), 'ok')
  await assert.rejects(book(brand.id, 'visibility'), denied)
  await agree({ products: ['visibility'] })
  assert.equal(await book(brand.id, 'visibility'), 'ok')
  // Both products are for sale now. What is left to refuse is the order itself.
  await assert.rejects(book(links.id, 'market', true), denied)
  await assert.rejects(book(brand.id, 'visibility', true), denied)
  // An order is only known under the source it is booked with.
  await assert.rejects(book(links.id, 'visibility'), denied)
  await assert.rejects(book(brand.id, 'market'), denied)
  assert.deepEqual(await wallet(), untouched)
})
