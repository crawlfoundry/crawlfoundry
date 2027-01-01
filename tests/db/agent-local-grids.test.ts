// Programs follow a running grid and read its days, but only what the supplier lets them have.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { without, type Reply } from '../agent.ts'
import { buying, shareable } from '../purchases.ts'
import { rateScope } from '../../packages/core/src/keyword-quote.ts'
import { at, minute, morning, selfhost, single } from './area-run-fixture.ts'

type Rows = { items: Record<string, unknown>[] }
const rowsOf = ({ body }: Reply) => (body.data as Rows).items

await test('a program follows a run, reads its days and opens one task', async () => {
  await using resources = new AsyncDisposableStack()
  const own = await selfhost(resources)
  const { app, worker, admin, fixture, a, b, source } = own
  await shareable(admin, own.epoch, 'selfhost', rateScope(source.rates), ['area'])
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture },
    options: { providers: { keywordRates: source.rates } },
    source: () => assert.fail('No keyword order here'),
  })
  const program = await t.server.connect('mcp')
  const ask = async (tool: string, args: object, minutes = 20) => {
    let answer: Reply | undefined
    await at(morning + minutes * minute, own.setClock, async () => {
      answer = await t.server.call(program, tool, args)
    })
    return answer ?? assert.fail()
  }
  const gridId = await own.start({ ...single, keywords: ['garden', 'roses'] }, 1)
  // Nine points per keyword. Seven have the website first, two end without a result.
  own.supplier.found = 7
  await at(morning + minute, own.setClock, () => own.tick(1))
  const waiting = await ask('local_get', { view: 'progress', gridId, limit: 50 }, 2)
  assert.partialDeepStrictEqual(waiting.body.data, { open: true, done: 0, checks: 18 })
  assert.equal(rowsOf(waiting).length, 18)
  assert.partialDeepStrictEqual(rowsOf(waiting)[9], { phrase: 'roses', deviceName: 'mobile', index: 0 })
  assert.ok(rowsOf(waiting).every(({ state, rank }) => state === 'pending' && rank === null))
  assert.equal((await ask('local_get', { view: 'progress', gridId, site: b })).status, 404)

  own.supplier.ready = true
  await at(morning + 10 * minute, own.setClock, () => own.tick(12))
  const reader = await t.server.connect('mcp', { rights: without('local', 'buy') })
  for (const view of ['grid', 'runs']) {
    const full = await ask('local_get', { view, gridId })
    assert.match(JSON.stringify(full.body.data), /"chargedCents":/)
    const limited = await t.server.call(reader, 'local_get', { view, gridId })
    assert.equal(limited.status, 200, limited.text)
    assert.match(JSON.stringify(limited.body.data), /"state":/)
    if (view === 'grid') {
      assert.partialDeepStrictEqual(limited.body.data, {
        approvedPerRunCents: null,
        approvedTotalCents: null,
        lastRun: { chargedCents: null },
      })
    } else {
      const runs = rowsOf(limited)
      assert.ok(runs.length)
      for (const run of runs) assert.equal(run.chargedCents, null)
    }
  }
  const days = () => ask('local_get', { view: 'days', surface: 'organic', period: '7d' })
  const read = await days()
  assert.equal(read.status, 200, read.text)
  assert.equal(rowsOf(read).length, 1)
  assert.partialDeepStrictEqual(rowsOf(read)[0], { keywords: 2, series: 2, clicks: null })
  const suggested = await ask('local_get', { view: 'suggestions', search: 'garden' })
  assert.equal(suggested.status, 200, suggested.text)

  const measured = await ask('local_get', { view: 'measurements', period: '7d' })
  const measurementId = String(rowsOf(measured)[0]?.id)
  const task = () => ask('local_save', { action: 'task', measurementId })
  const [first, second] = [await task(), await task()]
  assert.partialDeepStrictEqual(first.body.data, { status: 'created' }, first.text)
  assert.partialDeepStrictEqual(second.body.data, { status: 'same' }, second.text)
  assert.equal((await ask('local_save', { action: 'task', measurementId, site: b })).status, 404)

  // A run from before the account was stored with it stays in the app.
  await admin.query('UPDATE jobs.area_run SET account_hash=NULL WHERE workspace_id=$1', [a])
  const hidden = await days()
  assert.deepEqual([hidden.status, hidden.body.error], [403, 'not_shared'])
})
