import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { z } from 'zod'
import type { TrendRows, TrendView } from '@crawlfoundry/contracts/agent/search-trends'
import { evaluationShop, place, read, refused } from '../evaluations.ts'
import { storeTrend } from '../trend-rows.ts'

// Monthly searches over years and the season behind them.
type Rows = z.infer<typeof TrendRows>
type View = z.infer<typeof TrendView>
const monthOf = (name: string) => Number(name.slice(0, 4)) * 12 + Number(name.slice(5))
const span = (from: string, to: string) => monthOf(to) - monthOf(from) + 1

await test('courses over years name the season and when to prepare', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('mcp')
  const api = await t.server.connect('api')
  await t.agree(program)
  // The list alone has short columns.
  const trends = (input: { view: string; [name: string]: unknown }) =>
    t.server.call(program, 'trends_get', { ...(input.view === 'list' && { fields: ['all'] }), ...input })
  const phrases = ['Gartenhaus', 'gartenbank ganzjährig', 'unbekannt xyz']
  const { offer } = await t.buy(program, 'trends', { ...place, phrases })
  assert.deepEqual(
    offer.items.map(({ item, quantity }) => [item, quantity]),
    [['search_trend', 3]],
  )
  assert.equal(t.supplier.orders.length, 1)

  await suite.test('the list says what to do', async () => {
    const { items } = read<Rows>(await trends({ view: 'list' }))
    assert.deepEqual(items.map(({ phrase }) => phrase).sort(), [...phrases].sort())
    const row = items.find(({ phrase }) => phrase === 'Gartenhaus') ?? assert.fail()
    assert.deepEqual([row.season, row.strongMonths, row.average], ['strong', [6, 5, 7], 400])
    const month = (name: string | null) => Number(name?.slice(5))
    assert.deepEqual([row.prepareFrom, row.onlineBy, row.startsIn, row.peaksIn].map(month), [2, 4, 5, 6])
    const now = new Date().toISOString().slice(0, 7)
    assert.ok(row.startsIn && row.startsIn >= now)
    assert.ok(row.advice)
    const steady = items.find(({ phrase }) => phrase.includes('ganzjährig'))
    assert.partialDeepStrictEqual(steady, { season: 'none', advice: 'any_time', startsIn: null })
    // Nobody searches for it. Stored as well, so it is not bought again.
    const nothing = items.find(({ phrase }) => phrase.includes('unbekannt'))
    assert.partialDeepStrictEqual(nothing, { season: 'unknown', average: null, yearChange: null })
    assert.equal((await t.price(program, 'trends', { ...place, phrases })).state, 'nothing_to_buy')
  })
  await suite.test('it is filtered by season, month and words', async () => {
    const names = async (input: object) =>
      read<Rows>(await trends({ view: 'list', ...input })).items.map(({ phrase }) => phrase)
    assert.deepEqual(await names({ season: 'strong' }), ['Gartenhaus'])
    assert.deepEqual(await names({ peakMonth: 6 }), ['Gartenhaus'])
    assert.deepEqual(await names({ peakMonth: 12 }), [])
    assert.deepEqual(await names({ q: 'BANK' }), ['gartenbank ganzjährig'])
    assert.deepEqual(await names({ market: 'AT' }), [])
    const { items } = read<Rows>(await trends({ view: 'list', season: 'strong' }))
    assert.deepEqual(await names({ advice: items[0]?.advice }), ['Gartenhaus'])
    assert.equal((await names({ sort: '-average' }))[0], 'Gartenhaus')
    // A season comes first, a phrase nobody searches for last.
    assert.deepEqual(await names({ sort: 'urgency' }), phrases)
  })
  await suite.test('a list shows the year, the plan and how many need attention', async () => {
    await storeTrend(t.admin, t.fixture.a, 'gartenhaus neu', (_, year) => (year % 2 ? 100 : 200))
    const all = read<Rows>(await trends({ view: 'list', q: 'gartenhaus' }))
    const row = all.items.find(({ phrase }) => phrase === 'Gartenhaus') ?? assert.fail()
    assert.deepEqual([row.monthIndex.length, row.monthIndex[5], row.keywordId], [12, 300, null])
    // Three months to prepare and three months of season within the next twelve.
    const months = row.plan.map(({ kind, from, to }) => [kind, span(from, to)] as const)
    const count = (wanted: string) =>
      months.reduce((sum, [kind, length]) => sum + (kind === wanted ? length : 0), 0)
    assert.deepEqual([count('prepare'), count('season')], [3, 3])
    const { counts } = all
    assert.deepEqual([counts.all, counts.soon], [2, row.soon ? 1 : 0])
    assert.ok(row.soon || row.advice !== 'prepare')
    const soon = read<Rows>(await trends({ view: 'list', q: 'gartenhaus', soon: true }))
    assert.deepEqual([soon.items.length, soon.counts], [counts.soon, counts])
    const growing = read<Rows>(await trends({ view: 'list', q: 'gartenhaus', growing: true }))
    assert.deepEqual([growing.items.length, growing.counts], [counts.growing, counts])
    assert.ok(growing.items.every(({ yearChange }) => (yearChange ?? 0) >= 5))
    // The saved keyword of the same phrase, whatever its spelling.
    const [id] = await t.add(['gartenhaus'])
    const known = read<Rows>(await trends({ view: 'list', q: 'gartenhaus' }))
    assert.deepEqual(known.items.map(({ keywordId }) => keywordId).sort(), [id, null].sort())
    await t.admin.query(`DELETE FROM data.search_trend WHERE phrase='gartenhaus neu'`)
  })
  await suite.test('one course has its years, its index and every month', async () => {
    const { items } = read<Rows>(await trends({ view: 'list', q: 'gartenhaus' }))
    const id = items[0]?.trendId ?? assert.fail()
    const reply = await trends({ view: 'one', trendId: id })
    assert.ok(reply.text.length < 12_000, String(reply.text.length))
    const found = read<View>(reply)
    assert.equal(found.months.length, 48)
    assert.deepEqual([found.index.length, found.index[5]?.value], [12, 300])
    const whole = found.years.filter(({ months }) => months === 12)
    assert.ok(whole.length >= 3 && whole.every((year) => year.average === 400 && year.peakMonth === 6))

    const at = (rest: string) => `/api/v1/sites/${t.fixture.a}/search-trends${rest}`
    const file = read<{ rows: number }>(await t.server.rest(api, 'GET', at('/export?format=csv')))
    assert.equal(file.rows, 3)
    assert.equal((await t.server.rest(api, 'DELETE', at('/' + id))).status, 200)
    assert.deepEqual(refused(await trends({ view: 'one', trendId: id })), [404, 'not_found'])
    // What lies in the trash is not there for a purchase either.
    const again = await t.price(program, 'trends', { ...place, phrases })
    assert.equal(again.items[0]?.quantity, 1)
    assert.equal((await t.server.rest(api, 'POST', at(`/${id}/restore`), {})).status, 200)
    assert.equal(read<View>(await trends({ view: 'one', trendId: id })).phrase, 'Gartenhaus')
  })
  await suite.test('the upgrade rewrites only changed averages, once', async () => {
    const sql = readFileSync('packages/database/migrations/library_local_review.sql', 'utf8')
    const upgrade = /DO \$averages\$.*?END \$averages\$;/su.exec(sql)?.[0]
    assert.ok(upgrade)
    const add = (phrase: string) => storeTrend(t.admin, t.fixture.a, phrase, () => 10)
    const full = await add('vollständig')
    const gap = await add('lücke')
    const short = await add('kurz')
    const same = await add('unverändert')
    const values = Array.from({ length: 12 }, (_, i) => ({
      month: i ? `2026-${String(i + 1).padStart(2, '0')}` : '2025-12',
      volume: i ? 10 : 130,
    }))
    for (const [id, months, average] of [
      [gap, [{ month: '2025-11', volume: 999 }, ...values], 20],
      [short, [values[0], values[11]], 70],
      [same, values.map(({ month }) => ({ month, volume: 10 })), 10],
    ] as const)
      await t.admin.query('UPDATE data.search_trend SET months=$2,average=$3 WHERE id=$1', [
        id,
        JSON.stringify(months),
        average,
      ])
    const rows = async () =>
      (
        await t.admin.query<{ id: string; average: number; version: string }>(
          `SELECT id,average::int,ctid::text AS version FROM data.search_trend
           WHERE id=ANY($1::uuid[]) ORDER BY id`,
          [[full, gap, short, same]],
        )
      ).rows
    const before = await rows()
    await t.admin.query(upgrade)
    const after = await rows()
    assert.deepEqual(
      after.map((row) => row.average),
      [10, 10, 10, 10],
    )
    assert.deepEqual(
      after.filter((row, i) => row.version !== before[i]?.version).map((row) => row.id),
      [gap, short].sort(),
    )
    await t.admin.query(upgrade)
    assert.deepEqual(await rows(), after)
  })
  await suite.test('phrases without figures by rule are refused before they cost anything', async () => {
    const wrong = async (phrase: string) =>
      refused(await t.ask(program, 'trends', { ...place, phrases: [phrase] }))
    for (const phrase of ['site:rival.example holz', 'a '.repeat(11).trim(), 'x'.repeat(81)])
      assert.deepEqual(await wrong(phrase), [400, 'invalid_request'], phrase)
  })
})
