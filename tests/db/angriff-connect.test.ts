// Connect as an attacker sees it: statements that arrive late, a link that ends in the middle of a
// purchase, and a second installation that asks for what another one has bought.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { DataUse, LinkUses } from '@crawlfoundry/contracts/connect-link'
import { connectInstallation, connectLinks } from '@crawlfoundry/database'
import { contexts, signed } from '../../packages/core/src/connect-relay/signature.ts'
import type { Program } from '../agent.ts'
import { base, connectShop } from '../connect-shop.ts'
import { access, hash, key, role } from './connect-link-fixture.ts'
import { linkedInstallation, secret, straight } from './connect-linked-fixture.ts'

const nobody = () => assert.fail('Nothing is bought here')
const everything = [...base, 'api', 'mcp']

await test('a statement that arrives late never opens what a newer one closed', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await linkedInstallation(stack, ['keywordMetrics', 'organic'], nobody, base)
  const newest = async () => {
    const { rows } = await t.own.admin.query<{ uses: string[] }>(
      "SELECT uses FROM billing.connect_use WHERE product='organic' ORDER BY stated_at DESC LIMIT 1",
    )
    return rows[0]?.uses
  }
  // What Crawl Foundry signed at one moment, delivered at another.
  const stated = (at: number, uses: string[]): LinkUses => ({
    uses: ['organic', 'keywordMetrics'].map((product) => {
      const use: DataUse = { link: t.link, product, at, uses, until: null }
      return { use, signature: signed(secret, contexts.use, use) }
    }),
  })
  const deliver = async (at: number, uses: string[]) => {
    t.wire.line = async (action, forward) => {
      const answer = await forward()
      if (action !== 'uses') return answer
      const { reply, key: by } = (await answer.json()) as { reply: object; key: string }
      const next = { ...reply, body: stated(at, uses) }
      return Response.json({ reply: next, key: by, signature: signed(secret, contexts.reply, next) })
    }
    assert.equal((await t.refresh()).issue, null)
    t.wire.line = straight
  }
  const now = Date.now()

  await suite.test('two contacts at once, the slower one with the older statement', async () => {
    await deliver(now + 1000, [])
    // The same again. Nothing changed, but it is the newest word.
    await deliver(now + 5000, [])
    await deliver(now + 3000, ['api', 'mcp'])
    assert.deepEqual(await newest(), [])
    await deliver(now + 6000, ['api', 'mcp'])
    assert.deepEqual(await newest(), ['api', 'mcp'])
  })
  await suite.test('a recorded reply is worth nothing', async () => {
    let recorded = ''
    t.wire.line = async (action, forward) => {
      const answer = await forward()
      if (action === 'uses') recorded = await answer.clone().text()
      return answer
    }
    await t.refresh()
    assert.ok(recorded)
    await deliver(now + 7000, [])
    t.wire.line = (action, forward) =>
      action === 'uses' ? Promise.resolve(new Response(recorded)) : forward()
    await t.refresh()
    t.wire.line = straight
    assert.deepEqual(await newest(), [])
  })
  await suite.test('an ended link takes no more statements', async () => {
    await t.end()
    await connectInstallation.storeUses(t.own.app, t.link, stated(now + 9000, ['api', 'mcp']))
    await t.upkeep()
    assert.deepEqual(await newest(), [])
  })
})

await test('a link that ends in the middle of a purchase', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['api', 'mcp'])
  const { linked } = t
  const { cloud } = linked
  const by = await role(stack, cloud.urls.app, cloud.epoch)
  const { org, owner } = cloud.fixture
  const me = await access(cloud.admin, org, owner.subject)
  const ids = await t.add(['blumen', 'rosen'])
  const ready = async (who: Program) => {
    const offer = t.data(PurchasePreview, await t.figures(who, ids))
    assert.equal(offer.state, 'ready')
    return offer.previewId
  }
  const untouched = async (before: object) => {
    assert.deepEqual([t.asked, await linked.wallet(), await linked.held()], [[], before, 0])
  }

  await suite.test('confirmed ten times at once it is one order', async () => {
    const who = await t.program('api')
    const previewId = await ready(who)
    const answers = await Promise.all(Array.from({ length: 10 }, () => t.confirm(who, previewId)))
    const runs = new Set(answers.flatMap((answer) => answer.runs))
    assert.equal(runs.size, 1)
    const before = await linked.wallet()
    const [order] = runs
    await linked.agree(base)
    await linked.refresh()
    assert.notEqual(await t.deliver(order ?? assert.fail()), 'completed')
    await untouched(before)
    await linked.agree(everything)
    await linked.refresh()
  })
  await suite.test('an empty balance at the payer', async () => {
    const who = await t.program('mcp')
    const previewId = await ready(who)
    const { runs } = await t.confirm(who, previewId)
    const { balance } = await linked.wallet()
    const set = (cents: number) =>
      cloud.admin.query('UPDATE billing.wallet SET balance=$1 WHERE organization_id=$2', [cents, org])
    await cloud.admin.query('ALTER TABLE billing.wallet DISABLE TRIGGER USER')
    await set(0)
    assert.notEqual(await t.deliver(runs[0] ?? assert.fail()).catch(() => 'failed'), 'completed')
    assert.deepEqual([t.asked, (await linked.wallet()).balance], [[], 0])
    await set(balance)
    await cloud.admin.query('ALTER TABLE billing.wallet ENABLE TRIGGER USER')
    await linked.upkeep()
  })
  await suite.test('the payer ends it, the installation has not heard yet', async () => {
    const who = await t.program('api')
    const early = await ready(who)
    const { runs } = await t.confirm(who, early)
    const before = await linked.wallet()
    await by(owner, 'billing.connect_link_change($1,$2,$3,$4,$5,$6,$7)', [
      ...[...me, linked.link],
      ...['end', null, null],
    ])
    assert.notEqual(await t.deliver(runs[0] ?? assert.fail()).catch(() => 'failed'), 'completed')
    assert.deepEqual([t.asked, await linked.wallet()], [[], before])
    // Now it has. Whatever a price from a moment ago still says, nothing is bought.
    await linked.refresh()
    const late = t.data(PurchasePreview, await t.figures(who, ids))
    const confirmed = await t.server.rest(
      ...([who, 'POST', `/api/v1/sites/${linked.own.fixture.a}/purchases`] as const),
      { previewId: late.previewId },
    )
    for (const run of (confirmed.body.data as { runs?: string[] } | undefined)?.runs ?? [])
      assert.notEqual(await t.deliver(run).catch(() => 'failed'), 'completed')
    const again = await t.server.rest(
      ...([who, 'POST', `/api/v1/sites/${linked.own.fixture.a}/purchases`] as const),
      { previewId: early },
    )
    assert.deepEqual((again.body.data as { runs: string[] }).runs, runs)
    await linked.upkeep()
    await untouched(before)
  })
})

await test('another installation learns nothing about foreign purchases', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['api', 'mcp'])
  const { linked } = t
  const { cloud } = linked
  const who = await t.program('mcp')
  const { previewId } = t.data(PurchasePreview, await t.figures(who, await t.add(['blumen'])))
  const { runs } = await t.confirm(who, previewId)
  const [operation] = runs
  assert.ok(operation)
  assert.equal(await t.deliver(operation), 'completed')

  // A second installation with a link of its own to the same Crawl Foundry.
  const by = await role(stack, cloud.urls.app, cloud.epoch)
  const { org, owner } = cloud.fixture
  const [id, installation, epoch] = [randomUUID(), randomUUID(), randomUUID()]
  await by(undefined, 'billing.connect_pair_open($1)', [
    { id, installation, epoch, ...key('other'), challenge: hash('v'), origin: 'https://b.example' },
  ])
  await by(owner, 'billing.connect_pair_decide($1,$2,$3,$4,$5,$6,$7,$8)', [
    ...(await access(cloud.admin, org, owner.subject)),
    ...[id, true, 1000, null, 'Fremd'],
  ])
  const made = await by<{ id: string }>(undefined, 'billing.connect_pair_collect($1,$2,$3)', [
    ...[id, hash('v'), hash('other')],
  ])
  const store = connectLinks.relayStore(linked.cloudDb)
  const other = { link: made.id, installation, epoch, key: hash('other') }
  assert.notEqual(other.link, linked.link)
  assert.equal(await store.sale(other, operation), null)
  assert.deepEqual(await store.partRead(other, operation, 1), { state: 'unknown' })
  assert.equal(await store.partTask(other, operation, 1, 'x'), null)
  // With the ID of the foreign link the own key fits nothing.
  const stolen = { ...other, link: linked.link }
  for (const ask of [
    () => store.sale(stolen, operation),
    () => store.partRead(stolen, operation, 1),
    () => store.uses(stolen, []),
    () => store.status(stolen, []),
  ])
    await assert.rejects(ask, connectLinks.Denied)
  // Its own statement names only itself, and says nothing about accounts.
  const offers = [{ product: 'organic', supplier: 'dataforseo', accountHash: 'a'.repeat(64) }]
  const said = await store.uses(other, offers)
  assert.deepEqual(
    said.map(({ link, product, uses }) => [link, product, uses]),
    [[other.link, 'organic', []]],
  )
})
