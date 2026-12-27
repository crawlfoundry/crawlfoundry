import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { PackageId } from '@crawlfoundry/contracts/access'
import { AgentId } from '@crawlfoundry/contracts/agents'
import {
  areaScheduleService,
  automationService,
  importKeywords,
  scheduleService,
} from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { startTask } from '@crawlfoundry/core/tasks'
import { agents, purchaseCover, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'

await test('whoever may buy learns whether the balance covers a price, not the balance', async () => {
  await using t = await setup()
  const { owner, editor, reader, org, a, b } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=730 WHERE organization_id=$1', [org])
  const cover = (who: Principal, needed: number, site = a) =>
    moduleCommand('keywords', t.app, who, site, (tx, s) => purchaseCover(tx, s, needed))

  // The billing sees the balance, everyone else only what a price needs.
  assert.deepEqual(await cover(owner, 500), { opened: true, availableCents: 730, coveredCents: 500 })
  assert.deepEqual(await cover(owner, 900), { opened: true, availableCents: 730, coveredCents: 730 })
  assert.deepEqual(await cover(editor, 500), { opened: true, availableCents: null, coveredCents: 500 })
  assert.deepEqual(await cover(editor, 900), { opened: true, availableCents: null, coveredCents: 500 })
  await t.admin.query('UPDATE app.membership SET billing=true WHERE user_id=$1', [editor.subject])
  assert.equal((await cover(editor, 900)).availableCents, 730)
  await assert.rejects(cover(reader, 1), { code: 'forbidden' })
  // Only for the website of the request, never for another one or a negative price.
  for (const args of [`'${b}'::uuid,1`, `'${a}'::uuid,-1`, 'NULL,1', `'${a}'::uuid,NULL`])
    await assert.rejects(
      moduleCommand('keywords', t.app, editor, a, (tx) =>
        tx.execute(sql.raw(`SELECT billing.purchase_cover(${args})`)),
      ),
      { code: 'forbidden' },
    )
})

await test('previews show a manager without billing the price and whether it fits, not the balance', async () => {
  await using t = await setup()
  const { owner, editor, org, a } = t.fixture
  const funds = (cents: number) =>
    t.admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [org, cents])
  await funds(5000)
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  const rates = exampleRates({ priceVersion: 3, validUntil: Date.now() + 90 * 86_400_000 })
  await importKeywords(t.app, owner, a, {
    market: 'DE',
    language: 'de',
    engine: 'google',
    source: 'manual',
    list: null,
    device: 'desktop',
    location: null,
    tracked: true,
    maximumCents: 0,
    entries: ['rosen', 'tulpen'].map((phrase) => ({ phrase, topic: null })),
  })
  const getRates = () => rates
  const plans = scheduleService(t.app, { automation: automationService(t.app, getRates), getRates })
  const costs = (who: Principal) =>
    plans.preview(who, a, {
      tool: 'tracking',
      scope: { kind: 'tracking', depth: 100, filter: 'all', protect: true },
    })
  assert.partialDeepStrictEqual(await costs(owner), { availableCents: 5000, problems: [] })
  assert.partialDeepStrictEqual(await costs(editor), { availableCents: null, problems: [] })
  const area = async (who: Principal) =>
    areaScheduleService(t.app, () => rates).preview(who, a, {
      config: {
        location: 'Berlin Mitte',
        market: 'DE',
        language: 'de',
        engine: 'google',
        center: { lat: 52.51, lon: 13.4 },
        radiusM: 2000,
        grid: 'ring9',
        keywords: ['gärtnerei'],
        devices: ['mobile'],
        depth: 10,
      },
      cadence: 'weekly',
      maximumRuns: 2,
    } as never)
  // The window for new keywords asks by count, before any quote exists.
  const measure = async (who: Principal) =>
    (await rankingService(t.app, rates).measurePrice(who, a, { count: 2, depth: 100 })).offer
  assert.partialDeepStrictEqual(await measure(owner), { availableCents: 5000, blocked: null })
  assert.partialDeepStrictEqual(await measure(editor), { availableCents: null, blocked: null })
  const paid = await area(owner)
  assert.equal(paid.availability?.availableCents, 5000)
  const own = await area(editor)
  assert.deepEqual([own.reason, own.maximumCents], [null, paid.maximumCents])
  assert.equal(own.availability?.availableCents, null)
  await funds(0)
  assert.partialDeepStrictEqual(await costs(editor), { availableCents: null, problems: ['balance'] })
  await funds(1)
  assert.partialDeepStrictEqual(await area(editor), {
    reason: 'balance',
    availability: { availableCents: null, reason: 'balance' },
  })
  assert.partialDeepStrictEqual(await measure(editor), { availableCents: null, blocked: 'balance' })
})

await test('a task offer names a round amount instead of the balance', async () => {
  await using t = await setup()
  const { owner, editor, org, a } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=230 WHERE organization_id=$1', [org])
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  await t.app.write(owner, (tx) =>
    agents.configureAgent(tx, org, {
      agentId: AgentId.parse(randomUUID()),
      type: 'strategist',
      workspaceId: a,
      name: null,
      instructions: '',
      workTypes: [],
      pace: 'daily',
      state: 'active',
      budgetCents: 500,
      model: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model: 'cf-agent-1' } },
    }),
  )
  const { rows } = await t.admin.query<{ id: string }>(
    `INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4) RETURNING id`,
    [a, owner.subject, 'audit:' + randomUUID(), Date.now()],
  )
  const offer = (who: Principal) =>
    startTask(t.app, who, a, PackageId.parse(rows[0]?.id), { quote: true })
  assert.partialDeepStrictEqual(await offer(owner), { maximumCents: 230, availableCents: 230 })
  assert.partialDeepStrictEqual(await offer(editor), { maximumCents: 200, availableCents: 200 })
})
