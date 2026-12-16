import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  hasPick,
  hiddenPicks,
  pickLimit,
  scopedPicks,
  togglePick,
} from '../../apps/web/src/domain-overview-picks.ts'

await test('a keyword choice survives filters and counts each term once', () => {
  let phrases = togglePick([], 'Rosen', true)
  phrases = togglePick(phrases, 'Tulpen', true)
  // Another filter shows the same term with different case or spacing.
  assert.equal(togglePick(phrases, '  rosen ', true), phrases)
  assert.ok(hasPick(phrases, 'ROSEN'))
  // A filter that shows only Tulpen hides one chosen term. Clearing it removes both.
  assert.equal(hiddenPicks(phrases, ['Tulpen', 'Nelken']), 1)
  assert.equal(hiddenPicks(phrases, []), 2)
  assert.deepEqual(togglePick(phrases, 'rosen', false), ['Tulpen'])
  assert.equal(togglePick(phrases, 'Dahlien', false), phrases)
})

await test('the limit keeps earlier choices and blocks the next distinct term', () => {
  let phrases: readonly string[] = []
  for (let i = 0; i < pickLimit + 5; i++) phrases = togglePick(phrases, 'Begriff ' + String(i), true)
  assert.equal(phrases.length, pickLimit)
  assert.equal(phrases[0], 'Begriff 0')
  assert.ok(!hasPick(phrases, 'Begriff ' + String(pickLimit)))
  assert.equal(togglePick(phrases, 'Begriff 0', false).length, pickLimit - 1)
})

await test('a choice never carries into another snapshot, market, site or access revision', () => {
  const scope = JSON.stringify(['site-a', 3, 'doc-1', 'shop.example', { market: 'AT' }])
  const picks = { scope, phrases: ['Rosen'] }
  assert.deepEqual(scopedPicks(picks, scope), ['Rosen'])
  for (const other of [
    JSON.stringify(['site-b', 3, 'doc-1', 'shop.example', { market: 'AT' }]),
    JSON.stringify(['site-a', 4, 'doc-1', 'shop.example', { market: 'AT' }]),
    JSON.stringify(['site-a', 3, 'doc-2', 'shop.example', { market: 'AT' }]),
    JSON.stringify(['site-a', 3, 'doc-1', 'shop.example', { market: 'DE' }]),
  ])
    assert.deepEqual(scopedPicks(picks, other), [])
})
