// Search volume for phrases nobody saved: one preview, one purchase. The preview leaves nothing
// behind, the purchase saves the keywords and pays once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modifyKeywords } from '@crawlfoundry/core'
import type { Reply } from '../agent.ts'
import { buying, hosted, samePendingOrder, selfHosted } from '../purchases.ts'
import { run, supplier, town, towns } from './local-volume-fixture.ts'
import { researchShop } from '../research-purchases.ts'

const refused = ({ status, body }: Reply) => [status, body.error]
const issues = ({ body }: Reply) =>
  (body.fields as { path: string; issue: string }[] | undefined)?.map(({ path, issue }) => [path, issue])
const place = { market: 'DE', language: 'de' }

await test('a program buys figures for phrases in one step', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { a, owner } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const stored = async (table = 'data.keyword') => {
    const { rows } = await t.admin.query<{ n: number }>(
      `SELECT count(*)::integer AS n FROM ${table} WHERE workspace_id=$1`,
      [a],
    )
    return rows[0]?.n
  }
  const [known = assert.fail()] = await t.add(['rosen'])
  const wish = { ...place, phrases: ['Rosen', 'hochbeet bauen', 'hochbeet  Bauen'] }

  await suite.test('the preview names the price and saves nothing', async () => {
    const offer = await t.preview(program, wish)
    assert.partialDeepStrictEqual(offer, {
      ...{ state: 'ready', kind: 'keywords.data', payer: 'wallet', newKeywords: 1 },
      items: [{ item: 'keyword_metrics', quantity: 2 }],
    })
    // The same price as for saved ones.
    const saved = await t.preview(program, { keywordIds: [known] })
    assert.equal(saved.newKeywords, undefined)
    assert.deepEqual([await stored(), await stored('jobs.keyword_order')], [1, 1])
  })
  await suite.test('confirmed twice it saves, orders and pays once', async () => {
    const offer = await t.preview(program, wish)
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.equal(await stored(), 2)
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
    // Meanwhile nobody buys them again, by phrase or by ID.
    assert.partialDeepStrictEqual(await t.preview(program, wish), {
      ...{ state: 'nothing_to_buy', running: bought.runs },
    })
    await t.deliver(bought.runs[0] ?? assert.fail())
    const { items } = (
      await t.server.call(program, 'keywords_list', {
        filter: { search: 'hochbeet' },
        fields: ['phrase', 'volume', 'tracked'],
      })
    ).body.data as { items: { phrase: string; volume: number | null; tracked: boolean }[] }
    assert.deepEqual(
      items.map(({ phrase, tracked }) => [phrase, tracked]),
      [['hochbeet bauen', false]],
    )
    assert.ok(items[0]?.volume)
    assert.partialDeepStrictEqual(await t.preview(program, wish), {
      ...{ state: 'nothing_to_buy', reused: { count: 2 } },
    })
  })
  await suite.test('somebody was faster, so the price is asked again', async () => {
    const wish = { ...place, phrases: ['tomaten', 'gurken'] }
    const offer = await t.preview(program, wish)
    const second = await t.server.connect('api')
    await t.agree(second)
    const other = await t.preview(second, { ...place, phrases: ['tomaten'] })
    await t.confirm(second, other.previewId)
    const before = await stored()
    const late = await t.server.call(program, 'purchases_confirm', { previewId: offer.previewId })
    assert.deepEqual(refused(late), [409, 'conflict'])
    assert.equal(await stored(), before)
    assert.partialDeepStrictEqual(await t.preview(program, wish), { items: [{ quantity: 1 }] })
  })
  await suite.test('without a budget a person decides, and then it is saved', async () => {
    const poor = await t.server.connect('mcp')
    const offer = await t.preview(poor, { ...place, phrases: ['kürbis'] })
    assert.equal(offer.state, 'needs_approval')
    const before = await stored()
    const { approval, state } = await t.confirm(poor, offer.previewId)
    assert.deepEqual([state, await stored()], ['waiting_approval', before])
    const number = approval?.number ?? assert.fail()
    const { offerId, preview } = await t.people.price(owner, a, number)
    assert.deepEqual([preview.newKeywords, await stored()], [1, before])
    const { maximumCents, supplierUsd } = preview
    const consent = { offerId: offerId ?? assert.fail(), maximumCents, supplierUsd }
    await t.people.approve(owner, a, number, { ...consent, confirmed: true })
    assert.equal(await stored(), (before ?? 0) + 1)
  })
  await suite.test('who may not change keywords saves none by buying', async () => {
    const buyer = await t.server.connect('mcp', { rights: { keywords: ['read', 'buy'] } })
    const ask = (phrases: string[]) =>
      t.server.call(buyer, 'keyword_data_preview', { ...place, phrases })
    assert.deepEqual(refused(await ask(['paprika'])), [403, 'forbidden'])
    assert.equal((await ask(['rosen'])).status, 200)
  })
  await suite.test('country and language come from the website', async () => {
    // The same as with DE and de, so the phrase is the one that is already paid.
    const offer = await t.preview(program, { phrases: ['rosen', 'neuer begriff'] })
    assert.partialDeepStrictEqual(offer, { reused: { count: 1 }, newKeywords: 1 })
  })
  await suite.test('a wrong choice names its field', async () => {
    const wrong = async (input: object) =>
      issues(await t.server.call(program, 'keyword_data_preview', input))
    assert.deepEqual(await wrong({}), [['keywordIds', 'required']])
    assert.deepEqual(await wrong({ ...wish, keywordIds: [known] }), [['phrases', 'unrecognized_keys']])
    assert.deepEqual(await wrong({ keywordIds: [known], market: 'DE' }), [
      ['market', 'unrecognized_keys'],
    ])
  })
  await suite.test('the watched keyword of a phrase is meant', async () => {
    const [again = assert.fail()] = await t.add(['zwiebeln'])
    await t.server.call(program, 'keywords_save', {
      ...{ action: 'add', ...place, keywords: [{ phrase: 'zwiebeln' }] },
    })
    await modifyKeywords(t.app, owner, a, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: [again] },
        change: { type: 'status', status: 'researched' },
      },
    })
    const offer = await t.preview(program, { ...place, phrases: ['zwiebeln'] })
    assert.partialDeepStrictEqual(offer, { items: [{ quantity: 1 }] })
    await t.confirm(program, offer.previewId)
    const { rows } = await t.admin.query<{ id: string }>(
      `SELECT i->>'id' AS id FROM jobs.keyword_order o,jsonb_array_elements(o.plan#>'{quote,items}') i
       WHERE o.accepted_at IS NOT NULL AND i->>'id'=$1`,
      [again],
    )
    assert.equal(rows.length, 1)
  })
})

await test('positions of new phrases on an own account', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await selfHosted(resources))
  const program = await t.server.connect('api')
  await t.agree(program)
  const wish = { ...place, phrases: ['rosen', 'tulpen'], data: 'positions', depth: 20 }
  const offer = await t.preview(program, wish)
  assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'supplier', newKeywords: 2 })
  assert.ok(Number(offer.supplierUsd) > 0)
  const { runs } = await t.confirm(program, offer.previewId)
  assert.equal(runs.length, 1)
})

await test('the search volume of a town for new phrases', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await researchShop(resources)
  await towns(t)
  await t.admin.query(
    'UPDATE billing.supplier_agreement SET revoked_at=created_at WHERE revoked_at IS NULL',
  )
  await t.permit({
    products: ['keywordMetrics', 'keywordDiscovery', 'localKeywordMetrics'],
    uses: ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  await t.add(['garten'])
  const wish = { ...place, phrases: ['garten', 'zahnarzt'], data: 'local_volume', place: town }
  const offer = await t.preview(program, wish)
  assert.partialDeepStrictEqual(offer, { state: 'ready', newKeywords: 1, items: [{ quantity: 2 }] })
  const { runs } = await t.confirm(program, offer.previewId)
  const processor = run(t.worker, t.account, supplier().send)
  for (const id of runs) await processor.processOrder(id)
  const list = await t.server.call(program, 'keywords_list', {
    ...{ filter: { ...place, place: town }, fields: ['phrase', 'localVolume'] },
  })
  assert.equal(list.status, 200, list.text)
  const { items } = list.body.data as { items: { phrase: string; localVolume: number | null }[] }
  assert.ok(items.some(({ phrase, localVolume }) => phrase === 'zahnarzt' && localVolume !== null))
})
