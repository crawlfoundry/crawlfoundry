import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CheckScope } from '@crawlfoundry/contracts/domain-checks'
import {
  checkLines,
  checkMaximumUsd,
  nextRequest,
  received,
  type HeldModules,
} from '../../packages/core/src/domain-check-plan.ts'
import { decimal, units } from '../../packages/core/src/amount.ts'

const scope = CheckScope.parse({
  modules: [
    { module: 'links', rows: 10_000 },
    { module: 'referrers', rows: 10_000 },
    { module: 'linkTotals', rows: 1 },
  ],
})
const sizes: Record<string, number> = { linkTotals: 1, referrers: 1930, links: 48_200 }

// Plays a supplier. factor changes what it charges, fail ends it after some requests.
function play(factor = 1n, fail = Infinity, tokens = true, wanted = scope, held: HeldModules = {}) {
  const maximumUsd = checkMaximumUsd(wanted, held)
  let committed = 0n
  const sent = []
  for (;;) {
    const next = nextRequest(wanted, held, { committedUsd: decimal(committed), maximumUsd })
    if (!next || 'stop' in next) return { sent, held, committed, maximumUsd, stop: next?.stop }
    const { request } = next
    if (sent.length === fail) return { sent, held, committed, maximumUsd, stop: 'failed' }
    sent.push(request)
    const total = sizes[request.module]!
    const rows = Math.min(request.rows, total - (request.position?.offset ?? 0))
    const base = units('0.024') + units('0.000036') * BigInt(rows)
    committed += base * factor
    held = received(held, request, {
      received: rows,
      total,
      ...(tokens && request.module === 'links' && { token: 'weiter-' + sent.length }),
    })
  }
}

await test('a check asks for every page once and stops at the end of each list', () => {
  const run = play()
  assert.equal(run.stop, undefined)
  assert.deepEqual(
    run.sent.map((r) => r.module + r.page),
    [
      'linkTotals1',
      'referrers1',
      'referrers2',
      ...Array.from({ length: 10 }, (_, i) => 'links' + (i + 1)),
    ],
  )
  assert.equal(run.sent[2]!.rows, 930)
  assert.deepEqual(run.sent[4]!.position, { offset: 1000, token: 'weiter-4' })
  assert.equal(run.held.links!.received, 10_000)
  // The unknown list was priced in full, only the delivered part was bought.
  assert.ok(run.committed < units(run.maximumUsd))
})

await test('the agreed ceiling holds even when the supplier charges more', () => {
  for (const factor of [1n, 2n, 3n, 50n]) {
    const run = play(factor)
    const last = run.sent.at(-1)!
    // Every request was covered when it left. Only its own excess can exceed the ceiling.
    const before = run.committed - (units('0.024') + units('0.000036') * BigInt(last.rows)) * factor
    assert.ok(before + units(last.maximumUsd) <= units(run.maximumUsd))
    if (factor > 2n) assert.equal(run.stop, 'ceiling')
  }
})

await test('a failure keeps the pages and more can be loaded behind them', () => {
  const run = play(1n, 7)
  assert.equal(run.stop, 'failed')
  assert.equal(run.held.links!.received, 4000)
  const rest = checkLines(scope, run.held)
  assert.deepEqual(rest, [
    { id: 'links.request', quantity: 6, unitPrice: '0.024' },
    { id: 'links.row', quantity: 6000, unitPrice: '0.000036' },
  ])
  const again = play(1n, Infinity, true, scope, run.held)
  assert.deepEqual(
    [again.sent[0]!.page, again.sent[0]!.position?.offset, again.sent.length],
    [5, 4000, 6],
  )
})

await test('without a token a list ends where the offset ends', () => {
  const all = CheckScope.parse({ modules: [{ module: 'links', rows: 48_200 }] })
  const run = play(1n, Infinity, false, all)
  assert.equal(run.stop, 'reach')
  assert.equal(run.held.links!.received, 21_000)
  assert.deepEqual(checkLines(all, run.held), [])
  assert.equal(play(1n, Infinity, true, all).held.links!.received, 48_200)
})

await test('a short page ends the list, whatever total it names', () => {
  const [request] = play(1n, 5).sent.filter((r) => r.module === 'links')
  const held = received({}, request!, { received: 12, total: 900 })
  assert.equal(
    nextRequest(CheckScope.parse({ modules: [{ module: 'links', rows: 1000 }] }), held, {
      committedUsd: '0',
      maximumUsd: '1',
    }),
    null,
  )
})
