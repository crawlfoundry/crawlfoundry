import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  SpendingJobsRequest,
  SpendingSort,
  type SpendingJob,
} from '@crawlfoundry/contracts/spending-report'
import { organizationService, runService, startAudit } from '@crawlfoundry/core'
import { organizations, readSpending, readSpendingJobs, type Principal } from '@crawlfoundry/database'
import { completeBillingAudit } from '../billing-audit.ts'
import { euro, setup, standard, type TestSystem } from '../setup.ts'
import { at, history, past } from './spending-fixture.ts'

const zone = 'Europe/Berlin'
const hour = 3_600_000
// The calendar day by the platform, not by the database that is under test.
const local = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })
const today = (time = Date.now()) => local.format(time)
const denied = { code: 'forbidden' }

function writer(t: TestSystem, workspace: string = t.fixture.a, customer = t.fixture.customerA) {
  const { org, owner } = t.fixture
  return history(t.admin, {
    organization: org,
    workspace,
    customer,
    epoch: t.epoch,
    actor: owner.subject,
  })
}
const report = (t: TestSystem, who: Principal = t.fixture.owner, org = t.fixture.org) =>
  t.app.read(who, (tx) => readSpending(tx, org, { zone }))
function jobs(
  t: TestSystem,
  asOf: number,
  input: object = {},
  who: Principal = t.fixture.owner,
  org = t.fixture.org,
) {
  const request = SpendingJobsRequest.parse({
    zone,
    asOf,
    sort: 'time',
    descending: true,
    page: 1,
    size: 500,
    ...input,
  })
  return t.app.read(who, (tx) => readSpendingJobs(tx, org, request))
}
const sum = (rows: readonly SpendingJob[]) => rows.reduce((total, row) => total + (row.cents ?? 0), 0)

await test('every sum of the report is the sum of its jobs, in both currencies and to the cent', async () => {
  await using t = await setup()
  const { a, b, customerB, org, admin } = { ...t.fixture, admin: t.admin }
  const garden = writer(t)
  const bikes = writer(t, b, customerB)
  const now = Date.now()
  const ids = await past(admin, async () => ({
    audit: await garden.audit({ start: now - 50 * hour, end: now - 49 * hour, cents: 13 }),
    free: await garden.audit({ start: now - 50 * hour, end: now - 49 * hour, pages: 40 }),
    running: await garden.audit({ start: now - 60_000, cents: 7 }),
    stopped: await bikes.audit({ start: now - 30 * hour, end: now - 29 * hour, status: 'cancelled' }),
    partial: await garden.keywords({
      start: now - 26 * hour,
      end: now - 25 * hour,
      state: 'partial',
      kind: 'serp',
      fees: ['0.01', '0.0000000001'],
      missing: ['0.00465'],
    }),
    unclear: await garden.keywords({ start: now - 26 * hour, end: now - 25 * hour, unconfirmed: true }),
    prepaid: await bikes.keywords({
      start: now - 26 * hour,
      end: now - 25 * hour,
      cents: 21,
      kind: 'tracking',
    }),
    domain: await bikes.market({ start: now - 5 * hour, end: now - 4 * hour, usd: '0.02' }),
    links: await bikes.market({
      start: now - 5 * hour,
      end: now - 4 * hour,
      usd: '0.03',
      kind: 'marketLinks',
      state: 'failed',
    }),
    overview: await garden.query({ start: now - 3 * hour, end: now - 3 * hour + 900, usd: '0.003' }),
    answer: await garden.query({
      start: now - 3 * hour,
      end: now - 3 * hour + 900,
      cents: 2,
      provider: 'openai',
    }),
    // Without an amount an AI query is no spending.
    local: await garden.query({ start: now - 3 * hour, end: now - 3 * hour + 900, provider: 'openai' }),
    old: await garden.audit({ start: now - 40 * 24 * hour, end: now - 40 * 24 * hour + 1, cents: 99 }),
  }))
  // A booking whose job is not known stays in the sums.
  const lost = randomUUID()
  await past(admin, () => garden.book('audit', lost, now - 2 * hour, 5, now - hour))

  const view = await report(t)
  assert.equal(view.wallet, true)
  assert.equal(view.supplier, true)
  assert.equal(view.days.at(-1)?.date, today(view.asOf))
  assert.deepEqual(view.totals, {
    jobs: 12,
    cents: 13 + 21 + 2 + 5,
    usd: '0.0676500001',
    results: { running: 1, delivered: 7, partial: 1, none: 1, cancelled: 1, unclear: 1 },
    undeliveredUsd: '0.03465',
    undelivered: 2,
  })
  const { total, rows } = await jobs(t, view.asOf)
  assert.deepEqual(total, { jobs: 12, cents: 41, usd: '0.0676500001', undeliveredUsd: '0.03465' })
  assert.equal(sum(rows), 41)
  const row = (id: string) => rows.find((item) => item.operationId === id)
  assert.partialDeepStrictEqual(row(ids.running), {
    result: 'running',
    endedAt: null,
    cents: null,
    heldCents: 7,
    date: today(now - 60_000),
    trigger: { by: 'person', name: 'Robin Keller' },
  })
  assert.partialDeepStrictEqual(row(ids.free), {
    cents: null,
    usd: null,
    size: { unit: 'pages', count: 40 },
  })
  assert.partialDeepStrictEqual(row(ids.partial), {
    tool: 'serp',
    result: 'partial',
    usd: '0.0146500001',
    undeliveredUsd: '0.00465',
    // Only a map run can have a part without a receipt.
    openUsd: null,
    size: { unit: 'keywords', count: 3 },
  })
  assert.partialDeepStrictEqual(row(ids.unclear), { result: 'unclear', usd: null, undeliveredUsd: null })
  assert.partialDeepStrictEqual(row(ids.links), { result: 'none', usd: '0.03', undeliveredUsd: '0.03' })
  assert.partialDeepStrictEqual(row(ids.answer), { cents: 2, usd: null })
  assert.partialDeepStrictEqual(row(lost), { tool: 'audit', workspaceId: null, trigger: null, cents: 5 })
  assert.equal(row(ids.old), undefined)
  assert.equal(row(ids.local), undefined)
  assert.doesNotMatch(JSON.stringify([view, rows]), /taskId|receipt|epoch|session|@demo/)

  // Every part of the report opens exactly its own jobs.
  for (const part of view.tools) {
    const found = await jobs(t, view.asOf, { tool: part.tool ?? 'none' })
    assert.partialDeepStrictEqual(found.total, { jobs: part.jobs, cents: part.cents, usd: part.usd })
  }
  assert.deepEqual(view.sites.map((part) => part.site).sort(), [a, b, 'none'].sort())
  for (const part of view.sites) {
    const found = await jobs(t, view.asOf, { site: part.site })
    assert.partialDeepStrictEqual(found.total, { jobs: part.jobs, cents: part.cents, usd: part.usd })
  }
  for (const { date, ...rest } of view.days)
    if (rest.jobs) assert.partialDeepStrictEqual((await jobs(t, view.asOf, { day: date })).total, rest)
  for (const [result, count] of Object.entries(view.totals.results))
    assert.equal((await jobs(t, view.asOf, { result })).total.jobs, count)
  const undelivered = await jobs(t, view.asOf, { undelivered: true })
  assert.deepEqual(
    undelivered.rows.map((item) => item.operationId).sort(),
    [ids.partial, ids.links].sort(),
  )
  assert.equal(undelivered.rows.length, view.totals.undelivered)
  // The partial job costs more than its part without a result.
  assert.deepEqual(
    [undelivered.total.usd, undelivered.total.undeliveredUsd],
    ['0.0446500001', view.totals.undeliveredUsd],
  )
  assert.equal((await jobs(t, view.asOf, { tool: 'audit', site: b })).total.jobs, 1)

  // A transferred website keeps its costs here and names nothing. The new
  // organization does not inherit them.
  await past(admin, () =>
    admin.query('UPDATE app.workspace SET organization_id=$1,customer_id=$2 WHERE id=$3', [
      t.fixture.foreignOrg,
      t.fixture.customerC,
      b,
    ]),
  )
  const later = await report(t)
  assert.deepEqual(later.totals, view.totals)
  assert.deepEqual(later.sites.map((part) => part.site).sort(), [a, 'none'].sort())
  assert.partialDeepStrictEqual(
    (await jobs(t, later.asOf, { site: 'none' })).rows.find((item) => item.operationId === ids.domain),
    { tool: 'domainSnapshot', workspaceId: null, domain: null, size: null, trigger: null, usd: '0.02' },
  )
  assert.equal((await report(t, t.fixture.other, t.fixture.foreignOrg)).totals.jobs, 0)
  assert.equal(org, later.organizationId)
})

await test('a job counts on the local day of its last charge, also when the clock changes', async () => {
  await using t = await setup()
  const add = writer(t)
  const [first, second] = await past(t.admin, async () => [
    // Midnight in Berlin is 22:00 UTC before 25 October 2026 and 23:00 UTC after it.
    await add.audit({
      start: at('2026-10-24T20:00:00Z'),
      end: at('2026-10-24T21:59:59.999Z'),
      cents: 1,
    }),
    await add.audit({ start: at('2026-10-24T21:00:00Z'), end: at('2026-10-24T22:00:00Z'), cents: 2 }),
    await add.audit({
      start: at('2026-10-25T21:00:00Z'),
      end: at('2026-10-25T22:59:59.999Z'),
      cents: 4,
    }),
    await add.audit({ start: at('2026-10-25T21:00:00Z'), end: at('2026-10-25T23:00:00Z'), cents: 8 }),
    // The first day of the period starts at its own midnight, 30 calendar days back.
    await add.audit({
      start: at('2026-10-10T20:00:00Z'),
      end: at('2026-10-10T21:59:59.999Z'),
      cents: 16,
    }),
    await add.audit({ start: at('2026-10-10T20:00:00Z'), end: at('2026-10-10T22:00:00Z'), cents: 32 }),
  ])
  // Browser measurements are charged later under the number of the audit.
  await past(t.admin, async () => {
    const { rows } = await t.admin.query<{ result_id: string }>(
      'SELECT result_id FROM jobs.operation WHERE id=$1',
      [first],
    )
    await add.book(
      'audit',
      rows[0]!.result_id,
      at('2026-10-24T21:59:00Z'),
      64,
      at('2026-10-26T12:00:00Z'),
      60,
    )
    await t.admin.query(
      `INSERT INTO billing.lab_charge(workspace_id,audit_id,operation_id,organization_id,actor,price_version,maximum_cents,
         created_at,started_at,reused,charged_cents,measured,settled_at)
       VALUES($1,$2,$3,$4,$5,1,64,$6,$6,0,60,1,$7)`,
      [
        t.fixture.a,
        rows[0]!.result_id,
        first,
        t.fixture.org,
        t.fixture.owner.subject,
        at('2026-10-24T21:59:00Z'),
        at('2026-10-26T12:00:00Z'),
      ],
    )
  })
  const { rows, total } = await jobs(t, at('2026-11-09T12:00:00Z'), { descending: false })
  assert.deepEqual(
    rows.map((row) => [row.date, row.cents]),
    [
      ['2026-10-11', 32],
      ['2026-10-25', 2],
      ['2026-10-25', 4],
      ['2026-10-26', 8],
      ['2026-10-26', 61],
    ],
  )
  assert.equal(total.cents, 107)
  assert.equal(rows.find((row) => row.operationId === second)?.date, '2026-10-25')
  // Before that later charge the audit counted on the day it ended.
  const earlier = await jobs(t, at('2026-10-26T11:00:00Z'), { day: '2026-10-24' })
  assert.deepEqual(
    earlier.rows.map((row) => [row.operationId, row.cents, row.heldCents]),
    [[first, 1, 64]],
  )
})

await test('pages repeat and skip nothing in any order, and only the first fifty websites stay apart', async () => {
  await using t = await setup()
  const add = writer(t)
  const now = Date.now()
  const sites = Array.from({ length: 52 }, () => randomUUID())
  for (const [i, id] of sites.entries())
    await t.admin.query(
      'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)',
      [id, t.fixture.org, t.fixture.customerB, `site${i}.example`],
    )
  await past(t.admin, async () => {
    // Equal amounts and times leave only the reference to order by.
    for (let i = 0; i < 23; i++)
      await add.audit({ start: now - 5 * hour, end: now - 4 * hour, cents: 1 + (i % 2) })
    for (let i = 0; i < 9; i++)
      await add.keywords({ start: now - 5 * hour, end: now - 4 * hour, fees: ['0.01'] })
    for (const id of sites)
      await writer(t, id, t.fixture.customerB).audit({
        start: now - 5 * hour,
        end: now - 4 * hour,
        cents: 1,
      })
  })
  const view = await report(t)
  assert.equal(view.totals.jobs, 84)
  assert.equal(view.sites.length, 51)
  assert.partialDeepStrictEqual(view.sites.at(0), { site: t.fixture.a, jobs: 32 })
  assert.partialDeepStrictEqual(view.sites.at(-1), { site: 'others', domain: null, jobs: 3, cents: 3 })
  const all = (await jobs(t, view.asOf)).rows.map((row) => row.operationId).sort()
  for (const sort of SpendingSort.options)
    for (const descending of [true, false]) {
      const seen: SpendingJob[] = []
      for (let page = 1; page <= 9; page++) {
        const part = await jobs(t, view.asOf, { sort, descending, page, size: 10 })
        assert.equal(part.total.jobs, 84)
        seen.push(...part.rows)
      }
      assert.deepEqual(seen.map((row) => row.operationId).sort(), all)
      if (sort === 'cents') {
        const cents = seen.map((row) => row.cents ?? 0)
        assert.deepEqual(
          cents,
          cents.toSorted((x, y) => (descending ? y - x : x - y)),
        )
      }
    }
})

await test('money still held for an unclear job is not shown as settled', async () => {
  await using t = await setup()
  const now = Date.now()
  const start = now - 3 * hour
  const id = await past(t.admin, () =>
    writer(t).query({ start, end: start + 60_000, failure: 'unresolved', provider: 'openai' }),
  )
  await past(t.admin, () => writer(t).book('visibility', id, start, 40))
  const { rows, total } = await jobs(t, now)
  assert.partialDeepStrictEqual(rows, [
    { operationId: id, result: 'unclear', cents: null, heldCents: 40, endedAt: start + 60_000 },
  ])
  assert.equal(total.cents, 0)
})

await test('members see amounts of hidden websites without a name, everyone else sees nothing', async () => {
  await using t = await setup()
  const { owner, editor, reader, other, org, foreignOrg, a, b, customerB, apiKey, grant } = t.fixture
  const now = Date.now()
  await past(t.admin, async () => {
    await writer(t).audit({ start: now - 5 * hour, end: now - 4 * hour, cents: 3 })
    await writer(t, b, customerB).keywords({
      start: now - 5 * hour,
      end: now - 4 * hour,
      cents: 4,
      client: 'secret-tool',
    })
  })
  const attempts: [Principal, OrganizationId][] = [
    [reader, org],
    [other, org],
    [owner, foreignOrg],
    [owner, OrganizationId.parse(randomUUID())],
    [apiKey.identity, org],
    [grant.identity, org],
  ]
  for (const [who, team] of attempts) {
    await assert.rejects(report(t, who, team), denied)
    await assert.rejects(jobs(t, now, {}, who, team), denied)
  }
  await t.admin.query(
    'UPDATE app.membership SET billing=true WHERE organization_id=$1 AND user_id=ANY($2)',
    [org, [reader.subject, editor.subject]],
  )
  const mine = await report(t, reader)
  assert.deepEqual([mine.totals.jobs, mine.totals.cents], [2, 7])
  assert.deepEqual(
    mine.tools.map((part) => [part.tool, part.cents]),
    [
      [null, 4],
      ['audit', 3],
    ],
  )
  assert.deepEqual(
    mine.sites.map((part) => [part.site, part.domain]).sort(),
    [
      [a, 'garten.example'],
      ['none', null],
    ].sort(),
  )
  const hidden = await jobs(t, mine.asOf, { tool: 'none' }, reader)
  assert.partialDeepStrictEqual(hidden.rows, [
    {
      tool: null,
      workspaceId: null,
      domain: null,
      size: null,
      trigger: null,
      cents: 4,
      result: 'delivered',
    },
  ])
  assert.equal((await jobs(t, mine.asOf, { site: b }, reader)).total.jobs, 0)
  assert.doesNotMatch(JSON.stringify([mine, hidden]), new RegExp(`radhaus|secret-tool|${b}`))
  // The own contact of a customer never sees the costs of the agency.
  await t.admin.query(
    "UPDATE app.membership SET level='customer',billing=false WHERE organization_id=$1 AND user_id=$2",
    [org, reader.subject],
  )
  await assert.rejects(report(t, reader), denied)

  const foreign = await t.app.read(other, (tx) => readSpending(tx, foreignOrg, { zone }))
  assert.deepEqual([foreign.totals.jobs, foreign.sites.length], [0, 0])
  for (const call of [
    `SELECT billing.spending_rows('${org}','${zone}',${now})`,
    `SELECT billing.spending_money('${org}',0,${now})`,
    `SELECT billing.spending_month('${org}',${now})`,
  ])
    await assert.rejects(
      t.app.read(owner, (tx) => tx.execute(call)),
      denied,
    )
  assert.equal(
    (
      await t.admin.query<{ value: unknown }>('SELECT billing.spending_report($1,$2) AS value', [
        org,
        zone,
      ])
    ).rows[0]?.value,
    null,
  )
})

await test('the month follows the counter of the limit exactly or stays away', async () => {
  await using t = await setup({ price: 100 })
  const { owner, org, a, b } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  const current = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(current)
  const who = { ...owner, expectedAccess: current.accessRevision }
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard, euro)
  await startAudit(t.app, owner, b, randomUUID(), standard, euro)
  const worker = await t.worker()
  try {
    await completeBillingAudit(worker, operationId, 80)
  } finally {
    await worker.close()
  }
  const view = await service.spending(who, org, { zone })
  assert.equal(view.totals.cents, 80)
  assert.ok(view.month)
  assert.partialDeepStrictEqual(view.month, {
    maximumCents: 5000,
    consumedCents: 80,
    reservedCents: 100,
  })
  assert.equal(view.month.days.at(-1)?.cents, 80)
  assert.equal(view.month.days.length, Number(view.month.days.at(-1)?.date.slice(-2)))
  const page = await service.spendingJobs(
    who,
    org,
    SpendingJobsRequest.parse({
      zone,
      asOf: view.asOf,
      sort: 'time',
      descending: true,
      page: 1,
      size: 10,
    }),
  )
  assert.deepEqual(page.rows.map((row) => [row.result, row.cents, row.heldCents]).sort(), [
    ['delivered', 80, null],
    ['running', null, 100],
  ])
  await t.admin.query(
    `UPDATE billing.counter SET consumed=consumed+1 WHERE "window"='monthly' AND budget IN
      (SELECT id FROM billing.budget WHERE kind='organization' AND subject=$1 AND unit='cents')`,
    [org],
  )
  assert.equal((await service.spending(who, org, { zone })).month, null)
})

await test('discovery, maps, the AI explorer, agents and Connect show only exactly documented amounts', async () => {
  await using t = await setup()
  const { a, org, customerA, owner } = t.fixture
  const db = t.admin
  const add = writer(t)
  const now = Date.now()
  const start = now - 5 * hour
  const end = now - 4 * hour
  const place = [a, org, customerA]
  const run = randomUUID()
  await db.query(
    `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,created_by,created_at,updated_at)
     VALUES($1,$2,$3,1,'["Kaffee"]','DE','de','{base}',$4,$5,$5)`,
    [run, a, org, owner.subject, start],
  )
  async function discovery(state: string, amounts: (string | null)[]) {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,maximum_cents,
         charged_cents,found,actor,idempotency,created_at,expires_at,accepted_at,finished_at)
       VALUES($1,$2,$3,$4,$5,'metrics',$6,'{"meter":"dataforseo"}',30,1,0,$7,$8,$9,$10,$9,$10)`,
      [id, ...place, run, state, owner.subject, randomUUID(), start, end],
    )
    for (const [step, usd] of amounts.entries())
      await db.query(
        `INSERT INTO data.discovery_send(task_id,step,part,sender,state,maximum_eur,cost_eur,sent_at,answered_at,receipt)
         VALUES($1,$2,0,gen_random_uuid(),'answered',1,0.01,$3,$3,$4)`,
        [id, step, start, usd && { provider: 'dataforseo', hash: null, usd }],
      )
    return id
  }
  const [found, failed, unknown] = [
    await discovery('completed', ['0.0125', '0.001']),
    await discovery('failed', ['0.002']),
    await discovery('completed', ['0.5', null]),
  ]

  const schedule = randomUUID()
  await db.query(
    `INSERT INTO jobs.area_schedule(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,config,
       points_count,units_per_run,cadence,maximum_runs,admitted,created_at,updated_at,state,channel,simulated)
     VALUES($1,$2,$3,$4,$5,$6,'access','modules','{}',9,9,'daily',10,1,1,1,'paused','selfhost',false)`,
    [schedule, ...place, t.epoch, owner.subject],
  )
  async function area(slot: number, tickets: string[] | null, confirmed: (string | null)[]) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,slot_at,accepted_at,
         maximum_cents,usd,state,next_check) VALUES($1,$2,$3,$4,$5,$6,$7,$7,9,0.06,'ready',1) RETURNING id`,
      [schedule, ...place, t.epoch, 'a'.repeat(64), start + slot],
    )
    await db.query(
      `INSERT INTO jobs.area_batch(run_id,first_unit,sent_at,tags,cost_usd,tickets,confirmed_usd)
       VALUES($1,0,$2,'["one","two"]',0.06,$3,$4)`,
      [
        rows[0]!.id,
        start,
        tickets &&
          JSON.stringify(tickets.map((costUsd) => ({ taskId: randomUUID(), tag: 'one', costUsd }))),
        JSON.stringify(confirmed),
      ],
    )
    return rows[0]!.id
  }
  const map = await area(1, ['0.01', '0.05'], [null, '0.04'])
  const openMap = await area(2, null, [])

  async function explore(cents: number, results: object[], state = 'completed') {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.visibility_exploration(id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,
         language,providers,maximum_cents,charged_cents,state,results,created_at,sent_at,finished_at)
       VALUES($1,$2,$3,$4,$5,gen_random_uuid(),'Test','Test','DE','de','[]',$6,$7,$8,$9,$10,$10,$11)`,
      [
        id,
        ...place,
        owner.subject,
        cents,
        state === 'unresolved' ? null : cents,
        state,
        JSON.stringify(results),
        start,
        end,
      ],
    )
    return id
  }
  const google = { provider: 'google_ai_mode', actualUsd: '0.004' }
  // OpenAI bills its own account, not DataForSEO.
  const direct = await explore(0, [google, { provider: 'openai', actualUsd: '0.9' }])
  const paid = await explore(3, [google])
  await explore(0, [{ provider: 'openai', actualUsd: '0.9' }])

  const [agent, work, sale, grant] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  await db.query(
    `INSERT INTO app.agent(id,organization_id,type,role,instructions,work_types,pace,state,budget_cents,model_policy,revision,
       created_by,created_at) VALUES($1,$2,'watcher','watcher','','{}','daily','active',100,'auto',1,$3,1)`,
    [agent, org, 'user:' + owner.subject],
  )
  for (const id of [work, randomUUID()])
    await db.query(
      `INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,environment,runner,provider,model,chosen_by,
         state,actor,request,generation,playbook_version,knowledge_version,input_digest,maximum_cents,charged_cents,price_version,
         created_at,finished_at,settled_at)
       VALUES($1,$3,$2,$4,$5,'crawlfoundry','platform','crawlfoundry','m','user','completed',$6,gen_random_uuid(),1,'1','1',$7,9,6,1,
         $8,$9,$9)`,
      [id, ...place, agent, 'agent:' + agent, 'a'.repeat(64), start, end],
    )
  await db.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,
       daily_limit,issued_at,expires_at) VALUES($1,'cloud',$2,$3,$4,$4,$4,$5,1,100,1,2)`,
    [grant, org, owner.subject, t.epoch, 'a'.repeat(64)],
  )
  await db.query(
    `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,settled_at,charged,state,receipt)
     VALUES($1,$2,$3,$4,8,8,$5,$6,0,'failed','{}')`,
    [sale, grant, randomUUID(), 'a'.repeat(64), start, end],
  )
  await past(db, async () => {
    await add.book('visibility', paid, start, 3, end)
    await add.book('agent', work, start, 9, end, 6)
    await add.book('connect', sale, start, 8, end, 0)
  })

  const view = await report(t)
  assert.deepEqual([view.totals.jobs, view.totals.cents, view.totals.usd], [9, 9, '0.0695'])
  const { rows } = await jobs(t, view.asOf)
  const line = (id: string) => {
    const row = rows.find((item) => item.operationId === id)
    return row && [row.tool, row.result, row.cents, row.usd, row.undeliveredUsd]
  }
  assert.deepEqual(line(found), ['discovery', 'delivered', null, '0.0135', '0'])
  assert.deepEqual(line(failed), ['discovery', 'none', null, '0.002', '0.002'])
  assert.deepEqual(line(unknown), ['discovery', 'unclear', null, null, null])
  assert.deepEqual(line(map), ['area', 'delivered', null, '0.05', '0'])
  assert.deepEqual(line(openMap), ['area', 'unclear', null, null, null])
  assert.deepEqual(line(direct), ['visibility', 'delivered', null, '0.004', '0'])
  assert.deepEqual(line(paid), ['visibility', 'delivered', 3, null, null])
  assert.deepEqual(line(work), ['agent', 'delivered', 6, null, null])
  assert.deepEqual(line(sale), ['connect', 'none', 0, null, null])
  assert.partialDeepStrictEqual(rows.find((row) => row.operationId === work)?.trigger, {
    by: 'agent',
    agentId: agent,
    type: 'watcher',
  })
  // The list of runs names the same amounts, and only to people who may buy.
  const billed = async (who: Principal) => {
    const { items } = await runService(t.app).list(who, a, { kinds: ['area', 'discovery'] })
    const amounts = new Map(items.map(({ id, cost }) => [id, cost.supplierUsd?.actual]))
    return [found, failed, unknown, map, openMap].map((id) => amounts.get(id))
  }
  assert.deepEqual(await billed(owner), ['0.0135', '0.002', undefined, '0.05', undefined])
  assert.deepEqual(await billed(t.fixture.reader), Array(5).fill(undefined))
  // The invoice of a deleted search stays.
  await db.query('DELETE FROM data.discovery_run WHERE id=$1', [run])
  assert.deepEqual((await report(t)).totals, view.totals)
})
