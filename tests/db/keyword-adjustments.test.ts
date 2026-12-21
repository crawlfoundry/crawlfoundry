import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { maintain } from '@crawlfoundry/database/operator'
import { setup } from '../setup.ts'

await test('only lower final task costs supplement a settled direct SERP invoice', async () => {
  await using t = await setup()
  const { admin: db, epoch } = t
  const { owner, org, a, b, customerA } = t.fixture
  const now = Date.now()
  const id = randomUUID()
  const scope = { organization: org, workspace: a, fromMs: now - 1000, untilMs: now + 1000 }
  const direct = { organizationId: org, workspaceId: a, customerId: customerA, grantId: randomUUID() }
  const tickets = Array.from({ length: 3 }, () => ({
    id: randomUUID(),
    tag: randomUUID(),
    taskId: randomUUID(),
    costUsd: '0.008',
  }))
  const tags = tickets.map(({ id, tag }) => ({ id, tag }))
  const receipt = {
    tickets,
    statuses: tags.map(({ id }) => ({ id, state: 'complete' })),
    costUsd: '0.024',
    costCents: 3,
  }
  const items = tags.map(({ id }) => ({ id, unit: id }))
  const rates = { channel: 'selfhost', simulated: false, eurPerUsd: '0.9', direct }
  const quote = {
    id,
    organizationId: org,
    workspaceId: a,
    kind: 'serp',
    channel: 'selfhost',
    simulated: false,
    externalUsd: '0.024',
    items,
  }
  const plan = { quote, rates }
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await db.query(
    `INSERT INTO jobs.keyword_order
    (id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,modules_stamp,scope_key,
    plan,state,price,price_version,exposure,created_at,expires_at,accepted_at,sent_at,tags,receipt,settled_at,charged)
    VALUES ($1,$2,$3,$4,$5,$6,'session','access','modules',repeat('a',64),$7,'completed',0,1,3,
      $8::bigint,$8::bigint+60000,$8,$8,$9,$10,$8,0)`,
    [id, a, org, customerA, epoch, owner.subject, plan, now, JSON.stringify(tags), receipt],
  )
  const check = async (totalUsd: string, prices: string[]) =>
    compareInvoice(
      Invoice.parse({
        ...scope,
        currency: 'USD',
        totalUsd,
        items: tickets.map(({ taskId }, i) => ({
          provider: 'dataforseo',
          externalId: taskId,
          amountUsd: prices[i],
        })),
      }),
      await maintain(t.urls.migrate, epoch, {
        action: 'check-invoice',
        email: 'owner@demo.example',
        ...scope,
      }),
    )
  const original = () =>
    check(
      '0.024',
      tickets.map(({ costUsd }) => costUsd),
    )
  assert.deepEqual((await original()).findings, [])
  const record = async (proof: unknown, at = now) =>
    (
      await db.query<{ n: number }>(
        'SELECT jobs.record_keyword_adjustments(j,$2,$3) n FROM jobs.keyword_order j WHERE j.id=$1',
        [id, JSON.stringify(proof), at],
      )
    ).rows[0]!.n
  const first = { ticket: tickets[0]!, finalUsd: '0.001' }
  const second = { ticket: tickets[1]!, finalUsd: '0.002' }
  const denied = { code: '42501' }
  for (const role of ['cf_app', 'cf_worker']) {
    const access = await db.query<{ allowed: boolean }>(
      `SELECT has_table_privilege($1,'jobs.keyword_adjustment','SELECT,INSERT,UPDATE,DELETE')
      OR has_function_privilege($1,'jobs.record_keyword_adjustments(jobs.keyword_order,jsonb,bigint)','EXECUTE')
      OR has_function_privilege($1,'jobs.keyword_effective_invoice(jobs.keyword_order)','EXECUTE') AS allowed`,
      [role],
    )
    assert.equal(access.rows[0]?.allowed, false)
  }
  for (const invalid of [
    { quote, rates: { ...rates, direct: { ...direct, workspaceId: b } } },
    { quote, rates: { ...rates, channel: 'cloud' } },
    { quote: { ...quote, kind: 'metrics' }, rates },
    { quote: { ...quote, simulated: true }, rates: { ...rates, simulated: true } },
  ]) {
    await db.query('UPDATE jobs.keyword_order SET plan=$2 WHERE id=$1', [id, invalid])
    await assert.rejects(record([first]), denied)
  }
  await db.query('UPDATE jobs.keyword_order SET plan=$2,price=1,charged=1 WHERE id=$1', [id, plan])
  await assert.rejects(record([first]), denied)
  await db.query('UPDATE jobs.keyword_order SET price=0,charged=0 WHERE id=$1', [id])
  await assert.rejects(record([first], now - 1), denied)
  await assert.rejects(
    db.query(
      `SELECT jobs.record_keyword_adjustments(jsonb_populate_record(j,'{"state":"partial"}'),$2,$3)
       FROM jobs.keyword_order j WHERE j.id=$1`,
      [id, JSON.stringify([first]), now],
    ),
    denied,
  )
  for (const invalid of [null, first, [{ ...first, extra: true }], [first, first]]) {
    await assert.rejects(record(invalid), denied)
  }
  for (const change of [
    { id: randomUUID() },
    { taskId: randomUUID() },
    { tag: randomUUID() },
    { costUsd: '0.009' },
  ]) {
    await assert.rejects(record([{ ...first, ticket: { ...first.ticket, ...change } }]), denied)
  }
  for (const finalUsd of [
    0.001,
    null,
    '0',
    '-0.01',
    '0.008',
    '0.009',
    '1e-3',
    '0.0000000000000000001',
  ]) {
    await assert.rejects(record([first, { ...second, finalUsd }]), denied)
  }
  assert.equal(await record([]), 0)
  assert.equal(await record([first]), 1)
  await assert.rejects(record([second, { ...first, finalUsd: '0.0009' }]), denied)
  assert.equal(await record([first, second]), 1)
  assert.equal(await record([second, first], now + 1), 0)
  assert.equal((await db.query('UPDATE jobs.keyword_adjustment SET cost_usd=1')).rowCount, 0)
  assert.equal((await db.query('DELETE FROM jobs.keyword_adjustment')).rowCount, 0)
  const rows = await db.query(
    'SELECT cost_usd,checked_at FROM jobs.keyword_adjustment ORDER BY cost_usd',
  )
  assert.deepEqual(
    rows.rows,
    [first, second].map(({ finalUsd }) => ({ cost_usd: finalUsd, checked_at: String(now) })),
  )
  // 0.011 USD at the original 0.9 exchange rate rounds up to one cent for the entire order.
  const adjusted = await check('0.011', ['0.001', '0.002', '0.008'])
  assert.deepEqual(adjusted.findings, [])
  assert.equal(adjusted.orders[0]?.operatorCents, 1)
  assert.equal(adjusted.orders[0]?.walletCapturedCents, 0)
  assert.ok((await original()).findings.some((f) => f.issue === 'amount'))
  const stored = await db.query(
    `SELECT receipt,charged,
    (SELECT count(*)::int FROM billing.ledger_event WHERE source_id=$1) postings
    FROM jobs.keyword_order WHERE id=$1`,
    [id],
  )
  assert.deepEqual(stored.rows, [{ receipt, charged: 0, postings: 0 }])
  await db.query('DELETE FROM jobs.keyword_order WHERE id=$1', [id])
  assert.equal((await db.query('SELECT FROM jobs.keyword_adjustment')).rowCount, 0)
})
