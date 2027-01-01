import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BacklinkMergedQuery, domainKey } from '@crawlfoundry/contracts/backlinks'
import {
  isReferrerNoise,
  linkSource,
  mergeSources,
  mergedPage,
  overlapOf,
  searchSource,
  visitSource,
} from '../../packages/core/src/backlinks-merge.ts'
import { parseCsv, readDay, readSearchFile } from '../../apps/web/src/backlinks-import-read.ts'

await test('domain key: registrable domain, lower case, without www and trailing dot', () => {
  assert.equal(domainKey('https://WWW.Blog.Example.com./post?a=1'), 'example.com')
  assert.equal(domainKey('shop.example.co.uk'), 'example.co.uk')
  assert.equal(domainKey('www.garten.example.'), 'garten.example')
  assert.equal(domainKey('not a domain'), undefined)
})

await test('referrer noise drops search, social and the own domain', () => {
  assert.equal(isReferrerNoise('google.de', 'own.example'), true)
  assert.equal(isReferrerNoise('t.co', 'own.example'), true)
  assert.equal(isReferrerNoise('own.example', 'www.own.example'), true)
  assert.equal(isReferrerNoise('gartenblog.example', 'own.example'), false)
})

await test('merge: each domain once, links from L else S, conflicts from later sightings', () => {
  const links = linkSource([
    {
      domain: 'www.a.example',
      authority: 40,
      links: 3,
      first: '2026-01-01',
      seen: '2026-12-01',
      state: 'active',
      lostAt: null,
    },
    {
      domain: 'blog.a.example',
      authority: 55,
      links: 2,
      first: '2025-06-01',
      seen: '2026-12-01',
      state: 'active',
      lostAt: null,
    },
    {
      domain: 'gone.example',
      authority: 20,
      links: 1,
      first: '2025-01-01',
      seen: '2026-11-01',
      state: 'lost',
      lostAt: '2026-12-01',
    },
  ])
  const search = searchSource([
    {
      day: '2026-12-10',
      sites: [
        { domain: 'a.example', pages: 9 },
        { domain: 'gone.example', pages: 1 },
      ],
      links: [],
    },
    {
      day: '2026-11-01',
      sites: [],
      links: [{ from: 'https://new.example/x' }, { from: 'https://new.example/y' }],
    },
  ])
  const visits = visitSource(
    [
      { name: 'new.example', value: 12 },
      { name: 'google.com', value: 900 },
      { name: 'own.example', value: 5 },
    ],
    'own.example',
    '2026-12-15',
  )
  const rows = mergeSources(links, search, visits)
  const by = new Map(rows.map((r) => [r.domain, r]))
  assert.deepEqual([...by.keys()].toSorted(), ['a.example', 'gone.example', 'new.example'])
  const a = by.get('a.example')
  assert.deepEqual(a?.origins, ['links', 'search'])
  assert.equal(a?.authority, 55)
  assert.equal(a?.links, 5)
  assert.equal(a?.linksFrom, 'links')
  assert.equal(a?.first, '2025-06-01')
  assert.equal(by.get('gone.example')?.state, 'conflict')
  const fresh = by.get('new.example')
  assert.deepEqual(fresh?.origins, ['search', 'visits'])
  assert.equal(fresh?.authority, null)
  assert.equal(fresh?.links, 2)
  assert.equal(fresh?.linksFrom, 'search')
  assert.equal(fresh?.visits, 12)

  const overlap = overlapOf(rows, 4, 3, 1)
  assert.equal(overlap.merged, 3)
  assert.equal(overlap.two, 3)
  assert.equal(overlap.conflict, 1)
  const page = mergedPage(rows, BacklinkMergedQuery.parse({ filter: 'visits' }))
  assert.deepEqual(
    page.rows.map((r) => r.domain),
    ['new.example'],
  )
  assert.equal(page.counts.conflict, 1)
})

await test('Search Console files: German and English columns, site check and reference day', () => {
  assert.deepEqual(parseCsv('\uFEFFa;b\n"x;1";2\n'), [
    ['a', 'b'],
    ['x;1', '2'],
  ])
  assert.equal(readDay('12.12.2026'), '2026-12-12')
  assert.equal(readDay('Dec 3, 2026'), '2026-12-03')
  const sites = readSearchFile(
    'own.example-Top-linking-sites-2026-12-18.csv',
    'Site,Linking pages,Target pages\nWWW.Blog.Example.,"1,204",3\nown.example,4,1\n',
    'own.example',
  )
  assert.equal(sites?.kind, 'sites')
  assert.equal(sites?.site, 'match')
  assert.equal(sites?.date, '2026-12-18')
  const csv = 'Site,Linking pages,Target pages\nother.example,4,1\n'
  assert.equal(readSearchFile('meinshop.de-Links.csv', csv, 'shop.de')?.site, 'mismatch')
  assert.equal(readSearchFile('www.shop.de-Links.csv', csv, 'shop.de')?.site, 'match')
  assert.equal(readSearchFile('shop.de-Links.csv', csv, 'www.shop.de')?.site, 'match')
  assert.equal(sites?.rows.length, 1)
  const links = readSearchFile(
    'fremd.example-Neueste-Links.csv',
    'Verweisende Seite,Zuletzt gecrawlt\nhttps://a.example/x,03.12.2026\nhttps://own.example/y,03.12.2026\n',
    'own.example',
  )
  assert.equal(links?.kind, 'links')
  assert.equal(links?.site, 'mismatch')
  assert.deepEqual(links?.rows, [{ from: 'https://a.example/x', seen: '2026-12-03' }])
  assert.equal(readSearchFile('x.csv', 'foo,bar\n1,2\n', 'own.example'), null)
})

await test('the file limit accounts for valid links separately from unreadable rows', () => {
  const csv = (count: number) =>
    [
      'Verweisende Seite,Zuletzt gecrawlt',
      ...Array.from({ length: count }, (_, i) => 'https://a.example/' + i + ',03.12.2026'),
      'https://own.example/ignore,03.12.2026',
    ].join('\n')
  const file = (count: number) => readSearchFile('links.csv', csv(count), 'own.example')
  const full = file(20_000)
  assert.equal(full?.rows.length, 5000)
  assert.equal(full?.skipped, 15_001)
  assert.equal(full?.overLimit, 15_000)
  const small = file(2)
  assert.equal(small?.rows.length, 2)
  assert.equal(small?.skipped, 1)
  assert.equal(small?.overLimit, undefined)
})
