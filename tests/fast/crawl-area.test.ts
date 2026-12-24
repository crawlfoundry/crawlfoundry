import assert from 'node:assert/strict'
import { test } from 'node:test'
import { areaPath } from '../../apps/web/src/crawl-area.ts'
import { CrawlDefaults } from '@crawlfoundry/contracts/fetch'

await test('an area is read as people type or paste it', () => {
  for (const text of [
    'blog',
    '/blog',
    '/blog/',
    ' blog/ ',
    'https://garten.example/blog',
    'https://www.garten.example/blog/',
  ])
    assert.equal(areaPath(text, 'garten.example'), '/blog', text)
  assert.equal(areaPath('/über-uns', 'garten.example'), '/über-uns')
  assert.equal(areaPath('', 'garten.example'), undefined)
  // The homepage is no part, another website, parameters and broken escapes are refused.
  for (const text of [
    '/',
    'https://other.example/blog',
    '/blog?page=2',
    '/blog#top',
    '/%E0%A4',
    '/robots.txt',
  ])
    assert.equal(areaPath(text, 'garten.example'), null, text)
})

await test('crawl defaults keep the bounds of a crawl scope', () => {
  const defaults = { rendering: 'auto', maxDepth: null, exclude: [] }
  assert.ok(CrawlDefaults.safeParse(defaults).success)
  assert.ok(CrawlDefaults.safeParse({ ...defaults, maxDepth: 24, exclude: ['/warenkorb'] }).success)
  for (const change of [
    { maxDepth: 25 },
    { maxDepth: 0 },
    { exclude: ['/'] },
    { exclude: ['cart'] },
    { rendering: 'some' },
  ])
    assert.equal(CrawlDefaults.safeParse({ ...defaults, ...change }).success, false)
})
