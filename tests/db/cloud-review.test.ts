import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { importKeywords, keywordOrderService } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { keywordWork as work } from '@crawlfoundry/database'
import { cloudReview } from '../../packages/core/src/cloud-review.ts'
import { batch } from '../../packages/core/src/keyword-quote.ts'
import { cloudKeywordSource } from '../../packages/core/src/providers/dataforseo-keywords.ts'
import { cloudFixture, fingerprint } from '../cloud-metrics.ts'
import { confirmation } from '../keyword-orders.ts'
import { clock } from '../keyword-supplier.ts'

await test('revoked Cloud invoice review rejects conflicting IDs, subjects, costs and metadata before closing a hold', async () => {
  await using resources = new AsyncDisposableStack()
  const { app, worker, org, a, owner, epoch, rates, secret, origin, issue, cash, bank } =
    await cloudFixture(resources)
  await issue('wallet')
  await issue('app')
  const orders = keywordOrderService(app, rates)
  const { ids } = await importKeywords(app, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: true,
    entries: ['C++', 'Blumen'].map((phrase) => ({ phrase, topic: null })),
  })
  const quote = await orders.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    fresh: false,
    targets: ids.map((id) => ({ id, version: 0 })),
  })
  await orders.admit(owner, a, randomUUID(), confirmation(quote))
  const job = KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
  const first = await work.claim(worker, job, rates)
  assert.ok(first?.allowed)
  const { tags } = batch(first.plan, first.targets)
  assert.equal(tags.length, 2)
  assert.ok(await work.dispatch(worker, job, first.generation, rates, tags))
  await work.save(worker, job, first.generation, {
    action: 'acceptance_unknown',
    proof: null,
    progress: null,
    readings: [],
  })
  await bank.revoke()
  await cash.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [job.id])
  const claim = await work.claim(worker, job, rates)
  assert.ok(claim && !claim.allowed)
  assert.deepEqual(claim.targets, [])
  assert.equal(await work.canPoll(worker, job, claim.generation), false)
  const tag = tags[0]!.tag
  const metadata = {
    api: 'dataforseo_labs',
    function: 'keyword_overview',
    se_type: 'google',
    language_code: 'de',
    location_code: 2276,
    include_clickstream_data: false,
    keywords: ['Blumen', 'C%2B%2B'],
    tag,
  }
  const row = {
    id: randomUUID(),
    url: 'v3/dataforseo_labs/google/keyword_overview/live',
    status: '20000',
    cost: 0.01224,
    datetime_posted: clock(),
    metadata,
  }
  let lines = [row]
  const requests: string[] = []
  const transport: Transport = (req) => {
    requests.push(req.method + ' ' + new URL(req.url).pathname)
    assert.doesNotMatch(req.body ?? '', /keyword|Blumen|C%2B|tag/iu)
    const free = { status_code: 20000, cost: 0 }
    return Promise.resolve(
      JSON.stringify({
        ...free,
        tasks_count: 1,
        tasks_error: 0,
        tasks: [
          {
            ...free,
            path: ['v3', 'dataforseo_labs', 'id_list'],
            result_count: lines.length,
            result: lines,
          },
        ],
      }),
    )
  }
  const provider = cloudKeywordSource(secret, origin, epoch, transport)
  const signal = new AbortController().signal
  const inspect = (override: Partial<work.Claim> = {}) =>
    cloudReview(worker, job, { ...claim, ...override }, provider, signal)
  assert.equal(await inspect({ generation: claim.generation + 1 }), null)
  assert.equal(await inspect({ tags: tags.toReversed() }), null)
  assert.equal(await cloudReview(worker, job, claim, { ...provider }, signal), null)
  assert.equal(await cloudReview(worker, job, claim, provider, AbortSignal.abort()), null)
  assert.equal(requests.length, 0)
  for (const rows of [
    [row, { ...row, id: randomUUID() }],
    [{ ...row, cost: 0.01225 }],
    [{ ...row, metadata: { ...metadata, tag: fingerprint('other') } }],
    [{ ...row, metadata: { ...metadata, keywords: ['Blumen', 'Rosen'] } }],
    [{ ...row, metadata: { ...metadata, location_code: 2040 } }],
  ]) {
    lines = rows
    assert.equal(await inspect(), null)
  }
  lines = [row]
  const recorded = (taskId: string, costUsd: string) => ({
    costUsd: null,
    costCents: null,
    statuses: tags.map(({ id }) => ({ id, state: 'failed' })),
    tickets: tags.map((t) => ({ ...t, taskId, costUsd })),
  })
  assert.equal(await inspect({ receipt: recorded(randomUUID(), '0.01224') }), null)
  assert.equal(await inspect({ receipt: recorded(row.id, '0.01212') }), null)
  const invoice = await inspect({ receipt: recorded(row.id, '0.01224') })
  assert.deepEqual(invoice, {
    costUsd: '0.01224',
    items: tags.map((t) => ({
      id: t.id,
      state: 'failed',
      ticket: { ...t, taskId: row.id, costUsd: '0.01224' },
    })),
  })
  assert.deepEqual(requests, Array<string>(8).fill('POST /v3/dataforseo_labs/id_list'))
})
