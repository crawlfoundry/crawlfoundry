import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { targetText } from '@crawlfoundry/contracts/market-target'
import {
  bands,
  linkPageRows,
  movements,
  pageList,
  paidKeywords,
  pageRows,
  rankedRows,
  readDocs,
} from '@crawlfoundry/contracts/domain-view'
import { emptyTarget, targetDocs, targetRanked } from '@crawlfoundry/contracts/domain-view-target'
import { readAgain } from '../../apps/web/src/target-search.ts'

const domain = 'shop.example'
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const date = '2026-12-20'
const folder = { scope: 'folder', path: '/blog' } as const
const row = (phrase: string, ...hits: [number, string][]) => ({
  phrase,
  organic: hits.map(([position, path]) => ({ position, url: 'https://' + domain + path })),
  traffic: 10,
})
const snapshot = (rows: object[], total = rows.length) =>
  DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain,
    market,
    date,
    source: 'Test',
    origin: 'snapshot',
    delivery: 'purchase',
    depth: 100,
    partial: total > rows.length,
    total,
    rows,
  })
const report = (kind: 'domainReport' | 'linkReport', content: object, partial = false) => ({
  id: crypto.randomUUID(),
  kind,
  body: {
    kind,
    domain,
    market,
    date,
    source: 'Test',
    delivery: 'purchase',
    partial,
    report: content,
  },
})
const docs = (list: DomainSnapshot, ...more: ReturnType<typeof report>[]) =>
  targetDocs(
    readDocs([{ id: 'saved', kind: 'domainSnapshot', body: list }, ...more], domain, market),
    domain,
    folder,
  )

await test('a dialog that only changes the country keeps how an address writes its path', () => {
  for (const path of ['/tags/c%2B%2B', '/a%2Cb', '/a%28b%29', '/zeit%3A1', '/%40name', '/k%C3%BCche']) {
    const part = { scope: 'folder', path } as const
    const shown = { text: targetText(domain, part), scope: part.scope }
    assert.deepEqual(readAgain(shown, domain, part)?.target, part)
    assert.deepEqual(readAgain({ ...shown, scope: 'page' }, domain, part)?.target, {
      scope: 'page',
      path,
    })
    assert.equal(readAgain({ ...shown, scope: 'domain' }, domain, part)?.target, undefined)
  }
  // A new text counts as typed.
  const part = { scope: 'folder', path: '/tags/c%2B%2B' } as const
  assert.deepEqual(readAgain({ text: domain + '/neu' }, domain, part)?.target, {
    scope: 'folder',
    path: '/neu',
  })
})

await test('paid keywords need a matching host, even if a different ad mentions it', () => {
  const saved = docs(snapshot([row('rosen', [1, '/'])]))
  const foreign = { position: 1, url: 'https://other.example/shop.example' }
  const impostor = { position: 2, url: 'https://notshop.example/' }
  const own = { position: 3, url: 'https://de.shop.example/rosen' }
  const paid = snapshot([
    { phrase: 'rosen', paid: [foreign, impostor, own] },
    { phrase: 'tulpen', paid: [foreign] },
  ])
  assert.deepEqual(
    paidKeywords({ ...saved, paid }, domain).map((r) => [r.phrase, r.position, r.url]),
    [['rosen', 3, own.url]],
  )
})

await test('a keyword shows its best position inside the folder', () => {
  const list = docs(
    snapshot([row('rosen', [2, '/shop'], [7, '/blog/rosen']), row('tulpen', [1, '/blogger'])]),
  )
  const ranked = rankedRows(list.ranked, list.target?.value)
  assert.deepEqual(
    ranked.map((r) => [r.phrase, r.position]),
    [['rosen', 7]],
  )
})

await test('every matching row counts, not only the visible page', () => {
  const list = docs(
    snapshot(
      Array.from({ length: 90 }, (_, i) => row('wort ' + i, [5, i < 60 ? '/blog/' + i : '/shop'])),
      12400,
    ),
  )
  const ranked = rankedRows(list.ranked, list.target?.value)
  assert.equal(ranked.length, 60)
  assert.deepEqual(list.target?.rankings, { loaded: 90, partial: true, total: 12400 })
})

await test('values of the whole domain never pass as values of the folder', () => {
  const figures = report('domainReport', {
    type: 'totals',
    rows: [{ organic: { keywords: 900, pos1: 40, new: 5, up: 6, down: 7, lost: 8 } }],
  })
  const list = docs(snapshot([row('rosen', [1, '/blog'])]), figures)
  const ranked = rankedRows(list.ranked, list.target?.value)
  assert.equal(
    bands(list, ranked, 'keywords')?.reduce((sum, n) => sum + n, 0),
    1,
  )
  // The supplier names lost keywords only for the whole domain.
  assert.equal(movements(list, ranked)?.lost ?? null, null)
  assert.equal(movements(list, [])?.new ?? 0, 0)
})

await test('pages and linked pages hold only the folder and keep their document', () => {
  const pages = report('domainReport', {
    type: 'pages',
    rows: ['/blog', '/blog/a', '/shop'].map((path) => ({
      url: 'https://' + domain + path,
      organic: { keywords: 3 },
    })),
  })
  const linked = report('linkReport', {
    type: 'linkPages',
    rows: ['/blog/a', '/shop'].map((path) => ({ url: 'https://' + domain + path, links: 3 })),
  })
  const list = docs(snapshot([row('rosen', [1, '/shop'])]), pages, linked)
  assert.equal(pageRows(list).length, 2)
  assert.equal(linkPageRows(list).length, 1)
  assert.equal(list.pages && list.ids.get(list.pages), pages.id)
})

await test('only a complete list proves that a folder has nothing', () => {
  const none = (total: number) => {
    const list = docs(snapshot([row('rosen', [1, '/shop'])], total))
    return emptyTarget(list, 'rankings', rankedRows(list.ranked, folder))
  }
  assert.deepEqual(none(1), { label: 'tgNoKeywords', count: 1 })
  assert.deepEqual(none(12400), { label: 'tgNoneKeywords', count: 1 })
  // Without any saved list the card offers its fetch as before.
  assert.equal(
    emptyTarget(targetDocs(readDocs([], domain, market), domain, folder), 'rankings', []),
    undefined,
  )
})

await test('a shortened address belongs to no page, no folder and not to the start page', () => {
  const at = { position: 3, url: 'https://' + domain + '/', cut: true }
  const list = snapshot([
    { phrase: 'konto', organic: [at], traffic: 10 },
    row('rosen', [4, '/blog/rosen']),
  ])
  const all = rankedRows(list)
  assert.deepEqual(
    all.map(({ phrase, url, host }) => [phrase, url, host]),
    [
      ['konto', null, domain],
      ['rosen', 'https://' + domain + '/blog/rosen', domain],
    ],
  )
  const phrases = (target: Parameters<typeof rankedRows>[1]) =>
    rankedRows(list, target).map((found) => found.phrase)
  assert.deepEqual(phrases(folder), ['rosen'])
  assert.deepEqual(phrases({ scope: 'page', path: '/' }), [])
  assert.deepEqual(phrases({ scope: 'host', path: '' }), ['konto', 'rosen'])
  const saved = readDocs([{ id: 'saved', kind: 'domainSnapshot', body: list }], domain, market)
  assert.deepEqual(
    pageList(saved, all).map((page) => page.path),
    ['/blog/rosen'],
  )
  const ads = { ...saved, paid: snapshot([{ phrase: 'konto', paid: [at] }]) }
  assert.deepEqual(
    paidKeywords(ads, domain).map(({ url, host }) => [url, host]),
    [[null, domain]],
  )
})

await test('a hit without its path keeps a complete list from proving an empty folder', () => {
  const list = docs(
    snapshot([
      row('rosen', [1, '/shop']),
      { phrase: 'konto', organic: [{ position: 3, url: 'https://' + domain + '/', cut: true }] },
    ]),
  )
  assert.partialDeepStrictEqual(list.target?.rankings, { loaded: 2, partial: true, total: undefined })
  assert.deepEqual(emptyTarget(list, 'rankings', []), { label: 'tgNoneKeywords', count: 2 })
})

// ---------------------------------------------------------------- lists fetched for the folder

const fetched = (type: 'targetKeywords' | 'targetPages', rows: object[], extra: object = {}) => ({
  id: crypto.randomUUID(),
  body: {
    kind: 'targetReport',
    domain,
    market,
    date,
    source: 'Test',
    delivery: 'purchase',
    partial: true,
    total: 90,
    report: { type, target: folder, rows },
    ...extra,
  },
})
const seen = (list: DomainSnapshot | undefined, ...own: ReturnType<typeof fetched>[]) =>
  targetDocs(
    readDocs(list ? [{ id: 'saved', kind: 'domainSnapshot', body: list }] : [], domain, market),
    domain,
    folder,
    own,
  )
const words = (list: ReturnType<typeof seen>) => targetRanked(list).map((r) => r.phrase)

await test('a list fetched for the folder stands in for an excerpt of the domain', () => {
  const excerpt = snapshot([row('rosen', [7, '/blog/rosen']), row('shop', [1, '/shop'])], 12400)
  const own = fetched('targetKeywords', [
    row('tulpen', [3, '/blog/tulpen']),
    { phrase: 'konto', organic: [{ position: 5, url: 'https://' + domain + '/', cut: true }] },
  ])
  const list = seen(excerpt, own)
  assert.deepEqual(words(list), ['tulpen', 'konto'])
  assert.deepEqual(list.target?.rankings, { loaded: 2, partial: true, total: 90, date })
  assert.equal(list.target?.keywords && list.ids.get(list.target.keywords), own.id)
  // The list of the domain stays for everything that describes the whole domain.
  assert.equal(list.ranked?.rows.length, 2)
  // Without any list of the domain it is enough on its own.
  assert.deepEqual(words(seen(undefined, own)), ['tulpen', 'konto'])
})

await test('a complete list of the domain that is as new needs no list of the folder', () => {
  const own = fetched('targetKeywords', [row('tulpen', [3, '/blog/tulpen'])])
  const whole = snapshot([row('rosen', [7, '/blog/rosen'])])
  assert.deepEqual(words(seen(whole, own)), ['rosen'])
  assert.deepEqual(words(seen({ ...whole, date: '2026-12-01' }, own)), ['tulpen'])
})

await test('pages fetched for the folder count a page whose path is not stored', () => {
  const at = (path: string, extra: object = {}) => ({
    url: 'https://' + domain + path,
    organic: { keywords: 3 },
    ...extra,
  })
  const own = fetched('targetPages', [at('/blog/a'), at('/blog/b'), at('/', { cut: true })])
  const list = seen(undefined, own)
  assert.equal(pageRows(list).length, 2)
  assert.partialDeepStrictEqual(list.target?.pages, { loaded: 3, total: 90 })
  // Pages without their path are no proof that the folder has none.
  const hidden = seen(undefined, fetched('targetPages', [at('/', { cut: true })]))
  assert.deepEqual(emptyTarget(hidden, 'pages', []), { label: 'tgCutPages', count: 1 })
})
