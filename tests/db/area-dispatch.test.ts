import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AreaGridConfig, AreaMeasurement, DocumentId } from '@crawlfoundry/contracts/documents'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { areaScheduleService, readDocument } from '@crawlfoundry/core'
import { processAreaSchedule, redeliverAreaRun } from '@crawlfoundry/core/worker'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { areaDispatch } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { noon, stopAtNoon } from '../area-clock.ts'
import { setup, type TestSystem } from '../setup.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { redeliveryOperator } from './area-redelivery-operator.ts'

const config = AreaGridConfig.parse({
  location: 'Berlin Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 2000,
  grid: 'ring9',
  keywords: ['garden'],
  devices: ['mobile'],
  depth: 10,
})

function areaInstallation(t: TestSystem, reply: (req: ProviderRequest) => string) {
  const { a, owner, org, customerA } = t.fixture
  const profile = productionSupplier.parse({
    provider: 'dataforseo',
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    validUntil: noon + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 17,
    eurPerUsd: '1',
    login: 'test@example.org',
    password: 'simulation-only',
    keywords: true,
  })
  const source = keywordSource(profile, (req) => Promise.resolve(reply(req)))
  assert.ok(source)
  const service = areaScheduleService(t.app, () => source.rates)
  async function activate(selection = config, maximumRuns = 1) {
    const req = {
      config: selection,
      cadence: 'daily' as const,
      maximumRuns,
      capPerRunCents: null,
      capTotalCents: null,
    }
    const { item } = await service.change(owner, a, { action: 'save', firstAt: null, ...req })
    assert.ok(item)
    const quote = await service.preview(owner, a, req)
    assert.ok(quote.offerId)
    assert.equal(
      quote.externalUsd,
      selection.grid === 'ring9'
        ? { 10: '0.0054', 20: '0.0108', 30: '0.0162', 100: '0.054' }[selection.depth]
        : '0.1452',
    )
    const result = await service.change(owner, a, {
      action: 'activate',
      id: item.id,
      version: item.version,
      offerId: quote.offerId,
      confirmed: true,
      maximumRuns,
      priceVersion: quote.priceVersion!,
      maximumCents: quote.maximumCents!,
      totalCents: quote.totalCents!,
      externalUsd: quote.externalUsd,
      totalExternalUsd: quote.totalExternalUsd,
      firstAt: null,
    })
    assert.ok(result.item)
    return result.item.id
  }
  return { source, service, activate, profile }
}

// One pass sends the only batch, the next one reads it.
async function checked(
  worker: Parameters<typeof processAreaSchedule>[0],
  source: Awaited<ReturnType<Parameters<typeof processAreaSchedule>[1]>>,
) {
  for (let i = 0; i < 2; i++)
    await processAreaSchedule(worker, () => Promise.resolve(source), new AbortController().signal)
}

await test('area recovery verifies the original center ticket and supplements only its missing prefix with no new charge', async (ctx) => {
  await using t = await setup()
  const { a, b, org, owner, reader, foreignOrg } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await stopAtNoon(cleanup, t.admin)
  const rows = new Map<string, Record<string, unknown>>()
  let mode = 'initial'
  let posts = 0
  const reads: string[] = []
  const envelope = (tasks: unknown[], cost: number) =>
    JSON.stringify({ tasks, tasks_count: tasks.length, tasks_error: 0, status_code: 20000, cost })
  const { source, activate, profile } = areaInstallation(t, (req) => {
    if (req.url.endsWith('appendix/user_data')) return priceReply()
    if (req.url.endsWith('task_post')) {
      posts++
      const payload = JSON.parse(req.body ?? '[]') as Record<string, unknown>[]
      return envelope(
        payload.map((row) => {
          const id = randomUUID()
          const data = { ...row, api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' }
          rows.set(id, data)
          return { id, status_code: 20100, cost: 0.0006, data, result_count: 0, result: null }
        }),
        0.0054,
      )
    }
    assert.equal(req.method, 'GET')
    assert.equal(req.body, undefined)
    const id = req.url.split('/').at(-1)!
    const center = id === rows.keys().next().value
    reads.push(id)
    const data = {
      ...rows.get(id),
      function: 'task_get',
      ...(mode === 'coordinate' && { location_coordinate: '0,0,200' }),
    }
    const success = !center || mode !== 'initial'
    const items = Array.from({ length: center ? 9 : 8 }, (_, i) => ({
      type: 'organic',
      rank_group: i + 1,
      page: 1,
      url: 'https://garten.example/rank/' + (i === 8 ? 6 : i + 1) + '?private=' + i,
    }))
    const result = {
      type: 'organic',
      keyword: 'garden',
      language_code: 'de',
      pages_count: 1,
      items,
      items_count: items.length,
      datetime:
        new Date(mode === 'time' ? 0 : Date.now()).toISOString().slice(0, 19).replace('T', ' ') +
        ' +00:00',
    }
    const cost = mode === 'price' ? 0.0007 : mode === 'recover' ? 0.0005 : 0.0006
    return envelope(
      [
        {
          id: mode === 'id' ? randomUUID() : id,
          status_code: success ? 20000 : 40102,
          cost,
          data,
          result_count: success ? 1 : 0,
          result: success ? [result] : null,
        },
      ],
      cost,
    )
  })
  const schedule = await activate()
  await checked(worker, source)
  const original = await t.admin.query<{ id: string; document: string }>(
    "SELECT id,documents[1] AS document FROM jobs.area_run WHERE schedule_id=$1 AND state='partial' AND missing=1 AND incomplete=8",
    [schedule],
  )
  const run = original.rows[0]
  assert.ok(run)
  const job = KeywordDelivery.parse({ v: 1, id: run.id, organizationId: org, workspaceId: a })
  const document = DocumentId.parse(run.document)
  const view = async () =>
    AreaMeasurement.parse((await readDocument(t.app, reader, a, 'areaMeasurement', document)).body)
  const before = await view()
  assert.equal(before.points[0]?.urls, null)
  assert.equal(reads.length, 9)
  assert.equal(rows.size, 9)
  const invoice = async () =>
    (
      await t.admin.query(
        `SELECT r.usd,r.cost_cents,r.maximum_cents,r.holds,r.documents,s.admitted,s.next_at,
      to_jsonb(b) AS batch,billing.installation_direct_spent(0) AS spent,
      (SELECT count(*) FROM jobs.area_run) AS orders,(SELECT count(*) FROM data.document WHERE kind='areaMeasurement') AS documents_count
      FROM jobs.area_run r JOIN jobs.area_schedule s ON s.id=r.schedule_id
      JOIN jobs.area_batch b ON b.run_id=r.id WHERE r.id=$1`,
        [job.id],
      )
    ).rows[0] as unknown
  const receipt = await invoice()
  const inspect = (workspace: string, area = true, order: string = job.id) =>
    maintain(t.urls.migrate, t.epoch, {
      action: 'check-redelivery',
      email: 'owner@demo.example',
      organization: org,
      workspace,
      order,
      ...(area && { area: true as const }),
    })
  await assert.rejects(inspect(a))
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  assert.deepEqual(await inspect(a), { eligible: true })
  assert.deepEqual(await inspect(a, false), { eligible: false })
  assert.deepEqual(await inspect(b), { eligible: false })
  const { cli, ref } = await redeliveryOperator(ctx, t, 'area', job.id)
  assert.deepEqual(await inspect(a, false, ref), { eligible: false })
  assert.deepEqual(await inspect(b, true, ref), { eligible: false })
  assert.deepEqual(cli(ref, false), [])
  const [byRef, args] = cli(ref, true, '--confirm')
  assert.ok(Array.isArray(args) && args.includes('CF_ORDER_REF=' + ref))
  assert.ok(!JSON.stringify(args).includes(job.id))
  assert.deepEqual(cli(job.id, false), [])
  assert.deepEqual(cli(job.id, false, '--review-all', '--confirm'), [])
  const request = {
    action: 'check-redelivery',
    email: 'owner@demo.example',
    organization: org,
    workspace: a,
    order: job.id,
    area: true,
  }
  const other = randomUUID()
  assert.deepEqual(cli(other, false, '--confirm'), [{ ...request, order: other }])
  const [preflight, workerArgs] = cli(job.id, true, '--confirm')
  assert.deepEqual(preflight, request)
  assert.deepEqual(byRef, { ...request, order: ref })
  assert.ok(Array.isArray(workerArgs))
  for (const flag of [
    'run',
    '--rm',
    '--no-deps',
    'CF_TASK=redeliver',
    'CF_REVIEW_TICKETS=area',
    'CF_ORDER_ID=' + job.id,
    'CF_ORGANIZATION_ID=' + org,
    'CF_WORKSPACE_ID=' + a,
  ])
    assert.ok(workerArgs.includes(flag))
  const allow = () => Promise.resolve(true)
  const recover = () => redeliverAreaRun(worker, job, source, allow)
  assert.equal(await redeliverAreaRun(worker, { ...job, workspaceId: b }, source, allow), null)
  assert.equal(
    await redeliverAreaRun(worker, { ...job, organizationId: foreignOrg }, source, allow),
    null,
  )
  const changed = keywordSource({ ...profile, grantId: randomUUID() }, () =>
    assert.fail('wrong account'),
  )
  assert.ok(changed)
  assert.equal(await redeliverAreaRun(worker, job, changed, allow), null)
  assert.equal(await redeliverAreaRun(worker, job, source, () => Promise.resolve(false)), null)
  const stale = await areaDispatch.redelivery(worker, job, source.rates)
  assert.ok(stale)
  assert.equal(stale.points.length, 1)
  const [originalPoint] = stale.points
  assert.ok(originalPoint)
  assert.equal(await stale.allowed(originalPoint), true)
  assert.equal(await stale.allowed({ ...originalPoint, index: 1 }), false)
  assert.equal(
    await stale.save([{ ...originalPoint, index: 1, urls: ['https://garten.example/changed'] }]),
    false,
  )
  assert.equal(
    await stale.save([{ ...originalPoint, urls: ['https://garten.example/?private=1'] }]),
    false,
  )
  assert.equal(await recover(), null)
  await t.admin.query('UPDATE jobs.area_run SET lease_until=0 WHERE id=$1', [job.id])
  assert.equal(await stale.allowed(originalPoint), false)
  assert.equal(await stale.save([]), false)
  assert.equal(reads.length, 9)
  for (mode of ['id', 'coordinate', 'time', 'price']) {
    const result = await recover()
    assert.equal(result?.saved ?? 0, 0)
    assert.deepEqual(await view(), before)
  }
  assert.equal(reads.slice(9).length, 4)
  mode = 'recover'
  const results = await Promise.all([recover(), recover()])
  assert.deepEqual(results.filter(Boolean), [{ checked: 1, saved: 1, partial: 1, unavailable: 0 }])
  assert.equal(await recover(), null)
  assert.deepEqual(await inspect(a), { eligible: false })
  assert.deepEqual(cli(job.id, false, '--confirm'), [request])
  assert.deepEqual(cli(ref, false, '--confirm'), [{ ...request, order: ref }])
  const after = await view()
  assert.deepEqual(after, {
    ...before,
    points: [{ ...before.points[0], urls: before.points[1]?.urls }, ...before.points.slice(1)],
  })
  assert.equal(after.points[0]?.urls?.length, 8)
  assert.doesNotMatch(JSON.stringify(after), /private|\?/)
  assert.deepEqual(await invoice(), receipt)
  assert.equal(posts, 1)
  assert.deepEqual(
    reads.slice(9),
    Array.from({ length: 5 }, () => reads[0]),
  )
  const status = await t.admin.query(
    `SELECT state,missing,incomplete,(SELECT count(*)::int FROM app.system_event WHERE target=$1 AND event='area_redelivered') AS updates
    FROM jobs.area_run WHERE id=$1`,
    [job.id],
  )
  assert.deepEqual(status.rows, [{ state: 'partial', missing: 0, incomplete: 9, updates: 1 }])

  // A pre-upgrade batch kept the POST tickets, the aggregate and all nine
  // measurements but no per-ticket GET prices. Only evidence may change.
  rows.clear()
  mode = 'legacy'
  const legacySchedule = await activate()
  await checked(worker, source)
  const legacy = await t.admin.query<{ run_id: string }>(
    `UPDATE jobs.area_batch b SET confirmed_usd=NULL FROM jobs.area_run r
      WHERE r.id=b.run_id AND r.schedule_id=$1 AND r.missing=0 AND r.incomplete=9 RETURNING b.run_id`,
    [legacySchedule],
  )
  const archived = KeywordDelivery.parse({ ...job, id: legacy.rows[0]?.run_id })
  const preserved = async () =>
    (
      await t.admin.query<{ document: unknown; batch: unknown }>(
        `SELECT to_jsonb(d) document,to_jsonb(b) batch FROM jobs.area_run r
       JOIN data.document d ON d.id=r.documents[1] JOIN jobs.area_batch b ON b.run_id=r.id
       WHERE r.id=$1`,
        [archived.id],
      )
    ).rows
  const stored = await preserved()
  assert.equal(stored.length, 1)
  const approved = cli(archived.id, true, '--confirm')
  assert.deepEqual(approved[0], { ...request, order: archived.id })
  assert.equal(approved.length, 2)
  const start = reads.length
  const review = () => redeliverAreaRun(worker, archived, source, allow)
  assert.deepEqual(await review(), { checked: 9, saved: 0, partial: 0, unavailable: 0 })
  assert.deepEqual(reads.slice(start), [...rows.keys()])
  assert.deepEqual(await preserved(), stored)
  const prices = await t.admin.query(
    `SELECT i.total_usd::text,i.valid,(SELECT count(*)::int FROM jobs.area_adjustment WHERE run_id=$1) AS proofs
     FROM jobs.area_run r CROSS JOIN LATERAL jobs.area_effective_invoice(r) i WHERE r.id=$1`,
    [archived.id],
  )
  assert.deepEqual(prices.rows, [{ total_usd: '0.0054', valid: true, proofs: 9 }])
  assert.equal(await review(), null)
  assert.deepEqual(cli(archived.id, false, '--confirm'), [{ ...request, order: archived.id }])
  assert.equal(reads.length, start + 9)
  assert.equal(posts, 2)

  // A real module revocation after GET also prevents this worker from publishing the result.
  rows.clear()
  mode = 'initial'
  const second = await activate()
  await checked(worker, source)
  const pending = await t.admin.query<{ id: string }>(
    'SELECT id FROM jobs.area_run WHERE schedule_id=$1 AND missing=1',
    [second],
  )
  const revoked = KeywordDelivery.parse({ ...job, id: pending.rows[0]?.id })
  const previous = reads.length
  mode = 'recover'
  assert.equal(
    await redeliverAreaRun(worker, revoked, source, async () => {
      if (reads.length > previous)
        await t.admin.query(
          "UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1",
          [org],
        )
      return true
    }),
    null,
  )
  assert.equal(reads.length, previous + 1)
  const unchanged = await t.admin.query(
    `SELECT r.missing,d.body#>'{points,0,urls}' AS center FROM jobs.area_run r
       JOIN data.document d ON d.id=r.documents[1] WHERE r.id=$1`,
    [revoked.id],
  )
  assert.deepEqual(unchanged.rows, [{ missing: 1, center: null }])
  assert.equal(await redeliverAreaRun(worker, revoked, source, allow), null)
  assert.equal(reads.length, previous + 1)
})

await test('area timeout preserves exposure until positive final receipts reconcile each original task once', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  await using close = new AsyncDisposableStack()
  const worker = await t.worker()
  close.defer(() => worker.close())
  await stopAtNoon(close, t.admin)
  const ids: string[] = []
  const rows: Record<string, unknown>[] = []
  const observed = Date.now() - 86_401_000
  let phase = 'pending'
  let posts = 0
  const requests: number[] = []
  const { source, activate } = areaInstallation(t, (req) => {
    if (req.url.endsWith('appendix/user_data')) return priceReply()
    const reply = (tasks: unknown[], cost: number) =>
      JSON.stringify({ tasks, cost, status_code: 20000, tasks_count: tasks.length, tasks_error: 0 })
    if (req.url.endsWith('task_post')) {
      posts++
      const payload = JSON.parse(req.body ?? '[]') as Record<string, unknown>[]
      return reply(
        payload.map((row) => {
          const id = randomUUID()
          const data = { ...row, api: 'serp', se: 'google', se_type: 'organic', function: 'task_post' }
          ids.push(id)
          rows.push(data)
          return { id, data, status_code: 20100, cost: 0.0012, result_count: 0, result: null }
        }),
        0.0108,
      )
    }
    assert.equal(req.method, 'GET')
    const id = req.url.split('/').at(-1)!
    const i = ids.indexOf(id)
    requests.push(i)
    const data = { ...rows[i], function: 'task_get' }
    if (i === 0 && phase === 'pending')
      return reply(
        [{ id, data, status_code: 20100, cost: 0.0001, result_count: 0, result: null }],
        0.0001,
      )
    const early = phase === 'pending'
    const cost =
      i === 0 ? 0.0002 : i === 1 ? (early ? 0 : 0.0006) : i === 2 && phase === 'lower' ? 0.0003 : 0.0012
    const item = {
      type: 'organic',
      rank_group: i === 2 && early ? 2 : 1,
      page: 1,
      url: 'https://garten.example/' + (early ? 'original' : 'later'),
    }
    const result = {
      type: 'organic',
      keyword: 'garden',
      language_code: 'de',
      items_count: 1,
      pages_count: 1,
      items: [item],
      datetime: new Date(observed).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
    }
    return reply([{ id, data, status_code: 20000, cost, result_count: 1, result: [result] }], cost)
  })
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const schedule = await activate({ ...config, depth: 20 })
  const pass = () =>
    processAreaSchedule(worker, () => Promise.resolve(source), new AbortController().signal)
  await pass()
  await pass()
  const start = await t.admin.query<{ id: string }>(
    "UPDATE jobs.area_run SET accepted_at=$2,next_check=0 WHERE schedule_id=$1 AND state='running' RETURNING id",
    [schedule, observed],
  )
  const job = KeywordDelivery.parse({ v: 1, id: start.rows[0]?.id, workspaceId: a, organizationId: org })
  await t.admin.query('UPDATE jobs.area_batch SET sent_at=$2 WHERE run_id=$1', [job.id, observed])
  await pass()
  // A day after sending the tries go on for an hour before the open point is given up.
  const late = await t.admin.query(
    "UPDATE jobs.area_run SET late_at=late_at-3600000,next_check=0 WHERE id=$1 AND state='running' AND late_at IS NOT NULL",
    [job.id],
  )
  assert.equal(late.rowCount, 1)
  await pass()
  const snapshot = async () =>
    (
      await t.admin.query<{ cost_cents: number; usd: string }>(
        `SELECT to_jsonb(b) batch,r.cost_cents,r.usd,r.holds,r.maximum_cents FROM jobs.area_run r
    JOIN jobs.area_batch b ON b.run_id=r.id WHERE r.id=$1`,
        [job.id],
      )
    ).rows
  const original = await snapshot()
  assert.equal(original[0]?.cost_cents, 2)
  assert.equal(original[0]?.usd, '0.0108')
  const scope = { organization: org, workspace: a, fromMs: observed - 1000, untilMs: Date.now() + 1000 }
  const check = async () =>
    compareInvoice(
      Invoice.parse({
        ...scope,
        currency: 'USD',
        totalUsd: '0.0092',
        items: ids.map((externalId, i) => ({
          provider: 'dataforseo',
          externalId,
          amountUsd: i === 0 ? '0.0002' : i === 1 ? '0.0006' : '0.0012',
        })),
      }),
      await maintain(t.urls.migrate, t.epoch, {
        action: 'check-invoice',
        email: 'owner@demo.example',
        ...scope,
      }),
    )
  const pending = await check()
  assert.ok(pending.findings.some((f) => f.issue === 'pending'))
  assert.equal(pending.orders[0]?.internalUsd, null)
  assert.equal(pending.orders[0]?.operatorCents, null)
  const selected = await areaDispatch.redelivery(worker, job, source.rates)
  assert.ok(selected)
  const [center, wrong, priceOnly] = selected.points
  assert.ok(center && wrong && priceOnly)
  assert.deepEqual(
    selected.points.map((p) => [p.index, p.priceOnly, p.confirmedUsd]),
    [
      [0, false, null],
      [2, false, '0.0012'],
      [1, true, null],
    ],
  )
  assert.equal(await selected.save([{ ...center, finalUsd: '0' }]), false)
  assert.equal(await selected.save([{ ...center, finalUsd: '0.0013' }]), false)
  assert.equal(await selected.save([{ ...wrong, finalUsd: '0.0003' }]), false)
  assert.equal(await selected.save([{ ...priceOnly, urls: ['https://garten.example/changed'] }]), false)
  assert.equal(await selected.save([]), true)
  const replay = () => redeliverAreaRun(worker, job, source, () => Promise.resolve(true))
  phase = 'lower'
  assert.deepEqual(await replay(), { checked: 2, saved: 1, partial: 1, unavailable: 1 })
  const matched = await check()
  assert.deepEqual(matched.findings, [])
  assert.equal(matched.orders[0]?.operatorCents, 1)
  assert.equal(matched.orders[0]?.walletCapturedCents, 0)
  assert.equal(matched.orders[0]?.internalUsd, '0.0092')
  phase = 'same'
  assert.deepEqual(await replay(), { checked: 1, saved: 1, partial: 1, unavailable: 0 })
  assert.equal(await replay(), null)
  assert.deepEqual(await snapshot(), original)
  assert.deepEqual(await check(), matched)
  assert.deepEqual(requests, [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 2, 1, 2])
  assert.equal(posts, 1)
  const final = await t.admin.query(
    `SELECT d.body#>>'{points,1,urls,0}' AS kept,
      (SELECT count(*)::int FROM jobs.area_adjustment WHERE run_id=$1) AS additions
     FROM jobs.area_run r JOIN data.document d ON d.id=r.documents[1] WHERE r.id=$1`,
    [job.id],
  )
  assert.deepEqual(final.rows, [{ kept: 'https://garten.example/original', additions: 2 }])
})

await test('one authorized area slot saves partial evidence, resumes receipts and accounts for each task once', async () => {
  await using t = await setup()
  const { a, b, org, foreignOrg, owner, reader } = t.fixture
  await using clock = new AsyncDisposableStack()
  await stopAtNoon(clock, t.admin)
  const envelope = (tasks: unknown[]) =>
    JSON.stringify({
      tasks,
      tasks_count: tasks.length,
      tasks_error: 0,
      status_code: 20000,
      cost: Number((tasks.length * 0.0006).toFixed(5)),
    })
  let posts = 0,
    polls = 0
  const rows = new Map<string, Record<string, unknown>>()
  let pending = true
  let dropped = false
  let lookups = 0
  function reply(req: ProviderRequest) {
    if (req.url.endsWith('appendix/user_data')) return priceReply()
    if (req.url.endsWith('id_list')) {
      lookups++
      const result = Array.from(rows, ([id, metadata]) => ({
        id,
        metadata,
        status: '20000',
        cost: 0.0006,
        url: 'v3/serp/google/organic/task_post',
        datetime_posted: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
      }))
      return JSON.stringify({
        status_code: 20000,
        cost: 0,
        tasks_count: 1,
        tasks_error: 0,
        tasks: [
          {
            status_code: 20000,
            cost: 0,
            path: ['v3', 'serp', 'id_list'],
            result_count: result.length,
            result,
          },
        ],
      })
    }
    if (req.url.endsWith('task_post')) {
      posts++
      const payload = JSON.parse(req.body ?? '[]') as Record<string, unknown>[]
      const response = envelope(
        payload.map((row) => {
          const id = randomUUID()
          const data = { ...row, api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' }
          rows.set(id, data)
          return { id, status_code: 20100, cost: 0.0006, data, result_count: 0, result: null }
        }),
      )
      if (dropped) throw new Error('Supplier accepted the task but its reply was lost')
      return response
    }
    const id = req.url.split('/').at(-1)!
    const data = { ...rows.get(id), function: 'task_get' }
    polls++
    const item = {
      type: 'organic',
      rank_group: 1,
      page: 1,
      url: 'https://garten.example/page?private=1',
    }
    const items = !pending
      ? Array.from({ length: Number(rows.get(id)?.depth) }, (_, i) => ({
          ...item,
          page: Math.floor(i / 10) + 1,
          rank_group: i + 1,
          url: 'https://garten.example/' + i,
        }))
      : [item]
    const result = {
      type: 'organic',
      keyword: 'garden',
      language_code: 'de',
      location_code: 2276,
      datetime: '2026-01-01 10:00:00 +00:00',
      pages_count: Math.ceil(items.length / 10),
      items_count: items.length,
      items,
    }
    const status = polls === 1 ? 40102 : pending && polls === 2 ? 40601 : 20000
    return envelope([
      {
        id,
        status_code: status,
        cost: 0.0006,
        data,
        result_count: status === 20000 ? 1 : 0,
        result: status === 20000 ? [result] : null,
      },
    ])
  }
  const { source, service, activate, profile } = areaInstallation(t, reply)
  const worker = await t.worker()
  const signal = new AbortController().signal
  const run = () => processAreaSchedule(worker, () => Promise.resolve(source), signal)
  const stateOf = async (id: string) =>
    (
      await t.admin.query<{ state: string }>('SELECT state FROM jobs.area_run WHERE schedule_id=$1', [
        id,
      ])
    ).rows[0]?.state
  try {
    const id = await activate({ ...config, depth: 20 })
    assert.deepEqual(await areaDispatch.due(worker, { workspaceId: b, organizationId: org }), [])
    assert.equal(
      await areaDispatch.claim(worker, { id, workspaceId: a, organizationId: foreignOrg }, source.rates),
      null,
    )
    await Promise.all([run(), run()])
    await run()
    assert.equal(posts, 1)
    assert.equal(polls, 9)
    assert.equal(await stateOf(id), 'running')
    pending = false
    await t.admin.query('UPDATE jobs.area_run SET next_check=0')
    await run()
    await run()
    assert.equal(posts, 1)
    assert.equal(polls, 10)
    const result = (
      await t.admin.query<{ state: string; cost_cents: number; missing: number; documents: string[] }>(
        'SELECT state,cost_cents,missing,documents FROM jobs.area_run',
      )
    ).rows[0]
    assert.ok(result)
    assert.equal(result.state, 'partial')
    assert.equal(result.cost_cents, 1)
    assert.equal(result.missing, 1)
    const document = DocumentId.parse(result.documents[0])
    const saved = await readDocument(t.app, reader, a, 'areaMeasurement', document)
    const area = AreaMeasurement.parse(saved.body)
    assert.equal(area.depth, 20)
    assert.equal(area.points.length, 9)
    assert.equal(area.points[0]?.urls, null)
    assert.deepEqual(area.points[2]?.urls, ['https://garten.example/page'])
    await assert.rejects(readDocument(t.app, owner, b, 'areaMeasurement', document))
    assert.equal((await service.list(owner, a, 1)).items[0]?.state, 'complete')
    assert.equal(
      (await t.admin.query<{ spent: string }>('SELECT billing.installation_direct_spent(0) AS spent'))
        .rows[0]?.spent,
      '1',
    )
    await activate()
    const changed = keywordSource({ ...profile, grantId: randomUUID() }, () => {
      throw new Error('Unexpected request')
    })
    await processAreaSchedule(worker, () => Promise.resolve(changed), signal)
    assert.equal((await service.list(owner, a, 1)).items[0]?.reason, 'rates')
    dropped = true
    const lost = await activate({ ...config, depth: 30 })
    await run()
    assert.equal(posts, 2)
    const due = { id: lost, workspaceId: a, organizationId: org }
    await t.admin.query('UPDATE jobs.area_run SET next_check=0 WHERE state=$1', ['running'])
    const stale = await areaDispatch.claim(worker, due, source.rates)
    assert.ok(stale?.phase === 'collect')
    assert.equal(stale.tickets, null)
    await t.admin.query("UPDATE jobs.area_run SET lease_until=0 WHERE state='running'")
    // One pass finds the receipt, the next one reads the results.
    await run()
    await run()
    assert.equal(await stale.step('check'), false)
    assert.equal(lookups, 1)
    assert.equal(posts, 2)
    assert.equal(await stateOf(lost), 'ready')
    dropped = false
    const large = await activate({ ...config, grid: '11x11', devices: ['mobile', 'desktop'] }, 2)
    // Four batches go out, then ten passes read them.
    for (let i = 0; i < 14; i++) {
      await t.admin.query("UPDATE jobs.area_run SET next_check=0 WHERE state='running'")
      await run()
    }
    assert.equal(posts, 6)
    assert.equal(await stateOf(large), 'ready')
    const docs = await t.admin.query<{ body: unknown }>(
      'SELECT body FROM data.document d JOIN jobs.area_run r ON d.id=ANY(r.documents) WHERE r.schedule_id=$1',
      [large],
    )
    assert.equal(docs.rowCount, 2)
    const measurements = docs.rows.map((row) => AreaMeasurement.parse(row.body))
    assert.deepEqual(measurements.map((m) => m.market.device).sort(), ['desktop', 'mobile'])
    assert.ok(measurements.every((m) => m.points.length === 121))
    const current = (await service.list(owner, a, 1)).items.find((item) => item.id === large)
    assert.equal(current?.admitted, 1)
    assert.equal(current?.state, 'active')
    assert.ok(current?.nextAt && current.nextAt > Date.now())
    await activate()
    await run()
    assert.equal((await service.list(owner, a, 1)).items[0]?.reason, 'budget')
    const waiting = await activate()
    await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [
      org,
    ])
    await run()
    assert.equal(posts, 6)
    const plan = await t.admin.query('SELECT state,reason FROM jobs.area_schedule WHERE id=$1', [
      waiting,
    ])
    assert.deepEqual(plan.rows, [{ state: 'active', reason: null }])
  } finally {
    await worker.close()
  }
})
