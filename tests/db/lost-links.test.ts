// A lost link is lost in every list: in what came and went, among the links and in the numbers
// beside them. Numbers that count different things say so.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { buy, date, linking } from './market-lists-fixture.ts'

type Row = Record<string, unknown>
type Table = { items: Row[]; counts: Record<string, number>; total?: number; note: string | null }

await test('the saved lists and the overview agree about a lost link', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const referrer = (domain: string, links: number, first = date(300)) => ({
    ...{ domain, links, rank: 400, first },
  })
  const kept = [referrer('blog.example', 20), referrer('verein.example', 4)]
  const gone = referrer('magazin.example', 3, date(600))
  const fresh = referrer('stadtblatt.example', 2, date(5))
  const totals = (links: number, domains: number, brokenPages: number) => ({
    ...{ delivery: 'purchase', total: 1 },
    report: { type: 'linkTotals', rows: [{ links, domains, rank: 300, brokenPages }] },
  })
  await buy(t, a, 'linkReport', 32, linking([...kept, gone]))
  await buy(t, a, 'linkReport', 2, linking([...kept, fresh]))
  await buy(t, a, 'linkReport', 2, totals(26, 3, 1))
  await buy(t, a, 'linkReport', 2, {
    ...{ delivery: 'purchase', total: 1 },
    report: {
      type: 'linkPages',
      rows: [{ url: 'https://garten.example/', links: 26, domains: 3, rank: 300, status: 200 }],
    },
  })
  const link = (from: string, rest: object = {}) => ({
    ...{ from, to: 'https://garten.example/hochbeet', anchor: 'Hochbeet', follow: true },
    ...{ first: date(300), lost: null, ...rest },
  })
  const links = [
    link('https://blog.example/tipps'),
    link('https://magazin.example/hochbeet', { first: date(600), lost: date(10) }),
    link('https://stadtblatt.example/ausflug', { first: date(5) }),
  ]
  await buy(t, a, 'marketLinks', 2, { delivery: 'purchase', total: links.length, links })
  const mcp = await server.connect('mcp')
  const ask = async (view: string, input: Row = {}) => {
    const { body } = await server.call(mcp, 'backlinks_list', { site: a, view, ...input })
    assert.ok(body.data, view + JSON.stringify(body))
    return body.data as Table
  }

  await suite.test('a link the list itself names as gone is not active', async () => {
    const { items } = await ask('links', { filter: 'lost' })
    assert.deepEqual(
      items.map(({ from, state }) => [from, state]),
      [['https://magazin.example/hochbeet', 'lost']],
    )
    const all = await ask('links')
    assert.deepEqual(all.counts, { all: 3, new: 1, lost: 1, follow: 3, broken: 0 })
    assert.equal(all.items[0]?.first !== undefined, true)
  })

  await suite.test('a lost domain names the page that linked and its target', async () => {
    const { items } = await ask('changes', { period: '1m', state: 'lost' })
    assert.deepEqual(
      items.map(({ domain, from, to, first }) => [domain, from, to, first]),
      [
        [
          ...['magazin.example', 'https://magazin.example/hochbeet'],
          ...['https://garten.example/hochbeet', date(600)],
        ],
      ],
    )
    const { rows } = await linkInsightService(t.app).changes(owner, a, { of: 'domains' })
    assert.deepEqual(
      rows.map(({ state, domain, from }) => [state, domain, from]),
      [
        ['new', 'stadtblatt.example', 'https://stadtblatt.example/ausflug'],
        ['lost', 'magazin.example', 'https://magazin.example/hochbeet'],
      ],
    )
  })

  await suite.test('the overview compares the same lists as what came and went', async () => {
    const { body } = await server.call(mcp, 'backlinks_get', { site: a, period: '1m' })
    const { changes, before } = body.data as Row
    assert.deepEqual(changes, {
      ...{ from: date(32), to: date(2), newDomains: 1, lostDomains: 1 },
      ...{ newLinks: null, lostLinks: null },
    })
    assert.equal((body.period as { to: string }).to, date(2))
    // One overview alone has nothing to compare with, and the answer says so.
    assert.equal(before, null)
    assert.partialDeepStrictEqual(body.missing, [{ fields: ['before'], reason: 'no_comparison' }])
    await buy(t, a, 'linkReport', 20, totals(29, 3, 1))
    const { body: again } = await server.call(mcp, 'backlinks_get', { site: a, period: '1m' })
    assert.partialDeepStrictEqual(again.data, {
      totals: { links: 26, day: date(2) },
      before: { links: 29, day: date(20) },
    })
  })

  await suite.test('a number that counts something else says so', async () => {
    const domains = await ask('domains')
    assert.equal(domains.items.length, 4)
    assert.equal(domains.note, 'These 4 linking domains include 1 lost, 3 still link.')
    assert.match(
      (await ask('links')).note ?? '',
      /backlinks_get counts 26 links .* this saved list names 2\./,
    )
    assert.match((await ask('pages')).note ?? '', /counts 1 broken pages .* names 0\./)
    assert.equal((await ask('domains', { authorityMin: 10 })).note, null)
  })
})
