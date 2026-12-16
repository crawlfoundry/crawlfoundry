import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarket, inScope } from '../../apps/web/src/market-data.ts'
import { RowError } from '../../apps/web/src/delimited.ts'

const scope = {
  kind: 'domainSnapshot',
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
} as const
const meta = {
  date: '2026-03-30',
  source: 'Catalogue',
  origin: 'snapshot',
  partial: true,
  depth: 20,
} as const
const target = 'https://shop.example/garden'

await test('domain CSV keeps paid, organic, absent, unknown and zero distinct', () => {
  const body = parseMarket(
    [
      'keyword;position;url;absolute;volume;difficulty;branded;paid_position;paid_url;traffic;ai;snippet;local',
      '"Bäume; Rosen";7;' + target + ';10;0;0;false;;;0;own;absent;other',
      'Tulpen;-;;;;;;1;' + target + ';;;;present',
      'Blüte;;;;;;;-;;;;;',
    ].join('\n'),
    scope,
    meta,
  )
  assert.ok(body?.kind === 'domainSnapshot')
  const [a, b, c] = body.rows
  assert.equal(a?.phrase, 'Bäume; Rosen')
  assert.equal(a?.organic?.[0]?.position, 7)
  assert.equal(a?.organic?.[0]?.absolute, 10)
  assert.equal(a?.paid, undefined)
  assert.equal(a?.stats?.volume, 0)
  assert.equal(a?.stats?.difficulty, 0)
  assert.equal(a?.branded, false)
  assert.equal(a?.traffic, 0)
  assert.equal(a?.features?.ai, 'own')
  assert.deepEqual(b?.organic, [])
  assert.equal(b?.paid?.[0]?.position, 1)
  assert.equal(c?.organic, undefined)
  assert.deepEqual(c?.paid, [])
  assert.equal(inScope(body, scope, meta.date, meta.date), true)
  assert.equal(inScope(body, scope, '2026-04-01', '2026-05-01'), false)
  assert.equal(parseMarket(JSON.stringify(body), { ...scope, domain: 'other.example' }, meta), null)
  assert.equal(
    parseMarket(JSON.stringify(body), { ...scope, market: { ...scope.market, device: 'mobile' } }, meta),
    null,
  )
})

await test('invalid rows cannot quietly replace an existing keyword, exceed depth or use a bad URL', () => {
  for (const bad of [
    'Rose,2,' + target + '\nrose,1,' + target,
    'Rose,21,' + target,
    'Rose,-,' + target,
    'Rose,3,',
    'Rose,1,' + target + '?token=x',
    'Rose,1,+BAD',
    'Rose,,',
  ]) {
    assert.throws(() => parseMarket('keyword,position,url\n' + bad, scope, meta), RowError)
  }
})
await test('link CSV checks target ownership, date order and optional response status', () => {
  const csv =
    'from,to,first,follow,anchor,status\nhttps://source.example/a,https://sub.shop.example/a,2026-03-29,0,"Rosen, Bäume",410'
  const links = { ...scope, kind: 'marketLinks' } as const
  const body = parseMarket(csv, links, meta)
  assert.ok(body?.kind === 'marketLinks')
  assert.equal(body.links[0]?.status, 410)
  assert.equal(body.links[0]?.follow, false)
  for (const bad of [
    csv.replace('sub.', 'x'),
    csv.replace('-29', '-31'),
    csv.replace('410', '700'),
    csv.replace(',0,', ',no,'),
  ]) {
    assert.throws(() => parseMarket(bad, links, meta), RowError)
  }
})

await test('tab exports preserve blank last fields and validate the scale of a source score', () => {
  const links = { ...scope, kind: 'marketLinks' } as const
  const head = 'from\tto\tauthority_name\tauthority_value\tauthority_max\tanchor\n'
  const line = 'https://other.example/\t' + target + '\tIndex\t0.5\t10\t'
  const body = parseMarket(head + line, links, meta)
  assert.ok(body?.kind === 'marketLinks')
  assert.deepEqual(body.links[0]?.authority, { name: 'Index', value: 0.5, max: 10 })
  assert.equal(body.links[0]?.anchor, null)
  for (const invalid of ['11', 'NaN', '', '0x1', '1,5']) {
    assert.throws(() => parseMarket(head + line.replace('0.5', invalid), links, meta), RowError)
  }
  assert.throws(() => parseMarket('keyword,position\n' + 'a'.repeat(524288), scope, meta), RowError)
  assert.throws(() => parseMarket(' '.repeat(1900001), scope, meta), RowError)
  assert.throws(
    () =>
      parseMarket(
        'keyword,position\n' + Array.from({ length: 2001 }, (_, i) => 'r' + i + ',-').join('\n'),
        scope,
        meta,
      ),
    RowError,
  )
})
