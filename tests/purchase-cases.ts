import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { digest, updateService } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import type { Program, Reply } from './agent.ts'
import { dayLimit } from './db/daily-limit-fixture.ts'
import type { Buying } from './purchases.ts'

type Case = {
  // The same preview as an address and as a tool.
  path: string
  tool: string
  action?: string
  // Describes something nobody bought before, so every call has a price.
  wish: () => Promise<object>
  // Lets the worker send and collect what a purchase ordered.
  work: (runs: string[]) => Promise<unknown>
  // How many orders have reached the supplier.
  sent: () => number
}
// The finished runs that updates_list names in one area. The tool itself holds back the last
// five seconds, so that no entry is skipped.
export async function finished(t: Buying, program: Program, area: AgentArea) {
  const actor: Principal = {
    ...{ kind: program.channel, digest: digest(program.token), client: '' },
    ...{ area, right: 'read', resource: t.server.origin + program.address },
  }
  const { items } = await updateService(t.app, 0).events(actor, t.fixture.org, { kinds: ['run'] })
  return items.map(({ id }) => id)
}
const refused = ({ status, body }: Reply) => [status, body.error]

// What holds for every purchase by a program that the balance of a Cloud pays.
export async function purchaseCases(
  suite: TestContext,
  t: Buying,
  { path, tool, action, wish, work, sent }: Case,
) {
  const { a, b, org, owner } = t.fixture
  const program = await t.server.connect('mcp')
  const ask = async (who: Program, input?: object) => {
    const body = input ?? (await wish())
    return t.ask(who, path, tool, who.channel === 'mcp' ? { ...(action && { action }), ...body } : body)
  }
  const price = async (who = program, input?: object) => t.data(PurchasePreview, await ask(who, input))
  const reserved = async () => (await t.wallet())?.reserved
  const confirm = (previewId: string | null) =>
    t.server.call(program, 'purchases_confirm', { previewId })
  async function question() {
    const offer = await price()
    assert.deepEqual([offer.state, offer.reason], ['needs_approval', 'no_budget'])
    const asked = await t.confirm(program, offer.previewId)
    assert.equal(asked.state, 'waiting_approval')
    assert.match(asked.approval?.url ?? '', /\/approvals\/\d+$/)
    return { id: offer.previewId, number: asked.approval?.number ?? assert.fail() }
  }

  await suite.test('without a budget a person decides', async () => {
    const no = await question()
    await t.people.decline(owner, a, no.number)
    assert.equal((await t.confirm(program, no.id)).state, 'declined')
    const late = await question()
    await t.admin.query('UPDATE jobs.agent_offer SET open_until=asked_at+1 WHERE id=$1', [late.id])
    assert.equal((await t.confirm(program, late.id)).state, 'expired')
    assert.deepEqual([await reserved(), sent()], [0, 0])

    const yes = await question()
    const { offerId, preview } = await t.people.price(owner, a, yes.number)
    await t.people.approve(owner, a, yes.number, {
      ...{ offerId: offerId ?? assert.fail(), maximumCents: preview.maximumCents },
      ...{ supplierUsd: preview.supplierUsd, confirmed: true },
    })
    const bought = await t.confirm(program, yes.id)
    assert.equal(bought.state, 'accepted')
    await work(bought.runs)
    assert.deepEqual([await reserved(), sent() > 0], [0, true])
  })

  await t.agree(program)
  await suite.test('a preview lasts five minutes', async () => {
    const { state, previewId } = await price()
    assert.equal(state, 'ready')
    await t.admin.query('UPDATE jobs.agent_offer SET expires_at=created_at+1 WHERE id=$1', [previewId])
    const late = await confirm(previewId)
    assert.deepEqual(refused(late), [410, 'detail_expired'])
    // A price is no detail of a run.
    assert.equal(late.body.title, 'No longer available')
    assert.equal(await reserved(), 0)
  })
  await suite.test('too little balance says what is missing', async () => {
    // Something else holds the whole balance for a moment.
    const other = randomUUID()
    const { balance } = (await t.wallet()) ?? assert.fail()
    await t.admin.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,$4,2,$5)", [
      ...[org, other, owner.subject, balance, Date.now()],
    ])
    const poor = await price()
    assert.deepEqual([poor.state, poor.missingCents], ['insufficient_funds', poor.maximumCents])
    await t.admin.query("SELECT billing.purchase_settle($1,'audit',$2,0,$3)", [org, other, Date.now()])
  })
  await suite.test('the daily limit of the organization holds for programs', async () => {
    const limit = dayLimit({ app: t.app, db: t.admin, owner, org })
    const early = await price()
    await limit.set(1000)
    // Other purchases of today have used all of it.
    await t.admin.query(`INSERT INTO billing.counter AS c(budget,"window",consumed)
      SELECT id,floor(extract(epoch FROM clock_timestamp())/86400)::text,maximum FROM billing.budget
      WHERE kind='organization' AND unit='cents' AND period='daily'
      ON CONFLICT (budget,"window") DO UPDATE SET consumed=excluded.consumed-c.reserved`)
    assert.equal((await price()).state, 'limit_reached')
    assert.deepEqual(refused(await confirm(early.previewId)), [409, 'limit_reached'])
    assert.equal(await reserved(), 0)
    await limit.set(100_000)
  })
  await suite.test('a connection that ended sends nothing', async () => {
    const leaving = await t.server.connect('api')
    await t.agree(leaving)
    const before = sent()
    const bought = await t.confirm(leaving, (await price(leaving)).previewId)
    assert.equal(bought.state, 'accepted')
    await t.server.end(leaving)
    await work(bought.runs)
    assert.deepEqual([sent(), await reserved()], [before, 0])
  })
  await suite.test('another website stays closed', async () => {
    const input = await wish()
    const reader = await t.server.connect('api')
    assert.notEqual((await t.send(reader, path, input, b)).status, 200)
    assert.notEqual((await ask(program, { ...input, site: b })).status, 200)
  })
  await suite.test('without an agreement for programs nothing is offered', async () => {
    const early = await price()
    // The new agreement knows the app only.
    await t.admin.query(`WITH old AS (UPDATE billing.supplier_agreement SET revoked_at=created_at
        WHERE revoked_at IS NULL RETURNING *)
      INSERT INTO billing.supplier_agreement SELECT (jsonb_populate_record(NULL::billing.supplier_agreement,to_jsonb(old)||jsonb_build_object(
        'id',gen_random_uuid(),'revoked_at',NULL,'uses',ARRAY['app','wallet','report','export','reuse']))).* FROM old`)
    assert.deepEqual(refused(await ask(program)), [403, 'not_shared'])
    assert.notEqual((await confirm(early.previewId)).status, 200)
    assert.equal(await reserved(), 0)
  })
}
