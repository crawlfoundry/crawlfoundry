// What else a program buys through Connect: figures for a research, a schedule for rankings.
// Every price is in euros, because the connected organization pays from its balance.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PreviewedSchedule } from '@crawlfoundry/contracts/agent/automation'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { base, closed, connectShop, refused } from '../connect-shop.ts'
import { clock } from '../keyword-supplier.ts'
import { buying } from '../purchases.ts'
import { linkedInstallation } from './connect-linked-fixture.ts'

const cents = ({ items }: PurchasePreview) =>
  100 *
  items.reduce(
    (sum, { quantity, unitPrice, fee }) => sum + quantity * Number(unitPrice) + Number(fee ?? 0),
    0,
  )

await test('a program buys figures for a research through Connect', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const metricDate = clock(-45 * 86_400_000)
  const t = await connectShop(stack, ['api', 'mcp'], metricDate)
  const { linked } = t
  const program = await t.program('mcp')
  const started = await t.server.call(program, 'research_start', {
    ...{ action: 'start', seeds: ['Blumen'], market: 'DE', language: 'de' },
  })
  assert.equal(started.status, 200, started.text)
  await t.research()
  const ask = (body: object) =>
    t.server.call(program, 'research_preview', { action: 'research', run: 1, ...body })

  for (const [wish, item, path] of [
    [{ data: 'metrics' }, 'keyword_metrics', 'metrics'],
    [{ data: 'related', methods: ['related'], rows: 10 }, 'related_searches', 'related'],
  ] as const)
    await suite.test(wish.data, async () => {
      const before = await linked.wallet()
      const offer = t.data(PurchasePreview, await ask(wish))
      assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'connect', supplierUsd: null })
      assert.equal(offer.items[0]?.item, item)
      // The lines add up to the price, so they are in the same currency.
      const sum = cents(offer)
      assert.ok(sum <= offer.maximumCents && offer.maximumCents - sum < 1, String(sum))
      const { runs } = await t.confirm(program, offer.previewId)
      await t.research()
      assert.deepEqual(t.asked.splice(0), [path])
      await linked.upkeep()
      const after = await linked.wallet()
      assert.ok(after.balance < before.balance && after.balance >= before.balance - offer.maximumCents)
      assert.equal(after.reserved, 0)
      assert.equal((await linked.sale(runs[0] ?? assert.fail())).state, 'completed')
      const again = t.data(PurchasePreview, await ask(wish))
      assert.equal(again.state, 'nothing_to_buy')
      assert.deepEqual([again.previewId, again.maximumCents, again.items], [null, 0, []])
      if (wish.data === 'metrics') {
        const measured = new Date(metricDate).toISOString()
        assert.deepEqual(again.reused, {
          count: offer.items[0]?.quantity,
          oldestAt: measured,
          newestAt: measured,
        })
      }
    })
  await suite.test('the program reads them as long as the agreement lasts', async () => {
    const read = async () => {
      const { status, text } = await t.server.call(program, 'research_get', { view: 'keywords', run: 1 })
      assert.equal(status, 200, text)
      return /"volume":[1-9]/.test(text)
    }
    const rival = { data: 'competitor', domain: 'rival.example', rows: 10 }
    assert.equal(await read(), true)
    assert.equal(t.data(PurchasePreview, await ask(rival)).state, 'ready')
    await linked.agree([...base, 'api'])
    await linked.refresh()
    assert.equal(await read(), false)
    assert.deepEqual(refused(await ask(rival)), closed)
  })
})

await test('every search and check Crawl Foundry sells has its price in euros', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['api', 'mcp'])
  const program = await t.program('api')
  const wish = { phrases: ['gartenhaus'], market: 'DE', language: 'de' }
  for (const [path, body] of [
    ['/serp-lookups/preview', wish],
    ['/serp-history/preview', wish],
    ['/search-trends/preview', wish],
    ['/bulk-checks/preview', { targets: ['blumen.example'], market: 'DE', language: 'de' }],
    ['/domain-checks/previews', { domain: 'blumen.example' }],
  ] as const) {
    const offer = t.data(PurchasePreview, await t.send(program, path, body))
    assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'connect', supplierUsd: null }, path)
    // Shown unit prices are rounded up to a millionth of a euro.
    assert.ok(offer.maximumCents > 0 && cents(offer) <= offer.maximumCents + 0.001, path)
  }
  const { rows } = await t.admin.query(
    "SELECT FROM data.discovery_task WHERE kind<>'collect' AND state<>'quoted'",
  )
  assert.equal(rows.length, 0)
  const rivals = await t.send(program, '/competitors/previews', { domains: ['blumen.example'] })
  const offer = t.data(PurchasePreview, rivals)
  assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'connect', supplierUsd: null })
  assert.ok(Math.abs(cents(offer) - offer.maximumCents) <= offer.items.length + 1)
})

await test('REST and MCP show the same shortfall for a Connect check', async () => {
  await using stack = new AsyncDisposableStack()
  const { own, worker, connectionKey } = await linkedInstallation(
    stack,
    ['keywordMetrics', 'organic', 'marketLinks', 'visibility'],
    () => assert.fail('A preview must not send a question'),
    [...base, 'api', 'mcp'],
  )
  const { app, admin, fixture } = own
  const t = await buying(stack, {
    ...{ app, worker, admin, fixture, options: { connectionKey } },
    source: () => assert.fail('No keyword order here'),
  })
  const wish = { question: 'Welche Blumen blühen?', assistants: ['chatgpt'], brand: 'Garten' }
  await admin.query("UPDATE billing.connect_local SET status=jsonb_set(status,'{availableCents}','0')")
  for (const channel of ['api', 'mcp'] as const) {
    const program = await t.server.connect(channel)
    await t.agree(program)
    const reply =
      channel === 'api'
        ? await t.send(program, '/ai/checks/preview', wish)
        : await t.server.call(program, 'ai_preview', { action: 'check', ...wish })
    const offer = t.data(PurchasePreview, reply)
    assert.ok(offer.maximumCents > 0)
    assert.partialDeepStrictEqual(offer, {
      ...{ state: 'insufficient_funds', payer: 'connect', supplierUsd: null },
      ...{ availableCents: 0, missingCents: offer.maximumCents, previewId: null },
    })
  }
})

await test('a program plans rankings that are bought through Connect', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, ['mcp'])
  const wish = {
    ...{ kind: 'rankings', rhythm: { frequency: 'weekly' }, limits: { perMonthCents: 500 } },
    site: t.fixture.a,
  }
  await t.add(['blumen', 'rosen'])
  const program = await t.program('mcp')
  const { previewId, purchase } = t.data(
    PreviewedSchedule,
    await t.server.call(program, 'schedules_preview', wish),
  )
  assert.partialDeepStrictEqual(purchase, { state: 'ready', payer: 'connect', supplierUsd: null })
  const bought = t.data(Purchase, await t.server.call(program, 'purchases_confirm', { previewId }))
  assert.equal(bought.state, 'accepted')
  assert.ok(bought.scheduleId)
  const other = await t.program('api')
  const reply = await t.send(other, '/schedules/preview', { ...wish, site: undefined })
  assert.deepEqual(refused(reply), closed)
})
