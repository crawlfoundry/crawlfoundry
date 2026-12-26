// On which ways bought data may leave an installation. Crawl Foundry states it from its
// agreement with the supplier, the installation checks the signature and keeps every change.
// Two real databases, one relay on loopback, no purchases outside.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { DataUse, LinkUses } from '@crawlfoundry/contracts/connect-link'
import { connectLinks } from '@crawlfoundry/database'
import { contexts, identity, signed, verified } from '../../packages/core/src/connect-relay/signature.ts'
import { linkedInstallation, secret, straight } from './connect-linked-fixture.ts'

const base = ['wallet', 'connect', 'app', 'export']
const products = ['keywordMetrics', 'organic']
const nobody = () => assert.fail('Nothing is bought here')
type Row = {
  product: string
  stated_at: number
  uses: string[]
  until: number | null
  signature: string
}

async function linked(stack: AsyncDisposableStack, agreed: string[]) {
  const t = await linkedInstallation(stack, products, nobody, agreed)
  const kept = async () =>
    (
      await t.own.admin.query<Row>(
        'SELECT product,stated_at::float8,uses,until::float8,signature FROM billing.connect_use ORDER BY product,stated_at',
      )
    ).rows
  const latest = async (product: string) => (await kept()).findLast((row) => row.product === product)
  const uses = async (product: string) => (await latest(product))?.uses
  // What the relay answers, changed on its way by somebody who has its key or has not.
  const rewrite = (change: (uses: LinkUses['uses']) => LinkUses['uses']) => {
    t.wire.line = async (action, forward) => {
      const answer = await forward()
      if (action !== 'uses') return answer
      const { reply, key } = (await answer.json()) as {
        reply: { nonce: string; at: number; body: LinkUses }
        key: string
      }
      const next = { ...reply, body: { uses: change(reply.body.uses) } }
      return Response.json({ reply: next, key, signature: signed(secret, contexts.reply, next) })
    }
  }
  return { ...t, kept, latest, uses, rewrite }
}

await test('the relay states what the agreement allows', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await linked(stack, [...base, 'api', 'mcp'])

  await suite.test('for every product it sells, signed', async () => {
    const rows = await t.kept()
    assert.deepEqual(await t.uses('organic'), ['api', 'export', 'mcp'])
    assert.deepEqual(await t.uses('keywordMetrics'), ['api', 'export', 'mcp'])
    // Without an agreement the answer is a clear no.
    assert.deepEqual(await t.uses('area'), [])
    for (const { product, stated_at: at, uses, until, signature } of rows) {
      const use: DataUse = { link: t.link, product, at, uses, until }
      assert.ok(verified(secret.publicKey, contexts.use, use, signature), product)
    }
  })
  await suite.test('only a change is kept', async () => {
    const before = await t.kept()
    await t.refresh()
    await t.upkeep()
    assert.deepEqual(await t.kept(), before)
    await t.agree([...base, 'api'])
    await t.refresh()
    assert.deepEqual(await t.uses('organic'), ['api', 'export'])
    assert.equal((await t.kept()).length, before.length + products.length)
  })
  await suite.test('the end of the agreement travels along', async () => {
    const end = Date.now() + 86_400_000
    await t.agree([...base, 'mcp'], end)
    await t.refresh()
    assert.partialDeepStrictEqual(await t.latest('organic'), { uses: ['export', 'mcp'], until: end })
    await t.agree(null)
    await t.refresh()
    assert.partialDeepStrictEqual(await t.latest('organic'), { uses: [], until: null })
  })
  await suite.test('no row is changed or removed', async () => {
    for (const change of [
      "UPDATE billing.connect_use SET uses='{mcp}'",
      'DELETE FROM billing.connect_use',
    ])
      await assert.rejects(t.own.admin.query(change), { code: '55000' })
  })
  await suite.test('only the key of a link learns about it', async () => {
    const store = connectLinks.relayStore(t.cloudDb)
    const { rows } = await t.cloud.admin.query<{ installation: string; key: string }>(
      `SELECT g.installation,c.key_hash AS key FROM billing.connect_grant g JOIN billing.connect_credential c ON c.grant_id=g.id
       WHERE g.id=$1`,
      [t.link],
    )
    const caller = { link: t.link, epoch: randomUUID(), ...rows[0]! }
    assert.deepEqual(await store.uses(caller, []), [])
    for (const wrong of [
      { link: randomUUID() },
      { installation: randomUUID() },
      { key: 'a'.repeat(64) },
    ])
      await assert.rejects(store.uses({ ...caller, ...wrong }, []), connectLinks.Denied)
  })
})

await test('the installation believes only what Crawl Foundry signed for it', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await linked(stack, base)
  const before = await t.kept()
  assert.deepEqual(await t.uses('organic'), ['export'])
  const wider = (use: DataUse, change: Partial<DataUse> = {}) => ({
    ...use,
    ...{ at: use.at + 1000, uses: ['api', 'mcp'] },
    ...change,
  })
  const ignored = async (change: (use: DataUse, signature: string) => LinkUses['uses'][number]) => {
    t.rewrite((uses) => uses.map(({ use, signature }) => change(use, signature)))
    const { issue } = await t.refresh()
    assert.equal(issue, null)
    assert.deepEqual(await t.kept(), before)
  }
  const by = (key: typeof secret, use: DataUse) => ({ use, signature: signed(key, contexts.use, use) })

  await suite.test('a changed statement, a foreign key and another link count for nothing', async () => {
    await ignored((use, signature) => ({ use: wider(use), signature }))
    await ignored((use) => by(identity(), wider(use)))
    await ignored((use) => by(secret, wider(use, { link: randomUUID() })))
    // Signed for another purpose.
    await ignored((use) => ({ use: wider(use), signature: signed(secret, contexts.right, wider(use)) }))
  })
  await suite.test('an older statement does not come back', async () => {
    await ignored((use) => by(secret, wider(use, { at: 1 })))
    t.rewrite((uses) => uses.map(({ use }) => by(secret, wider(use))))
    await t.refresh()
    assert.deepEqual(await t.uses('organic'), ['api', 'mcp'])
  })
  await suite.test('a way of a later relay does no harm', async () => {
    t.rewrite((uses) =>
      uses.map(({ use }) => by(secret, wider(use, { at: use.at + 5000, uses: ['api', 'stream'] }))),
    )
    await t.refresh()
    assert.deepEqual(await t.uses('organic'), ['api', 'stream'])
  })
})

await test('a relay from before states nothing, and the link works on', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await linked(stack, [...base, 'api', 'mcp'])
  const { rows } = await t.own.admin.query<{ at: number }>(
    'SELECT status_at::float8 AS at FROM billing.connect_local',
  )
  const before = await t.kept()
  t.wire.line = (action, forward) =>
    action === 'uses' ? Promise.resolve(Response.json({ error: 'invalid' }, { status: 400 })) : forward()
  await t.agree(base)
  const { view, issue } = await t.refresh()
  assert.deepEqual([issue, view.link?.state, view.reachable], [null, 'active', true])
  assert.ok((view.link?.contactAt ?? 0) > (rows[0]?.at ?? Infinity))
  assert.deepEqual(await t.kept(), before)
  t.wire.line = straight
  await t.refresh()
  assert.deepEqual(await t.uses('organic'), ['export'])
})
