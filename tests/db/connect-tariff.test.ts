import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { ConnectEnvelope, Consent, MetricsRequest } from '@crawlfoundry/contracts/connect'
import { connectAction } from '@crawlfoundry/core'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import type { Transport } from '@crawlfoundry/core/providers'
import { simulatedSupplier } from '../cloud-metrics.ts'
import { fund, installation, profile } from '../connect-installation.ts'
import { connectSettings } from '../connect-profile.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { metrics, posted } from '../keyword-supplier.ts'

await test('signed Connect pricing survives lost replies, partial results, late settlement and rotation', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await installation(resources, 'connect-cloud')
  const {
    db,
    sql,
    epoch,
    fixture: { org, a, owner },
  } = cloud
  await sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { relay, client } = connectSettings(org)
  const team = OrganizationId.parse(client.organizationId)
  const period = {
    organization: org,
    workspace: a,
    fromMs: Date.now() - 60000,
    untilMs: Date.now() + 60000,
  }
  let posts = 0
  let lookups = 0
  let listed = false
  const delayed = simulatedSupplier([], () => assert.fail())
  const supplier: Transport = (request) => {
    if (request.url.endsWith('/user_data')) return Promise.resolve(priceReply())
    if (request.url.endsWith('/id_list')) {
      lookups++
      return listed ? delayed(request) : Promise.reject(new Error('No receipt yet'))
    }
    posts++
    const first = posted(request)[0]?.keywords?.[0]
    if (first === 'verlust') return delayed(request)
    return Promise.resolve(
      metrics(request, first === 'over' ? { cost: 0.01213 } : { cost: 0.01224, omit: 1 }),
    )
  }
  async function pair(eurPerUsd: string) {
    const server = profile({ ...relay, epoch, eurPerUsd }, supplier)
    assert.equal(server.side, 'cloud')
    let dropped = false
    const peer = profile({ ...client, eurPerUsd }, async (request) => {
      const envelope = ConnectEnvelope.parse(JSON.parse(request.body ?? ''))
      const reply = await server.relay(db, envelope, request.headers?.authorization ?? '')
      if (!dropped) {
        dropped = true
        throw new Error('Lost redemption reply')
      }
      return JSON.stringify(reply)
    })
    assert.equal(peer.side, 'local')
    const terms = Consent.parse({ ...peer.challenge(team), dailyLimit: 100 })
    await connectAction(db, cloud.admin, org, server, { action: 'approve', terms, confirmed: true })
    await assert.rejects(peer.activate(terms, team), { code: 'unavailable' })
    assert.deepEqual(await peer.activate(terms, team), terms)
    const send = async (phrases: string[], maximumCents: number) => {
      const request = MetricsRequest.parse({
        action: 'metrics',
        operation: randomUUID(),
        priceVersion: terms.priceVersion,
        market: 'DE',
        language: 'de',
        phrases,
        maximumCents,
      })
      const sale = await peer.send(request)
      assert.ok(sale.kind === 'settled')
      return sale.receipt
    }
    const check = async (
      items: { externalId: string; amountUsd: string }[],
      totalUsd: string,
      baseFeeUsd = '0.012',
    ) => {
      const scope = { ...period, grant: peer.id }
      return compareInvoice(
        Invoice.parse({
          ...scope,
          currency: 'USD',
          totalUsd,
          items: items.map((item) => ({ provider: 'dataforseo', baseFeeUsd, ...item })),
        }),
        await cloud.call({ action: 'check-invoice', email: 'owner@demo.example', ...scope }),
      )
    }
    return { peer, send, check }
  }

  const original = await pair('1')
  await fund(sql, cloud, original.peer.id, relay.agreement.reference)
  const part = await original.send(['rosen', 'tulpen'], 2)
  assert.equal(part.delivered, 1)
  assert.ok(part.supplierTask)
  const items = [{ externalId: part.supplierTask, amountUsd: '0.01224' }]
  const lost = await original.send(['verlust'], 2)
  assert.equal(lost.state, 'unresolved')
  const pending = await original.check(items, '0.01224')
  assert.ok(pending.findings.some((f) => f.issue === 'pending'))
  assert.ok(pending.orders.some((o) => o.internalUsd === null && o.operatorCents === null))
  // Only the exchange rate changed. The original authority still permits a lookup.
  const review = profile({ ...relay, epoch, eurPerUsd: '2' }, supplier)
  assert.equal(review.side, 'cloud')
  const due = (id: string) =>
    sql.query('UPDATE billing.connect_sale SET next_review_at=1 WHERE id=$1', [id])
  const postings = async () =>
    (
      await sql.query<Record<string, unknown>>(
        "SELECT * FROM billing.ledger_event WHERE source='connect' ORDER BY id",
      )
    ).rows
  const before = await postings()
  assert.ok(before.length > 0)
  await due(lost.saleId)
  listed = true
  const start = lookups
  await review.cleanup(db)
  await review.cleanup(db)
  assert.equal(lookups, start + 1)
  assert.deepEqual(await postings(), before)
  const late = await original.peer.send({ action: 'status', operation: lost.operation })
  assert.ok(late.kind === 'settled' && late.receipt.state === 'failed' && late.receipt.supplierTask)
  assert.equal(late.receipt.settledAt, lost.settledAt)
  assert.equal(late.receipt.chargedCents, 0)
  items.push({ externalId: late.receipt.supplierTask, amountUsd: '0.01212' })
  await original.peer.send({ action: 'revoke' })
  const rotated = await pair('2')
  assert.notEqual(rotated.peer.id, original.peer.id)
  const over = await rotated.send(['over'], 4)
  assert.ok(over.supplierTask)
  const afterRotation = await postings()
  const mismatch = await rotated.check(
    [{ externalId: over.supplierTask, amountUsd: '0.01213' }],
    '0.01213',
  )
  assert.deepEqual(
    mismatch.findings.map((f) => f.issue),
    ['receipt'],
  )
  assert.equal(mismatch.orders[0]?.operatorCents, 3)
  assert.equal(mismatch.orders[0]?.operatorMaximumCents, 3)

  const historical = await original.check(items, '0.02436')
  assert.deepEqual(historical.findings, [])
  assert.equal(historical.orders.length, 2)
  const wrongFees = await original.check(items, '0.02436', '0.011')
  assert.deepEqual(
    wrongFees.findings.map((f) => f.issue),
    ['fee', 'fee'],
  )
  assert.deepEqual(await postings(), afterRotation)
  for (const order of historical.orders) {
    assert.equal(order.baseFeeUsd, '0.012')
    assert.equal(order.operatorCents, 2)
    assert.equal(order.operatorMaximumCents, 2)
    assert.equal(order.walletCapturedCents, order.internalUsd === '0.01212' ? 0 : 2)
  }
  assert.equal(posts, 3)
  // An expired or revoked grant cannot authorize a new supplier lookup.
  listed = false
  const stopped = await rotated.send(['verlust'], 4)
  assert.equal(stopped.state, 'unresolved')
  await rotated.peer.send({ action: 'revoke' })
  await due(stopped.saleId)
  listed = true
  const stoppedAt = lookups
  await review.cleanup(db)
  assert.equal(lookups, stoppedAt)
  assert.equal(posts, 4)
})
