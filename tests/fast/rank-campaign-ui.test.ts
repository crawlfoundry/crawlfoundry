import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import { KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { RankCampaign } from '@crawlfoundry/contracts/rank-campaigns'
import {
  campaignIssue,
  editCommand,
  editTotals,
  matchesSchedule,
  resumeCommand,
  sameCampaignOrder,
  scheduleCommand,
  type Schedule,
} from '../../apps/web/src/rank-campaign-data.ts'

const now = Date.UTC(2026, 11, 31, 23, 45)
const day = 86400000
const until = now + 100 * day
const market = { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: null }
const rows = ['Rosen', 'Narzissen'].map((phrase) =>
  KeywordRow.parse({
    ...market,
    id: randomUUID(),
    phrase,
    topic: null,
    version: 3,
    tracked: true,
    source: 'manual',
    lists: [],
    createdAt: now,
    updatedAt: now,
    position: null,
    previous: null,
    metrics: null,
  }),
)
const terms = {
  id: randomUUID(),
  workspaceId: randomUUID(),
  depth: 100,
  simulated: true,
  channel: 'cloud',
  maximumCents: 7,
  priceVersion: 4,
}
const quote = KeywordQuote.parse({
  ...terms,
  externalUsd: null,
  kind: 'tracking',
  fresh: true,
  organizationId: randomUUID(),
  createdAt: now,
  expiresAt: now + 300000,
  items: rows.map(({ id, version }) => ({ id, version, unit: id, measuredAt: now })),
})
const fields: Schedule = { title: ' Winter ', cadence: 'weekly', runs: '4', start: null }
const campaign = RankCampaign.parse({
  ...terms,
  externalUsd: null,
  market,
  keywords: rows.map((row) => row.id),
  validUntil: until,
  firstAt: now,
  version: 2,
  nextAt: null,
  resumeAt: now + day,
  state: 'paused',
  reason: null,
  admitted: 2,
  maximumRuns: 4,
  title: 'Winter',
  cadence: 'weekly',
  canResume: true,
  canEdit: true,
  latest: null,
})

await test('only fresh individual units for an unchanged tracked market can become a schedule', () => {
  assert.equal(campaignIssue(rows, quote), null)
  for (const patch of [{ tracked: false }, { version: 4 }])
    assert.equal(
      campaignIssue(
        rows.map((row) => ({ ...row, ...patch })),
        quote,
      ),
      'rcSelection',
    )
  for (const patch of [
    { market: 'AT' },
    { language: 'en' },
    { device: 'desktop' },
    { location: 'Bonn' },
  ] as const)
    assert.equal(
      campaignIssue(
        rows.map((row, i) => (i ? row : { ...row, ...patch })),
        quote,
      ),
      'rcMarket',
    )
  for (const patch of [{ fresh: false }, { kind: 'serp' as const }, { depth: null }])
    assert.equal(campaignIssue(rows, { ...quote, ...patch }), 'rcSelection')
  for (const patch of [{ pending: true as const, unit: null }, { unit: rows[0]!.id }])
    assert.equal(
      campaignIssue(rows, {
        ...quote,
        items: quote.items.map((row, i) => (i ? { ...row, ...patch } : row)),
      }),
      'rcPending',
    )
})

await test('activation binds UTC boundaries, the quote, an exact cost cap and the saved selection', () => {
  const command = scheduleCommand(quote, until, fields, now)
  assert.ok(typeof command !== 'string')
  assert.equal(command.firstAt, null)
  assert.equal(command.offer.id, quote.id)
  assert.deepEqual(
    command.targets,
    rows.map(({ id, version }) => ({ id, version })),
  )
  assert.equal(command.totalCents, 28)
  assert.equal(command.totalExternalUsd, null)
  assert.equal(command.confirmed, true)
  assert.equal(command.title, 'Winter')
  assert.equal(matchesSchedule(campaign, command, rows, quote), true)
  assert.equal(matchesSchedule({ ...campaign, maximumRuns: 5 }, command, rows, quote), false)
  assert.equal(
    matchesSchedule({ ...campaign, keywords: campaign.keywords.slice(1) }, command, rows, quote),
    false,
  )
  const last = now + 90 * day
  const at = (time: number) => new Date(time).toISOString().slice(0, 16)
  const future = scheduleCommand(quote, until, { ...fields, start: at(last), runs: '366' }, now)
  assert.ok(typeof future !== 'string')
  assert.equal(future.firstAt, last)
  assert.equal(future.totalCents, 366 * 7)
  for (const start of ['', at(now), at(last + 60000), 'invalid'])
    assert.equal(scheduleCommand(quote, until, { ...fields, start }, now), 'rcStartInvalid')
  assert.equal(scheduleCommand(quote, last, { ...fields, start: at(last) }, now), 'rcStartInvalid')
  for (const runs of ['', '0', '-1', '1e2', '1.5', '367'])
    assert.equal(scheduleCommand(quote, until, { ...fields, runs }, now), 'rcRunsInvalid')
  assert.equal(scheduleCommand(quote, until, fields, quote.expiresAt), 'koExpired')
  assert.equal(scheduleCommand(quote, now, fields, now), 'koExpired')
  assert.equal(
    scheduleCommand(
      { ...quote, maximumCents: Cents.parse(Number.MAX_SAFE_INTEGER) },
      until,
      fields,
      now,
    ),
    'rcBudgetInvalid',
  )
})

await test('resuming confirms the unchanged lifetime cap, scoped order and future slot only', () => {
  const command = resumeCommand(campaign, now)
  assert.ok(command)
  assert.equal(command.offer.id, campaign.id)
  assert.equal(command.version, campaign.version)
  assert.equal(command.maximumRuns, 4)
  assert.equal(command.totalCents, 28)
  assert.equal(resumeCommand(campaign, now + day), null)
  for (const patch of [{ canResume: false }, { resumeAt: null }, { resumeAt: until }, { admitted: 4 }])
    assert.equal(resumeCommand({ ...campaign, ...patch }, now), null)
  const own = resumeCommand(
    {
      ...campaign,
      channel: 'selfhost',
      maximumCents: Cents.parse(0),
      externalUsd: '0.001234567890123456',
    },
    now,
  )
  assert.equal(own?.totalExternalUsd, '0.004938271560493824')
  const order = KeywordOrder.parse({
    ...terms,
    id: randomUUID(),
    kind: 'tracking',
    organizationId: quote.organizationId,
    state: 'queued',
    requested: 2,
    cached: 0,
    delivered: 0,
    chargedCents: null,
    createdAt: now,
    finishedAt: null,
    nextCheckAt: null,
    reducedUrls: false,
  })
  assert.equal(sameCampaignOrder(campaign, order, quote.organizationId), true)
  assert.equal(sameCampaignOrder(campaign, order, randomUUID()), false)
  assert.equal(sameCampaignOrder(campaign, { ...order, cached: 1 }, quote.organizationId), false)
})

await test('an edit binds the remaining checks and asks for consent only for new lookups', () => {
  const [kept] = campaign.keywords
  assert.ok(kept)
  const smaller = { ...quote, maximumCents: Cents.parse(4), items: quote.items.slice(0, 1) }
  const removal = editCommand(campaign, smaller, false, now)
  assert.equal(removal?.confirmed, false)
  assert.equal(removal?.maximumRuns, 2)
  assert.equal(removal?.totalCents, 8)
  assert.deepEqual(removal?.targets, [{ id: kept, version: 3 }])
  assert.equal(editCommand(campaign, { ...smaller, maximumCents: Cents.parse(8) }, false, now), null)
  assert.equal(editCommand(campaign, smaller, false, quote.expiresAt), null)
  const added = randomUUID()
  const larger = KeywordQuote.parse({
    ...quote,
    maximumCents: 11,
    items: [...quote.items, { id: added, version: 0, unit: added, measuredAt: null }],
  })
  assert.equal(editCommand(campaign, larger, false, now), null)
  const addition = editCommand(campaign, larger, true, now)
  assert.equal(addition?.confirmed, true)
  assert.equal(addition?.totalCents, 22)
  const runs = [7, 7].map((cents) => ({
    order: { maximumCents: Cents.parse(cents), externalUsd: null },
  }))
  assert.deepEqual(editTotals(campaign, larger, runs), {
    external: false,
    extra: { negative: false, value: '4' },
    overall: '36',
  })
  assert.deepEqual(editTotals(campaign, smaller, runs).extra, { negative: true, value: '3' })
  const own = { ...campaign, externalUsd: '0.0119' }
  assert.deepEqual(
    editTotals(own, { maximumCents: Cents.parse(0), externalUsd: '0.0238' }, [
      { order: { maximumCents: Cents.parse(0), externalUsd: '0.0119' } },
    ]).overall,
    '0.0595',
  )
})
