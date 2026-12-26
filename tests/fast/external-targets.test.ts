import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ExternalTargets } from '@crawlfoundry/contracts/external-links'
import { externalTargets } from '@crawlfoundry/core/worker'

await test('external addresses are kept once, without queries and with packed pages', () => {
  const everywhere = 'https://social.example/garten'
  const targets = Array.from({ length: 5000 }, (_, page) => [
    everywhere,
    ...(page % 2 ? ['https://shop.example/a?id=' + page, 'https://shop.example/a?id=x' + page] : []),
  ])
  const results = new Map([
    [everywhere, { state: 'ok' as const, status: 200 }],
    ['https://shop.example/a?id=1', { state: 'ok' as const, status: 200 }],
    ['https://shop.example/a?id=3', { state: 'broken' as const, status: 404 }],
  ])
  const list = externalTargets(targets, results)
  assert.deepEqual(list[0], [everywhere, 3, 200, 5000, [0, 4999]])
  // The worst answer of the variants stands for the address.
  assert.deepEqual(list[1]?.slice(0, 4), ['https://shop.example/a', 0, 404, 2500])
  assert.deepEqual(list[1]?.[4].slice(0, 6), [1, 1, 3, 3, 5, 5])
  assert.equal(list.length, 2)
})

await test('the list of a large website stays within its bounds', () => {
  // The worst case of five thousand pages: the most addresses and a hundred links per page.
  const targets = Array.from({ length: 5000 }, (_, page) =>
    Array.from(
      { length: 100 },
      (_, i) => 'https://ziel-' + ((page * 37 + i * 101) % 25_000) + '.example/seite',
    ),
  )
  const list = externalTargets(targets, new Map())
  ExternalTargets.parse(list)
  assert.equal(list.length, 20_000)
  assert.ok(JSON.stringify(list).length < 8_388_608)
  assert.ok(list.every(([, state, status]) => state === 4 && status === null))
})
