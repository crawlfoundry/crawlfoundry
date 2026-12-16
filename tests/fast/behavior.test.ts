import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Interaction } from '@crawlfoundry/contracts/sources'
import {
  rankedPages,
  review,
  share,
  total,
  visibleLink,
  type PageActivity,
} from '../../apps/web/src/behavior-data.ts'

const observation: PageActivity = {
  path: '/touren',
  views: 20,
  scroll75: 5,
  clicks: 15,
  dead: 3,
  rage: 3,
}

await test('missing activity is unknown, and extra scroll events do not turn into 100% reach', () => {
  const events: Interaction[] = [{ event: 'view', target: '', count: 1 }]
  for (const name of ['dead', 'rage', 'cell', '75'] as const) assert.equal(total(events, name), null)
  assert.equal(share(total(events, '75'), total(events, 'view')), null)
  events.push({ event: '75', target: '', count: 2 })
  assert.equal(total(events, '75'), 2)
  assert.equal(share(total(events, '75'), total(events, 'view')), null)
  assert.equal(share(1, null), null)
  assert.equal(share(1, 0), null)
  assert.equal(share(1, 1), 1)
  assert.equal(share(5, 20), 0.25)
  assert.equal(review({ ...observation, views: 1, scroll75: 2 }), 'partial')
})

await test('suggestions require enough views, clicks and events and do not add overlapping categories', () => {
  assert.equal(review({ ...observation, views: 19 }), 'small')
  assert.equal(review({ ...observation, clicks: 9 }), 'none')
  assert.equal(review({ ...observation, clicks: 10, dead: 2, rage: 2 }), 'none')
  assert.equal(review({ ...observation, clicks: 16 }), 'none')
  assert.equal(review(observation), 'dead')
  assert.equal(review({ ...observation, dead: null }), 'rage')
  assert.equal(review({ ...observation, clicks: null }), 'partial')
  assert.equal(review({ ...observation, clicks: 11, rage: 12 }), 'partial')
  const noClicks = { ...observation, clicks: null, dead: null, rage: null }
  assert.equal(review({ ...noClicks, scroll75: null }), 'small')
  assert.equal(review(noClicks), 'none')
  assert.equal(review({ ...noClicks, scroll75: 4 }), 'scroll')
  assert.equal(review({ ...noClicks, scroll75: 25 }), 'partial')
})

await test('default rank puts actionable groups first, sort keeps missing values last in either direction', () => {
  const pages = [
    observation,
    { ...observation, path: '/anfahrt', scroll75: 4, dead: null, rage: null },
    { ...observation, path: '/service', dead: 6 },
    { ...observation, path: '/kasse', dead: 2, rage: 5 },
    { ...observation, path: '/start', scroll75: null, clicks: null, dead: null, rage: null },
  ]
  const order = (column: string, descending: boolean) =>
    rankedPages(pages, { column, descending }, 'de').map((item) => item.path)
  assert.deepEqual(order('hint', true), ['/service', '/touren', '/kasse', '/anfahrt', '/start'])
  assert.deepEqual(order('dead', false), ['/kasse', '/touren', '/service', '/anfahrt', '/start'])
  assert.deepEqual(order('dead', true), ['/service', '/touren', '/kasse', '/anfahrt', '/start'])
  assert.equal(order('reach', true).at(-1), '/start')
  assert.equal(order('reach', false)[0], '/anfahrt')
  assert.equal(order('path', false)[0], '/anfahrt')
  assert.equal(pages[0]?.path, '/touren')
})

await test('only public paths and origins are eligible click labels', () => {
  assert.ok(visibleLink('/touren/berge'))
  assert.ok(visibleLink('https://verein.example'))
  for (const unsafe of [
    '//verein.example',
    '/a?secret=x',
    '/a#x',
    '/profile/jane%40example.org',
    '/auth/key',
    '/topic/' + 'a'.repeat(50),
    'https://person@verein.example',
    'https://verein.example/private',
    'https://verein.example?secret=x',
    'mailto:name@example.org',
    'javascript:alert(1)',
  ])
    assert.equal(visibleLink(unsafe), false)
})
