import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import {
  AreaConfig,
  AreaQuoteRequest,
  type AnyAreaSchedule,
  type AreaQuote,
} from '@crawlfoundry/contracts/documents'
import { areaScheduleService } from '@crawlfoundry/core'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'

const day = 86400000
const request = AreaQuoteRequest.parse({
  config: {
    location: 'Mitte',
    market: 'DE',
    language: 'de',
    engine: 'google',
    center: { lat: 52.51, lon: 13.4 },
    radiusM: 500,
    grid: 'ring9',
    keywords: ['gärtnerei'],
    devices: ['mobile'],
    depth: 10,
  },
  firstAt: null,
  cadence: 'daily',
  maximumRuns: 1,
  capPerRunCents: 1,
  capTotalCents: 1,
})

function consent(item: AnyAreaSchedule, offer: AreaQuote) {
  assert.ok(
    offer.offerId && offer.priceVersion && offer.maximumCents !== null && offer.totalCents !== null,
  )
  return {
    id: item.id,
    version: item.version,
    confirmed: true,
    offerId: offer.offerId,
    priceVersion: offer.priceVersion,
    maximumRuns: offer.maximumRuns,
    maximumCents: offer.maximumCents,
    totalCents: offer.totalCents,
    externalUsd: offer.externalUsd,
    totalExternalUsd: offer.totalExternalUsd,
  } as const
}

await test('one area approval binds the actual account, grid, session, expiry and first date', async () => {
  await using t = await setup()
  const { a, b, owner, org, customerA } = t.fixture
  const direct = { organizationId: org, workspaceId: a, customerId: customerA, grantId: randomUUID() }
  const original = exampleRates({
    channel: 'selfhost',
    simulated: false,
    direct,
    priceVersion: 7,
    serp10: '0.0006',
    validUntil: Date.now() + 5 * day,
  })
  let card = original
  const service = areaScheduleService(t.app, () => card)
  const preview = () => service.preview(owner, a, request)
  const draft = async (keyword = 'gärtnerei') => {
    const { item } = await service.change(owner, a, {
      action: 'save',
      ...request,
      config: AreaConfig.parse({ ...request.config, keywords: [keyword] }),
      firstAt: null,
      capPerRunCents: Cents.parse(1),
      capTotalCents: Cents.parse(1),
    })
    assert.ok(item)
    return item
  }
  const item = await draft()
  const other = await draft()
  const different = await draft('baumarkt')
  const activate = (schedule: AnyAreaSchedule, quote: AreaQuote) => ({
    action: 'activate' as const,
    firstAt: null,
    ...consent(schedule, quote),
  })
  const wrongSite = await service.preview(owner, b, request)
  assert.equal(wrongSite.reason, 'rates')
  assert.equal(wrongSite.offerId, undefined)
  const blocked = await service.preview(owner, a, { ...request, capPerRunCents: Cents.parse(0) })
  assert.equal(blocked.reason, 'budget')
  assert.equal(blocked.offerId, undefined)
  const expiring = await preview()
  const quote = await preview()
  assert.equal(quote.priceVersion, 7)
  assert.equal(quote.maximumCents, 0)
  assert.equal(quote.totalCents, 0)
  assert.equal(quote.externalUsd, '0.0054')
  assert.equal(quote.totalExternalUsd, '0.0054')
  assert.equal(quote.unitCount, 9)
  assert.equal(quote.validUntil, quote.availability!.checkedAt + 300000)
  assert.notEqual(quote.offerId, expiring.offerId)
  const cmd = activate(item, quote)
  const conflict = { code: 'conflict' }
  // A second tab with a fresh identical preview must not refresh the original approval.
  await t.admin.query('UPDATE jobs.area_offer SET expires_at=1 WHERE id=$1', [expiring.offerId])
  await assert.rejects(service.change(owner, a, activate(item, expiring)), conflict)
  await assert.rejects(service.change(owner, a, { ...cmd, offerId: undefined }), conflict)
  await assert.rejects(service.change(owner, a, { ...cmd, firstAt: Date.now() + day }), conflict)
  await assert.rejects(service.change(owner, a, activate(different, quote)), conflict)
  await assert.rejects(service.change(owner, a, { ...cmd, externalUsd: '0.0001' }), conflict)
  const anotherSession = { ...owner, sessionId: randomUUID() }
  await t.admin.query(
    `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
     VALUES($1,$2,$3,now()+interval '1 hour',now(),now())`,
    [anotherSession.sessionId, randomUUID(), owner.subject],
  )
  await assert.rejects(service.change(anotherSession, a, cmd), conflict)
  for (const change of [
    { accountId: randomUUID() },
    { direct: { ...direct, grantId: randomUUID() } },
    { eurPerUsd: '1.01' },
    { priceVersion: 8 },
    { serp10: '0.0007' },
    { validUntil: original.validUntil + 1 },
  ]) {
    card = { ...original, ...change }
    await assert.rejects(service.change(owner, a, cmd), conflict)
  }
  card = original
  const raced = await Promise.allSettled(
    [item, other].map((s) => service.change(owner, a, activate(s, quote))),
  )
  assert.equal(raced.filter((r) => r.status === 'fulfilled').length, 1)
  const active = (await service.list(owner, a, 1)).items.filter((s) => s.state === 'active')
  assert.equal(active.length, 1)
  assert.equal(active[0]?.priceVersion, original.priceVersion)
  assert.equal(active[0]?.validUntil, original.validUntil)
  const paused = (
    await service.change(owner, a, {
      action: 'pause',
      id: active[0].id,
      version: active[0].version,
    })
  ).item
  assert.ok(paused?.firstAt)
  const resume = (q: AreaQuote) =>
    service.change(owner, a, {
      action: 'resume',
      ...consent(paused, q),
      resumeAt: paused.firstAt! + day,
    })
  await assert.rejects(resume(await preview()), conflict)
  const renewed = await service.preview(owner, a, {
    ...request,
    resume: { id: paused.id, version: paused.version },
  })
  assert.equal((await resume(renewed)).item?.state, 'active')

  // The shorter tariff lifetime wins. A wallet price rounds once per run and
  // cannot authorize a different tariff with the same cent amount.
  await t.admin.query('UPDATE billing.wallet SET balance=17 WHERE organization_id=$1', [org])
  const wallet = exampleRates({ serp10: '0.0119', validUntil: Date.now() + 120000 })
  card = wallet
  const paid = { ...request, capPerRunCents: Cents.parse(20), capTotalCents: Cents.parse(20) }
  const offer = await service.preview(owner, a, paid)
  assert.equal(offer.validUntil, wallet.validUntil)
  assert.equal(offer.externalUsd, null)
  assert.equal(offer.totalExternalUsd, null)
  assert.equal(offer.maximumCents, 17)
  assert.equal(offer.totalCents, 17)
  const target = (await service.change(owner, a, { ...paid, action: 'save', firstAt: null })).item
  assert.ok(target)
  const approval = activate(target, offer)
  card = { ...wallet, serp10: '0.012' }
  await assert.rejects(service.change(owner, a, approval), conflict)
  card = wallet
  await t.admin.query('UPDATE billing.wallet SET balance=16 WHERE organization_id=$1', [org])
  await assert.rejects(service.change(owner, a, approval), { code: 'limit_reached' })
  await t.admin.query('UPDATE billing.wallet SET balance=17 WHERE organization_id=$1', [org])
  assert.equal((await service.change(owner, a, approval)).item?.quotedPerRunCents, 17)
})
