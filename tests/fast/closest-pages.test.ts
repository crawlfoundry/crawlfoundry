import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { searchIndex } from '@crawlfoundry/contracts/content-signals'
import type { contentComparison } from '@crawlfoundry/database'
import { closestPages, relatedPages } from '../../packages/core/src/closest-pages.ts'
import { comparisonTopics } from '../../packages/core/src/content-comparison-topics.ts'
import type { Inventory, Page } from '../../packages/core/src/content.ts'
import { passagesOf } from '../../packages/core/src/passages.ts'

const origin = 'https://garten.example'
const url = (path: string) => origin + path
const values = { clicks: 2, impressions: 32, position: 5 }
const report = GoogleReport.parse({
  kind: 'search',
  partial: true,
  current: { period: { from: '2026-03-01', to: '2026-03-28' }, values, days: [] },
  previous: { period: { from: '2026-02-01', to: '2026-02-28' }, values, days: [] },
  groups: { page: [{ ...values, name: url('/treffer'), previous: null }] },
  queryPages: [{ ...values, page: url('/treffer'), name: 'hochbeete anlegen', previous: null }],
})

function inventory(search = false): Inventory {
  const pages: Page[] = Array.from({ length: 8 }, (_, i) => {
    const path = '/seite-' + i
    return {
      path,
      url: url(path),
      urlId: UrlId.parse(randomUUID()),
      ordinal: i,
      status: 200,
      incoming: i,
      outgoing: 0,
      graph: null,
      issues: [],
      description: null,
      facts: {
        title: 'Garten ' + (i < 2 ? 'Hochbeet' : 'Gemüse'),
        titles: 1,
        noindex: false,
        canonicals: 0,
      },
    }
  })
  return {
    origin,
    pages,
    byPath: new Map(pages.map((p) => [p.path, p])),
    linked: false,
    ruleVersion: null,
    report: search ? report : null,
    search: searchIndex(search ? report : null, 'garten.example', false),
    compare: false,
    basis: { workspaceId: WorkspaceId.parse(randomUUID()), audit: null, search: null, missing: [] },
  }
}
await test('briefing order, anchor and exclusion survive extraction, common terms do not rank', () => {
  const site = inventory()
  assert.deepEqual(relatedPages(site, 'Garten Hochbeete', '/seite-0'), [
    { url: url('/seite-1'), title: 'Garten Hochbeet', anchor: 'Garten Hochbeet' },
  ])
  assert.deepEqual(closestPages(site, 'Garten', null), [])
  const pages = closestPages(site, 'Garten Hochbeete', null)
  assert.deepEqual(
    pages.map((p) => p.url),
    [url('/seite-1'), url('/seite-0')],
  )
  assert.deepEqual(pages[0]?.has, ['hochbeete'])
})

await test('chosen, organic, cited, longer Search Console query and crawl candidates are scoped and ordered', () => {
  const site = inventory(true)
  const hints = {
    results: [url('/result'), 'https://other.example/'],
    cited: [url('/result'), url('/cited')],
  }
  const list = closestPages(site, 'hochbeete', hints)
  assert.deepEqual(
    list.map(({ url, rank }) => [url, rank]),
    [
      [url('/result'), 1],
      [url('/cited'), 2],
      [url('/treffer'), 3],
    ],
  )
  assert.deepEqual(
    closestPages(site, 'hochbeete', { ...hints, chosen: url('/hand') }).map((p) => p.url),
    [url('/hand')],
  )
  assert.deepEqual(closestPages(site, 'hochbeete', 'https://other.example/'), [])
  assert.deepEqual(
    closestPages(site, 'hochbeete', null).map((p) => p.how),
    ['search', 'words', 'words'],
  )
})

function own(path: string, text: string, place: number | null): contentComparison.WorkPage {
  const id = randomUUID()
  return {
    url: url(path),
    id,
    urlKey: id,
    host: 'garten.example',
    role: 'own',
    place,
    facts: { title: null, kind: 'other', headings: [] },
    state: 'ready',
    readAt: 1,
    attempts: 1,
    leaseUntil: null,
    whole: true,
    reason: null,
    passages: passagesOf({ key: id, text, version: '1' }),
  }
}

await test('a question about prices also reads the price page, which wins only with an answer', async () => {
  const site = inventory()
  for (const [i, path] of ['/preise', '/de/preise', '/de/hochbeet-pflege'].entries()) {
    const page = { ...site.pages[0]!, path, url: url(path), incoming: 9 - i }
    site.pages.push({ ...page, facts: { ...page.facts!, title: i < 2 ? 'Preise' : 'Hochbeet' } })
  }
  site.byPath = new Map(site.pages.map((p) => [p.path, p]))
  const paths = (phrase: string, chosen?: string) =>
    closestPages(site, phrase, chosen ?? null).map((p) => new URL(p.url).pathname)
  const asked = paths('Was kostet ein Hochbeet?')
  assert.equal(asked.length, 3)
  assert.equal(asked[0], '/de/hochbeet-pflege')
  assert.equal(asked[2], '/de/preise')
  assert.ok(!paths('Hochbeet').some((path) => path.endsWith('/preise')))
  assert.deepEqual(paths('Was kostet ein Hochbeet?', url('/seite-0')), ['/seite-0'])

  const phrase = 'Was kostet ein Hochbeet?'
  const input = { phrase, language: 'de', questions: [phrase], asOf: 1, answers: [] }
  const care = own('/de/hochbeet-pflege', 'Mit Holz.', null)
  const other = {
    ...own('/seite', 'Ein Hochbeet kostet 30 Euro.', 1),
    role: 'result' as const,
    host: 'other.example',
    url: 'https://other.example/seite',
  }
  for (const [text, path] of [
    ['Ein Hochbeet kostet 30 Euro.', '/de/preise'],
    ['Alle Angaben ohne Gewähr.', '/de/hochbeet-pflege'],
  ] as const) {
    const pages = [care, own('/de/preise', text, null), other]
    const found = (await comparisonTopics({ ...input, pages })).own
    assert.equal('url' in found && found.url, url(path), text)
  }
})

await test('a live hit wins, ties respect rank, manual choice wins, no match differs from no inventory and blocking', async () => {
  const text = 'Ein Hochbeet kostet 30 Euro.'
  const input = {
    phrase: 'Hochbeet',
    language: 'de',
    questions: ['Was kostet ein Hochbeet?'],
    asOf: 1,
    answers: [],
  }
  const first = own('/hochbeet', 'Mit Holz.', 1)
  const second = own('/angebot', text, 2)
  const competitor = {
    ...own('/seite', text, 3),
    role: 'result' as const,
    host: 'other.example',
    url: 'https://other.example/seite',
  }
  const pages = [first, second, competitor]
  const found = await comparisonTopics({ ...input, pages })
  assert.deepEqual(found.own, { url: second.url, title: null, place: 2, how: 'search' })
  assert.deepEqual((await comparisonTopics({ ...input, pages, ownChoice: first.url })).own, {
    url: first.url,
    title: null,
    place: 1,
    how: 'chosen',
  })
  const tie = await comparisonTopics({ ...input, pages: [second, own('/erste', text, 1), competitor] })
  assert.ok('url' in tie.own && tie.own.url === url('/erste'))
  assert.deepEqual((await comparisonTopics({ ...input, pages: [] })).own, {
    reason: 'no_crawl',
    nearest: [],
  })
  const near = own('/nah', 'Mit Holz.', null)
  assert.deepEqual((await comparisonTopics({ ...input, pages: [near] })).own, {
    reason: 'no_match',
    nearest: [{ url: near.url, has: [], lacks: ['hochbeet'] }],
  })
  const blocked = await comparisonTopics({
    ...input,
    pages: [{ ...near, state: 'failed', reason: 'robots', passages: null }],
  })
  assert.deepEqual(blocked.own, { reason: 'blocked', nearest: [] })
  assert.deepEqual(blocked.drafts, [])
})
