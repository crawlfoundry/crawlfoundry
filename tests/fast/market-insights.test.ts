// The shared rules of the domain, competitor and backlink answers: filters, movements between two
// lists, keyword gaps, paging and what a read page says about a link.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { gapMatches, KeywordGapFilter, sharedGaps } from '@crawlfoundry/contracts/competitor-insights'
import {
  DomainKeywordFilter,
  keywordChanges,
  keywordMatches,
  onPath,
} from '@crawlfoundry/contracts/domain-insights'
import { rankedRows, type Ranked } from '@crawlfoundry/contracts/domain-view'
import { cut, sortBy } from '@crawlfoundry/contracts/market-insights'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { judgeLink, pageLinks } from '@crawlfoundry/core/link-checks'

type Entry = [phrase: string, position: number, traffic: number, more?: object]
const list = (rows: Entry[], host = 'garten.example'): Ranked[] =>
  rankedRows(
    DomainSnapshot.parse({
      ...{ kind: 'domainSnapshot', domain: host, date: '2026-12-20', source: 'Test' },
      ...{ origin: 'snapshot', partial: false, total: rows.length, depth: 100 },
      market: { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' },
      rows: rows.map(([phrase, position, traffic, more]) => ({
        ...{ phrase, traffic },
        organic: [{ position, url: `https://${host}/${phrase.replaceAll(' ', '-')}` }],
        ...more,
      })),
    }),
  )
const names = (rows: { phrase: string }[]) => rows.map((row) => row.phrase)

await test('release notes explain the heatmap count and position changes in both languages', async () => {
  const notes = await readFile(new URL('../../CHANGELOG.md', import.meta.url), 'utf8')
  assert.match(notes, /heatmap.*subdomains.*Only you.*positions.*gaps/i)
  assert.match(notes, /Heatmap.*Subdomains.*Nur du.*Positionen.*Abstände/)
})

await test('a keyword filter never takes an unknown value for a match', () => {
  const rows = list([
    ['garten kaufen', 2, 50],
    ['rosen', 12, 5, { serpTypes: ['featured_snippet'] }],
  ])
  const found = (filter: object) =>
    names(rows.filter(keywordMatches(DomainKeywordFilter.parse(filter), 'garten.example')))
  assert.deepEqual(found({}), ['garten kaufen', 'rosen'])
  assert.deepEqual(found({ volume: { min: 0 } }), [])
  assert.deepEqual(found({ position: { max: 10 } }), ['garten kaufen'])
  assert.deepEqual(found({ withoutBrand: true }), ['rosen'])
  assert.deepEqual(found({ page: '/rosen' }), ['rosen'])
  assert.deepEqual(found({ search: 'KAUFEN' }), ['garten kaufen'])
  assert.equal(onPath('https://garten.example/a/b', 'https://andere.example/a/'), false)
  assert.equal(onPath(null, '/a/'), false)
})

await test('gained and lost keywords need two complete lists', () => {
  const before = list([
    ['rosen', 5, 10],
    ['tulpen', 3, 30],
  ])
  const after = list([
    ['Rosen', 9, 4],
    ['hecke', 1, 90],
  ])
  const states = (proven: boolean) =>
    keywordChanges(before, after, proven).map((row) => [row.phrase, row.state, row.trafficChange])
  assert.deepEqual(states(true), [
    ['hecke', 'new', 90],
    ['tulpen', 'lost', -30],
    ['Rosen', 'down', -6],
  ])
  assert.deepEqual(states(false), [['Rosen', 'down', -6]])
})

await test('shared keywords compare the own position with the best competitor', () => {
  const own = list([
    ['rosen', 5, 10],
    ['hecke', 2, 10],
    ['allein', 1, 10],
  ])
  const rivals = new Map([
    ['eins.example', list([['Rosen', 3, 7]], 'eins.example')],
    [
      'zwei.example',
      list(
        [
          ['rosen', 8, 1],
          ['hecke', 9, 1],
        ],
        'zwei.example',
      ),
    ],
  ])
  assert.deepEqual(names(sharedGaps(own, rivals, 'shared')), ['rosen', 'hecke'])
  assert.deepEqual(names(sharedGaps(own, rivals, 'weaker')), ['rosen'])
  assert.deepEqual(names(sharedGaps(own, rivals, 'stronger')), ['hecke'])
  const exclusive = sharedGaps(own, rivals, 'exclusive')
  assert.deepEqual(names(exclusive), ['allein'])
  assert.deepEqual(exclusive[0]?.rivals, [])
  assert.deepEqual(sharedGaps(own, new Map(), 'exclusive'), [])
  const filter = KeywordGapFilter.parse({ kind: 'exclusive', minRivals: 2, search: 'LEI' })
  assert.deepEqual(names(exclusive.filter(gapMatches(filter, new Set()))), ['allein'])
  assert.deepEqual(exclusive.filter(gapMatches(filter, new Set(['allein']))), [])
  const shown = (filter: object) =>
    names(
      sharedGaps(own, rivals, 'shared').filter(
        gapMatches(KeywordGapFilter.parse(filter), new Set(['hecke'])),
      ),
    )
  assert.deepEqual([shown({}), shown({ hidden: true })], [['rosen'], ['hecke']])
  assert.deepEqual(shown({ minRivals: 3 }), [])
})

await test('pages end with the last row and unknown values sort last', () => {
  assert.deepEqual(cut([1, 2, 3], { limit: 2 }), { total: 3, rows: [1, 2], nextCursor: '2' })
  assert.deepEqual(cut([1, 2, 3], { limit: 2, cursor: '2' }), { total: 3, rows: [3], nextCursor: null })
  for (const [descending, expected] of [
    [true, [3, 1, null]],
    [false, [1, 3, null]],
  ] as const)
    assert.deepEqual(
      sortBy([null, 1, 3], (value) => value, descending),
      expected,
    )
})

await test('a read page says whether the link still stands', () => {
  const page = 'https://blog.example/artikel'
  const saved = { to: 'https://garten.example/rosen', anchor: 'Rosen  pflegen', follow: true }
  const judge = (html: string, followed?: boolean) =>
    judgeLink(saved, pageLinks(html, page, followed), 200)
  const linked = '<a href="/news">Spring <img alt="garden"> guide</a>'
  assert.equal(pageLinks(linked, page)[0]?.anchor, 'Spring garden guide')
  const indent = '\n                '.repeat(130)
  const card = '<a href="https://garten.example/rosen">Rosen' + indent + '<b>pflegen</b></a>'
  assert.equal(pageLinks(card, page)[0]?.anchor, 'Rosen pflegen')
  assert.equal(judge(card).state, 'present')
  const present = judge('<a href="https://www.garten.example/rosen/"><b>rosen</b>\n pflegen</a>')
  assert.deepEqual([present.state, present.reason, present.changes], ['present', null, []])
  assert.deepEqual(
    judge('<a rel="ugc NOFOLLOW" href="//garten.example/rosen">Rosen pflegen</a>').changes,
    ['follow'],
  )
  assert.deepEqual(judge('<a href="https://garten.example/rosen">Rosen pflegen</a>', false).changes, [
    'follow',
  ])
  const moved = judge('<base href="https://garten.example/neu/"><a href="hecke"><img alt="Hecke"></a>')
  assert.deepEqual(
    [moved.state, moved.changes, moved.target, moved.anchor],
    ['changed', ['target', 'anchor'], 'https://garten.example/neu/hecke', 'Hecke'],
  )
  // Of two links the one closest to the saved one counts.
  assert.equal(
    judge(
      '<a href="https://garten.example/">Start</a><a href="https://garten.example/rosen">Rosen pflegen</a>',
    ).state,
    'present',
  )
  assert.equal(judge('<a href="https://andere.example/">x</a>').state, 'gone')
  // A page whose links a script adds proves nothing.
  const empty = judge('<div id="app"></div>')
  assert.deepEqual([empty.state, empty.reason], ['unreachable', 'unsupported'])
})
