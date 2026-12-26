// Search volume named by phrase or by ID is the same data: two prices never buy a keyword twice,
// and nothing is saved for a program that lost the right or never may have the data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentConnections } from '@crawlfoundry/core'
import type { Program, Reply } from '../agent.ts'
import { buying, hosted } from '../purchases.ts'

const place = { market: 'DE', language: 'de' }
const refused = ({ status, body }: Reply) => [status, body.error]

await test('two prices for the same keyword buy it once', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { a, org, owner } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const buy = (who: Program, previewId: string | null) =>
    t.server.call(who, 'purchases_confirm', { previewId })
  const count = async (table: string, where = 'true') => {
    const { rows } = await t.admin.query<{ n: number }>(
      `SELECT count(*)::integer AS n FROM ${table} WHERE workspace_id=$1 AND ${where}`,
      [a],
    )
    return rows[0]?.n ?? assert.fail()
  }
  const bought = () => count('jobs.keyword_order', 'accepted_at IS NOT NULL')
  const saved = () => count('data.keyword')

  // The second price names one keyword of the first in another way.
  const pairs: Record<string, (n: number, fresh: object) => Promise<[object, object]>> = {
    'by phrase and by ID': async (n, fresh) => [
      { ...place, ...fresh, phrases: [`begriff ${n}`] },
      { ...fresh, keywordIds: await t.add([`begriff ${n}`]) },
    ],
    'alone and beside a new one': async (n, fresh) => {
      const keywordIds = await t.add([`rose ${n}`])
      return [
        { ...fresh, keywordIds },
        { ...place, ...fresh, phrases: [`rose ${n}`, `neue rose ${n}`] },
      ]
    },
    'alone and beside a saved one': async (n, fresh) => {
      const [one = assert.fail(), two = assert.fail()] = await t.add([`tulpe ${n}`, `nelke ${n}`])
      return [
        { ...fresh, keywordIds: [one] },
        { ...fresh, keywordIds: [one, two] },
      ]
    },
    'in two spellings': (n, fresh) =>
      Promise.resolve([
        { ...place, ...fresh, phrases: [`Kaktus ${n}`] },
        { ...place, ...fresh, phrases: [`kaktus  ${n}`, `neuer kaktus ${n}`] },
      ]),
  }
  let n = 0
  for (const [name, pair] of Object.entries(pairs))
    for (const fresh of [{}, { fresh: true }])
      for (const turned of [false, true])
        await suite.test(
          `${name}${'fresh' in fresh ? ', fresh' : ''}${turned ? ', turned' : ''}`,
          async () => {
            // The phrase is priced before anybody saves it, so both are ready.
            const inputs: object[] = []
            const offers = []
            for (const input of await pair(++n, fresh)) {
              inputs.push(input)
              offers.push(await t.preview(program, input))
            }
            if (turned) offers.reverse()
            assert.deepEqual(
              offers.map(({ state }) => state),
              offers.map(() => 'ready'),
              JSON.stringify([inputs, offers]),
            )
            const before = [await bought(), (await t.wallet())?.reserved ?? 0] as const
            const [first, second] = offers
            const one = await buy(program, first?.previewId ?? null)
            assert.equal(one.status, 200, one.text)
            const words = await saved()
            const late = await buy(program, second?.previewId ?? null)
            assert.deepEqual(refused(late), [409, 'conflict'], late.text)
            assert.equal(await bought(), before[0] + 1)
            assert.equal((await t.wallet())?.reserved, before[1] + (first?.maximumCents ?? 0))
            assert.equal(await saved(), words)
          },
        )

  await suite.test('at the same moment', async () => {
    const wishes = [['efeu', 'moos'], ['efeu'], ['moos', 'farn']]
    const offers = []
    for (const phrases of wishes) offers.push(await t.preview(program, { ...place, phrases }))
    const before = await bought()
    const answers = await Promise.all(offers.map(({ previewId }) => buy(program, previewId)))
    const good = answers.filter(({ status }) => status === 200)
    assert.ok(good.length > 0)
    const { rows } = await t.admin.query<{ phrase: string; orders: number }>(
      `SELECT k.phrase,count(*)::integer AS orders FROM jobs.keyword_order o,
         jsonb_array_elements(o.plan#>'{quote,items}') i JOIN data.keyword k ON k.id=(i->>'id')::uuid
       WHERE o.accepted_at IS NOT NULL AND k.phrase=ANY($1) GROUP BY 1`,
      [['efeu', 'moos', 'farn']],
    )
    assert.ok(
      rows.every(({ orders }) => orders === 1),
      JSON.stringify(rows),
    )
    assert.equal(await bought(), before + good.length)
  })

  await suite.test('who loses the right to change keywords buys no new ones', async () => {
    const other = await t.server.connect('mcp')
    await t.agree(other)
    const offer = await t.preview(other, { ...place, phrases: ['ahorn'] })
    assert.equal(offer.state, 'ready')
    await agentConnections.changeConnection(t.app, owner, org, other.connection.id, {
      rights: { ...other.connection.rights, keywords: ['read', 'buy'] },
    })
    const before = [await saved(), await bought()]
    const late = await buy(other, offer.previewId)
    assert.deepEqual(refused(late), [403, 'forbidden'], late.text)
    assert.deepEqual([await saved(), await bought()], before)
    // What was saved before stays open to a program that only buys.
    const known = await t.preview(other, { keywordIds: await t.add(['birke']) })
    assert.equal((await buy(other, known.previewId)).status, 200)
  })
})

await test('new phrases need the same licence as saved ones', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources, ['app', 'wallet', 'report', 'export', 'reuse'])
  const t = await buying(resources, installation)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const ask = (input: object) => t.server.call(program, 'keyword_data_preview', input)
  const known = await ask({ keywordIds: await t.add(['rosen']) })
  const fresh = await ask({ ...place, phrases: ['hochbeet'] })
  const mixed = await ask({ ...place, phrases: ['rosen', 'hochbeet'] })
  assert.notEqual(known.status, 200, known.text)
  assert.deepEqual(refused(fresh), refused(known))
  assert.deepEqual(refused(mixed), refused(known))
})
