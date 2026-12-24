// One due AI plan that cannot start must not hold back another customer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import { storeDocument } from '@crawlfoundry/core'
import { visibilityRuns, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup, type TestSystem } from '../setup.ts'
import { code } from './keyword-discovery-fixture.ts'

const day = 86400000
const common = {
  provider: 'openai',
  label: 'OpenAI',
  model: 'test-model',
  paid: true,
  webSearch: false,
  estimatedUsd: '0.01',
  maximumUsd: '0.05',
  eurPerUsd: '1',
  unitFeeUsd: null,
  priceVersion: 1,
  outputTokens: 100,
}
const paid = VisibilityOffer.parse({ ...common, profile: 'a'.repeat(64), maximumCents: 5 })
const operatorPaid = VisibilityOffer.parse({
  ...common,
  profile: 'b'.repeat(64),
  maximumCents: 0,
  payer: 'operator',
  externalMaximumCents: 5,
})

const fund = (t: TestSystem, org: string) =>
  t.admin.query('UPDATE billing.wallet SET balance=500 WHERE organization_id=$1', [org])
const claim = (t: TestSystem, offers = [paid, operatorPaid]) =>
  t.app.entry((tx) => visibilityRuns.claim(tx, offers))

async function planned(
  t: TestSystem,
  who: Principal,
  site: WorkspaceId,
  offer: VisibilityOffer,
  { runs = 1, dueAt = 1 } = {},
) {
  const doc = await storeDocument(t.app, who, site, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Räder',
    body: {
      kind: 'prompt',
      tracked: true,
      text: 'Welche Fahrräder bietet RadHaus an?',
      brand: 'RadHaus',
      market: 'DE',
      language: 'de',
    },
  })
  const consent = {
    prompt: doc.id,
    version: doc.version,
    profile: offer.profile,
    maximumCents: offer.maximumCents,
    priceVersion: offer.priceVersion!,
    confirmed: true,
  } as const
  const stored = await moduleCommand('visibility', t.app, who, site, (tx, s) =>
    visibilityRuns.schedule(
      tx,
      s,
      { ...consent, action: 'schedule', days: 1, runs, previous: null },
      offer.provider,
      offer,
    ),
  )
  assert.equal(stored, 'ok')
  const setDue = () =>
    t.admin.query('UPDATE data.visibility_plan SET next_at=$2 WHERE prompt=$1', [doc.id, dueAt])
  await setDue()
  return {
    prompt: doc.id,
    setDue,
    manual: () =>
      moduleCommand('visibility', t.app, who, site, (tx, scope) =>
        visibilityRuns.claim(tx, [], {
          scope,
          offer,
          input: { ...consent, action: 'run', request: randomUUID() },
        }),
      ),
    plan: async () => {
      const r = await t.admin.query<{ version: string; remaining: number; next_at: string | null }>(
        'SELECT version,remaining,next_at FROM data.visibility_plan WHERE prompt=$1',
        [doc.id],
      )
      return r.rows[0]!
    },
    runs: async () =>
      (await t.admin.query('SELECT FROM data.visibility_run WHERE prompt=$1', [doc.id])).rowCount,
  }
}

async function reserved(t: TestSystem, org: string) {
  const r = await t.admin.query<{ reserved: number; events: number; holds: number }>(
    `SELECT reserved::int,
       (SELECT count(*)::int FROM billing.ledger_event WHERE organization_id=$1 AND kind='reserve') AS events,
       (SELECT count(*)::int FROM billing.visibility_hold) AS holds
     FROM billing.wallet WHERE organization_id=$1`,
    [org],
  )
  return r.rows[0]!
}

// The disposable database counts as the example installation, which skips the
// sales rule. Refuse every reservation the way the rule does. The rule itself
// has its own tests, so this one holds for every version of it.
async function closeSales(t: TestSystem) {
  const r = await t.admin.query<{ definition: string }>(
    "SELECT pg_get_functiondef('billing.guard_purchase_reservation()'::regprocedure) AS definition",
  )
  await t.admin.query(`CREATE OR REPLACE FUNCTION billing.guard_purchase_reservation() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
    BEGIN RAISE insufficient_privilege; END $$`)
  return () => t.admin.query(r.rows[0]!.definition)
}

type Refusal = {
  name: string
  runs: number
  scheduled: string
  manual: string
  // Prepares the obstacle and returns the step that removes it.
  stop: (t: TestSystem) => Promise<() => Promise<unknown>>
  other?: VisibilityOffer
}
const refusals: Refusal[] = [
  {
    // Red before the migration: the claim fails with 23514 on every tick.
    name: 'no balance',
    runs: 1,
    scheduled: 'balance',
    manual: 'balance',
    stop: (t) => Promise.resolve(() => fund(t, t.fixture.org)),
  },
  {
    name: 'spending limit reached',
    runs: 3,
    scheduled: 'limit',
    manual: 'limit',
    stop: async (t) => {
      await fund(t, t.fixture.org)
      const id = randomUUID()
      await t.admin.query("INSERT INTO billing.budget VALUES($1,'organization',$2,'cents','daily',1)", [
        id,
        t.fixture.org,
      ])
      return () => t.admin.query('UPDATE billing.budget SET maximum=500 WHERE id=$1', [id])
    },
  },
  {
    // The trigger keeps new data at 200. Older data can still be above it.
    name: 'more than 200 tracked prompts',
    runs: 1,
    scheduled: 'quota',
    manual: 'quota',
    stop: async (t) => {
      await fund(t, t.fixture.org)
      await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER enforce_tracked_prompt_limit')
      await t.admin.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
         SELECT $1,gen_random_uuid(),'prompt','Altbestand',jsonb_build_object('kind','prompt','tracked',true,
           'text','Frage '||n,'brand','RadHaus','market','DE','language','de'),md5(n::text)||md5(n::text),1,1
         FROM generate_series(1,200) n`,
        [t.fixture.a],
      )
      await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER enforce_tracked_prompt_limit')
      return () =>
        t.admin.query(
          `UPDATE data.document SET body=body||'{"tracked":false}' WHERE workspace_id=$1 AND title='Altbestand'`,
          [t.fixture.a],
        )
    },
  },
  {
    name: 'no sales agreement',
    runs: 2,
    scheduled: 'conflict',
    manual: 'forbidden',
    stop: async (t) => {
      await fund(t, t.fixture.org)
      return closeSales(t)
    },
    // Every wallet sale is refused, so the other plan is paid by the operator.
    other: operatorPaid,
  },
]

await test('a plan that cannot start waits for its next date and lets others run', async (suite) => {
  for (const refusal of refusals)
    await suite.test(refusal.name, async () => {
      await using t = await setup()
      const { owner, other, org, foreignOrg, a, c } = t.fixture
      await fund(t, foreignOrg)
      const first = await planned(t, owner, a, paid, { runs: refusal.runs })
      const second = await planned(t, other, c, refusal.other ?? paid, { dueAt: 2 })
      const clear = await refusal.stop(t)
      const before = await first.plan()
      const started = Date.now()

      assert.equal(await claim(t), refusal.scheduled)
      const waiting = await first.plan()
      assert.deepEqual([waiting.version, waiting.remaining], [before.version, refusal.runs])
      const next = Number(waiting.next_at)
      assert.ok(next > started && next <= Date.now() + day)
      assert.equal(next % day, 1)
      assert.equal(await first.runs(), 0)
      assert.deepEqual(await reserved(t, org), { reserved: 0, events: 0, holds: 0 })

      const ticket = await claim(t)
      assert.ok(ticket && typeof ticket !== 'string')
      assert.equal(ticket.prompt, second.prompt)
      assert.equal(await claim(t), null)

      // A person still gets the reason at once and the plan stays untouched.
      if (refusal.manual === 'forbidden') assert.equal(await code(first.manual), 'forbidden')
      else assert.equal(await first.manual(), refusal.manual)
      assert.deepEqual(await first.plan(), waiting)
      assert.equal(await first.runs(), 0)

      // Solving the cause alone buys nothing. The next date runs once.
      await clear()
      assert.equal(await claim(t), null)
      await first.setDue()
      const resumed = await claim(t)
      assert.ok(resumed && typeof resumed !== 'string')
      assert.deepEqual([resumed.prompt, resumed.maximumCents], [first.prompt, paid.maximumCents])
      assert.equal(await claim(t), null)
      assert.equal(await first.runs(), 1)
      const after = await first.plan()
      assert.equal(after.remaining, refusal.runs - 1)
      assert.equal(after.next_at === null, refusal.runs === 1)
      const money = await reserved(t, org)
      assert.deepEqual([money.reserved, money.events], [paid.maximumCents, 1])
    })
})

await test('a manual run starts as before and leaves the plan alone', async () => {
  await using t = await setup()
  await fund(t, t.fixture.org)
  const first = await planned(t, t.fixture.owner, t.fixture.a, paid, { runs: 2 })
  const before = await first.plan()
  const ticket = await first.manual()
  assert.ok(ticket && typeof ticket !== 'string')
  assert.deepEqual(await first.plan(), before)
  // The open answer blocks a second purchase and is skipped by the scheduler.
  assert.equal(await first.manual(), 'busy')
  assert.equal(await claim(t), null)
  assert.deepEqual(await first.plan(), before)
})

await test('a real privilege error is not taken for a closed sale', async () => {
  await using t = await setup()
  await fund(t, t.fixture.org)
  const first = await planned(t, t.fixture.owner, t.fixture.a, paid)
  const before = await first.plan()
  await t.admin.query(`CREATE OR REPLACE FUNCTION billing.guard_purchase_reservation() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
    BEGIN RAISE insufficient_privilege USING MESSAGE='permission denied for table ledger_event'; END $$`)
  await assert.rejects(claim(t), (error: unknown) => {
    assert.ok(error instanceof Error && error.cause instanceof Error)
    assert.equal('code' in error.cause && error.cause.code, '42501')
    return true
  })
  assert.deepEqual(await first.plan(), before)
  assert.equal(await first.runs(), 0)
})

await test('a second price version in the offers does not block a due plan', async () => {
  await using t = await setup()
  const { other, foreignOrg, c } = t.fixture
  await fund(t, foreignOrg)
  await t.admin.query('UPDATE billing.wallet SET price_version=2 WHERE organization_id=$1', [foreignOrg])
  const current = { ...paid, priceVersion: 2 }
  const plan = await planned(t, other, c, current)
  // Equal profiles and prices, so the order of the offers must not matter.
  const ticket = await claim(t, [paid, current, paid])
  assert.ok(ticket && typeof ticket !== 'string')
  assert.deepEqual([ticket.prompt, ticket.priceVersion], [plan.prompt, 2])
})
