// The statement for a customer against the book of the balance: every source that can take
// money appears once, with the amount that was really taken.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Client } from 'pg'
import { monthlyUsage, readFunds } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { at, history, past } from './spending-fixture.ts'

const digest = 'a'.repeat(64)
const start = at('2026-11-10T10:00:00Z')
const end = at('2026-11-10T10:05:00Z')

async function insert(db: Client, table: string, row: Record<string, unknown>) {
  const names = Object.keys(row)
  await db.query(
    `INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map((_name, i) => '$' + (i + 1)).join(',')})`,
    Object.values(row).map((value) =>
      typeof value === 'object' && value !== null ? JSON.stringify(value) : value,
    ),
  )
}

await test('a statement adds up to what the balance paid for this customer, whatever was bought', async () => {
  await using t = await setup()
  const { owner, org, a, b, customerA, customerB } = t.fixture
  const db = t.admin
  const actor = owner.subject
  const place = { organization_id: org, workspace_id: a, customer_id: customerA }
  const site = { organization: org, epoch: t.epoch, actor }
  const ours = history(db, { ...site, workspace: a, customer: customerA })
  const theirs = history(db, { ...site, workspace: b, customer: customerB })
  await db.query("UPDATE app.customer SET name='Kunde' WHERE id IN ($1,$2)", [customerA, customerB])

  const agentId = randomUUID()
  await db.query(
    `INSERT INTO app.agent(id,organization_id,type,role,instructions,work_types,pace,state,budget_cents,model_policy,revision,
       created_by,created_at) VALUES($1,$2,'watcher','watcher','','{}','daily','active',100,'auto',1,$3,1)`,
    [agentId, org, 'user:' + actor],
  )
  const agent = async (cents: number, until: number) => {
    const id = randomUUID()
    await insert(db, 'jobs.agent_run', {
      ...place,
      id,
      agent_id: agentId,
      environment: 'crawlfoundry',
      runner: 'platform',
      provider: 'crawlfoundry',
      model: 'test-model',
      chosen_by: 'user',
      state: 'queued',
      actor: 'agent:' + agentId,
      request: randomUUID(),
      playbook_version: '1',
      knowledge_version: '1',
      input_digest: digest,
      maximum_cents: 20,
      price_version: 1,
      created_at: start,
    })
    await ours.book('agent', id, start, 20, until, cents)
    return id
  }
  const discovery = async (cents: number) => {
    const [run, id] = [randomUUID(), randomUUID()]
    await db.query(
      `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,created_by,created_at,updated_at)
       VALUES($1,$2,$3,1,'["Kaffee"]','DE','de','{base}',$4,$5,$5)`,
      [run, a, org, actor, start],
    )
    await insert(db, 'data.discovery_task', {
      ...place,
      id,
      run_id: run,
      kind: 'metrics',
      state: 'quoted',
      plan: {},
      maximum_cents: 20,
      actor,
      created_at: start,
      expires_at: end,
    })
    await ours.book('discovery', id, start, 20, end, cents)
    return id
  }
  const area = async (cents: number) => {
    const [schedule, id] = [randomUUID(), randomUUID()]
    await insert(db, 'jobs.area_schedule', {
      ...place,
      id: schedule,
      epoch: t.epoch,
      actor,
      access_stamp: 'access',
      modules_stamp: 'modules',
      config: {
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
      },
      points_count: 9,
      units_per_run: 9,
      cadence: 'daily',
      maximum_runs: 1,
      created_at: start,
      updated_at: start,
      approved_rates: {},
    })
    await insert(db, 'jobs.area_run', {
      ...place,
      id,
      schedule_id: schedule,
      epoch: t.epoch,
      approval_hash: digest,
      slot_at: start,
      accepted_at: start,
      maximum_cents: 20,
      next_check: start,
    })
    await ours.book('area', id, start, 20, end, cents)
    return id
  }
  const exploration = async (cents: number) => {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.visibility_exploration(id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,
         market,language,providers,maximum_cents,created_at)
       VALUES($1,$2,$3,$4,$5,gen_random_uuid(),'Test','Test','DE','de','[]',20,$6)`,
      [id, a, org, customerA, actor, start],
    )
    await ours.book('visibility', id, start, 20, end, cents)
    return id
  }
  // A scheduled run settles once and books a late answer under an id of its own.
  const batch = async (cents: number, late: number) => {
    const [id, rest] = [randomUUID(), randomUUID()]
    await insert(db, 'jobs.visibility_batch', {
      id,
      rest_id: rest,
      source: 'manual',
      organization_id: org,
      workspace_id: a,
      actor,
      request: randomUUID(),
      payer: 'wallet',
      price_version: 1,
      markup: 1.5,
      maximum_cents: 20,
      budget_micros: 100000,
      measured_at: start,
    })
    await ours.book('visibility', id, start, 20, end, cents)
    await ours.book('visibility', rest, end, late, end + 60000)
    return [id, rest]
  }
  const brief = async (cents: number) => {
    const id = randomUUID()
    await insert(db, 'app.provider_usage', {
      id,
      kind: 'openrouter',
      maximum_cents: 20,
      cost_cents: 1,
      created_at: start,
      settled_at: end,
    })
    await insert(db, 'jobs.company_brief', {
      ...place,
      id,
      actor,
      automatic: false,
      source: 'address',
      result: 'ready',
      created_at: start,
      maximum_cents: 20,
      charged_cents: cents,
      settled_at: end,
      price_version: 1,
    })
    await ours.book('brief', id, start, 20, end, cents)
    return id
  }
  const check = async (cents: number, free = false) => {
    const id = randomUUID()
    await insert(db, 'jobs.check_order', {
      ...(free ? { organization_id: org } : place),
      id,
      epoch: t.epoch,
      actor,
      kind: free ? 'links' : 'prompt',
      input: {},
      payer: 'wallet',
      channel: 'cloud',
      scope_key: digest,
      price_version: 1,
      eur_per_usd: 1,
      external_usd: 0.4,
      external_cents: 40,
      maximum_cents: 60,
      simulated: true,
      state: 'settled',
      created_at: start,
      expires_at: end,
      accepted_at: start,
      settled_at: end,
      charged_cents: cents,
    })
    await ours.book(free ? 'market' : 'visibility', id, start, 60, end, cents)
    return id
  }

  const { ids, query, run, text } = await past(db, async () => {
    const metrics = await ours.keywords({ start, end, cents: 4 })
    await db.query("INSERT INTO billing.keyword_journal VALUES($1,'reserve',4,$2),($1,'capture',4,$3)", [
      metrics,
      start,
      end,
    ])
    const query = await ours.query({ start, end, cents: 6 })
    const run = await batch(8, 2)
    const text = await brief(14)
    const ids = [
      await ours.audit({ start, end, cents: 3 }),
      metrics,
      await ours.market({ start, end, cents: 5 }),
      query,
      await exploration(7),
      ...run,
      await agent(9, end),
      await discovery(10),
      await area(11),
      await check(12),
      text,
    ]
    // None of these belongs to this customer and month.
    await agent(13, at('2026-12-01T00:00:00Z'))
    await theirs.query({ start, end, cents: 20 })
    await check(30, true)
    return { ids, query, run, text }
  })

  const statement = async (customerId: string) => {
    const { lines } = await t.app.read(owner, (tx) =>
      monthlyUsage(tx, org, { customerId, month: '2026-11', markupBps: 0 }),
    )
    assert.ok(lines.every((line) => line.date === '2026-11-10' && line.basis === 'platform'))
    return {
      lines: Object.fromEntries(lines.map((line) => [line.service, [line.count, line.costEur]])),
      cents: Math.round(lines.reduce((sum, line) => sum + Number(line.costEur) * 100, 0)),
    }
  }
  const taken = async (list: string[]) =>
    (
      await db.query<{ cents: number }>(
        "SELECT sum(cents)::int AS cents FROM billing.ledger_event WHERE kind='capture' AND source_id=ANY($1)",
        [list],
      )
    ).rows[0]?.cents

  const first = await statement(customerA)
  assert.deepEqual(first.lines, {
    audit: [1, '0.03'],
    metrics: [1, '0.04'],
    market: [1, '0.05'],
    // One query, one exploration, one run with its late answer and one check.
    visibility: [4, '0.35'],
    agent: [1, '0.09'],
    discovery: [1, '0.1'],
    area: [1, '0.11'],
    brief: [1, '0.14'],
  })
  assert.equal(first.cents, 91)
  assert.equal(await taken(ids), first.cents)
  assert.deepEqual((await statement(customerB)).lines, { visibility: [1, '0.2'] })

  // Both bookings of the run are listed under the run and its website.
  const { bookings } = await t.app.read(owner, (tx) => readFunds(tx, org))
  assert.ok(bookings.every((row) => row.reference !== run[1]))
  const listed = bookings.filter((row) => row.reference === run[0])
  assert.deepEqual(
    listed.map((row) => row.amountCents).sort((x, y) => x - y),
    [2, 2, 8, 12, 20],
  )
  assert.ok(listed.every((row) => row.purpose === 'visibility' && row.domain !== null))

  const texts = bookings.filter((row) => row.reference === text)
  assert.equal(texts.length, 3)
  assert.ok(texts.every((row) => row.purpose === 'brief' && row.domain !== null))

  // Only queries and runs store no customer. They follow the website like in the spending report.
  await past(db, () => db.query('UPDATE app.workspace SET customer_id=$2 WHERE id=$1', [a, customerB]))
  const moved = await statement(customerA)
  assert.deepEqual(moved.lines['visibility'], [2, '0.19'])
  assert.equal(moved.cents, 91 - 16)
  assert.equal(await taken([query, ...run]), 16)
  assert.deepEqual((await statement(customerB)).lines, { visibility: [3, '0.36'] })
})
