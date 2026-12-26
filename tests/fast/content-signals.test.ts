import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Position } from '@crawlfoundry/contracts/keywords'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import {
  assessText,
  searchWorkIndex,
  sitePath,
  titleEvidence,
  contentKind,
  linkTargets,
  previousRank,
  recommendation,
  searchIndex,
  searchDrop,
  searchReadings,
  structureChecks,
} from '@crawlfoundry/contracts/content-signals'
import {
  matchesFocus,
  overlappingQueries,
  searchRows,
} from '../../apps/web/src/search-performance-data.ts'

const domain = 'garten.example'
const origin = 'https://' + domain
const pagePath = '/pflege/'
const href = origin + pagePath
const values = { clicks: 6, impressions: 120, position: 5 }
const old = { ...values, clicks: 12, position: 2 }
function report() {
  const page = { ...values, name: href, previous: old }
  const pair = { ...page, name: 'rosen pflegen', page: href }
  return GoogleReport.parse({
    kind: 'search',
    partial: true,
    current: { period: { from: '2026-03-01', to: '2026-03-28' }, values, days: [] },
    previous: { period: { from: '2026-02-01', to: '2026-02-28' }, values: old, days: [] },
    groups: { page: [page] },
    queryPages: [
      pair,
      { ...pair, page: origin + '/winter/' },
      { ...pair, page: 'https://shop.garten.example/' },
    ],
  })
}
function page(path = pagePath, title = 'Rosen Pflege') {
  return PageInsight.parse({
    path,
    urlId: randomUUID(),
    incoming: 1,
    outgoing: 1,
    issues: [],
    status: 200,
    graph: null,
    facts: {
      titles: 1,
      title,
      descriptions: 1,
      description: null,
      headings: 1,
      language: true,
      missingAlt: 0,
      noindex: false,
      canonicals: 0,
    },
  })
}

await test('query evidence, clicks and competing URLs share one origin and reject ambiguous paths', () => {
  const mixed = report()
  const duplicate = 'http://garten.example/pflege/'
  mixed.queryPages?.push({ ...values, previous: old, page: duplicate, name: 'zweiter Begriff' })
  const read = searchReadings(mixed, domain, false)
  assert.equal(read(pagePath).row, null)
  assert.equal(read(pagePath).matches.length, 0)
  assert.deepEqual(read('/winter/').matches[0]?.others, [])
  const secure = searchReadings(mixed, domain, false, origin)(pagePath)
  assert.deepEqual(
    secure.matches.map((x) => x.query.name),
    ['rosen pflegen'],
  )
  assert.deepEqual(secure.matches[0]?.others, ['/winter/'])
  assert.equal(secure.row?.clicks, 6)
  const plain = searchReadings(mixed, domain, false, 'http://garten.example')(pagePath)
  assert.equal(plain.row, undefined)
  assert.deepEqual(
    plain.matches.map((x) => x.query.name),
    ['zweiter Begriff'],
  )
  mixed.groups.page?.push({ ...old, previous: null, name: duplicate })
  assert.equal(searchReadings(mixed, domain, false)(pagePath).matches.length, 0)
  assert.equal(searchReadings(mixed, domain, false, origin)(pagePath).row?.clicks, 6)
  for (const name of [
    href + '?search=x',
    href + '#hash',
    origin + '/private/',
    origin + '/a%2fb/',
    '//elsewhere.example/',
    'https://other.example/pflege/',
    'https://user@garten.example/pflege/',
  ])
    assert.equal(sitePath(name, domain), undefined)
  assert.equal(sitePath('/pflege', domain), '/pflege')
})

await test('landing inventory includes pair-only paths and never substitutes their clicks for page totals', () => {
  const data = report()
  const index = searchIndex(data, domain, false, origin)
  const [landing, paired] = index.landings()
  assert.equal(index.landings().length, 2)
  assert.equal(landing?.path, pagePath)
  assert.equal(landing?.row, data.groups.page?.[0])
  assert.equal(paired?.path, '/winter/')
  assert.equal(paired?.row, undefined)
  assert.equal(paired?.declining, false)
  assert.equal(paired?.matches[0]?.query, data.queryPages?.[1])
  assert.deepEqual(paired?.matches[0]?.others, [pagePath])
  data.groups.page?.push({ ...values, name: href, previous: null })
  const paths = searchIndex(data, domain, false, origin).landings()
  assert.deepEqual(
    paths.map((entry) => entry.path),
    ['/winter/'],
  )
  assert.deepEqual(paths[0]?.matches[0]?.others, [])
  assert.deepEqual(searchIndex(null, domain, false).landings(), [])
})

await test('comparison separates audited title evidence from questions in preceding organic results', () => {
  const rows = [
    { absolute: 1, organic: null, title: 'Anzeige?', url: 'https://ad.example/' },
    { absolute: 2, organic: 1, title: 'Wann Rosen schneiden?', url: 'https://flowers.example/' },
    { absolute: 3, organic: 2, title: null, url: 'https://shop.example/' },
    { absolute: 4, organic: 3, title: 'Rosen pflegen', url: href },
    { absolute: 5, organic: 4, title: 'Wann gießen?', url: 'https://water.example/' },
  ]
  const data = titleEvidence(rows, href, 'Rosen – Pflegen im Mai', 'rosen pflegen')
  assert.equal(data.rank, 3)
  assert.equal(data.checked, 1)
  assert.equal(data.total, 2)
  assert.equal(data.titleMatch, true)
  assert.deepEqual(data.questions, [rows[1]])
  assert.equal(titleEvidence(rows, href, 'Seerosen pflegen', 'rosen pflegen').titleMatch, false)
  const absent = titleEvidence(rows, href + 'anderes-ziel/', null, 'rosen pflegen')
  assert.equal(absent.rank, null)
  assert.equal(absent.titleMatch, null)
  assert.equal(absent.questions.length, 2)
})

await test('overlap only prompts a review with comparable drops for both this URL and the shared query', () => {
  const data = report()
  const target = page()
  const action = (snapshot: GoogleReport, stale = false) =>
    recommendation(target, searchReadings(snapshot, domain, stale)(pagePath)).action
  assert.equal(action(data), 'ctMerge')
  assert.equal(action(data, true), 'ctLeave')
  assert.equal(action({ ...data, previous: null }), 'ctLeave')
  assert.equal(action({ ...data, previous: data.current }), 'ctLeave')
  assert.equal(action({ ...data, queryPages: [] }), 'ctRefresh')
  assert.equal(
    action({ ...data, queryPages: data.queryPages?.map((row) => ({ ...row, previous: values })) }),
    'ctRefresh',
  )
  assert.equal(
    action({ ...data, queryPages: data.queryPages?.filter((row) => row.page === href) }),
    'ctRefresh',
  )
  assert.equal(action({ ...data, groups: {} }), 'ctLeave')
  const active = searchReadings(data, domain, false)(pagePath)
  assert.equal(
    recommendation({ ...target, issues: ['description_missing'] }, active).reason,
    'description_missing',
  )
  // Notices are hints: they neither replace the merge review nor become the reason.
  assert.equal(
    recommendation({ ...target, issues: ['canonical_missing', 'links_weak'] }, active).action,
    'ctMerge',
  )
  const missing = {
    ...target,
    issues: ['http_error'] as PageInsight['issues'],
    facts: null,
    status: 404,
  }
  assert.equal(recommendation(missing, active).action, 'ctRedirect')
  // Old search data proves no clicks. The page still does not open, so nothing is there to refresh.
  assert.deepEqual(recommendation(missing, searchReadings(data, domain, true)(pagePath)), {
    ...{ action: 'ctRedirect', reason: 'http_error' },
  })
  assert.equal(recommendation({ ...missing, status: 410 }, active).action, 'ctRemove')
})

await test('advice names only what somebody can do about the content', () => {
  const clicks = (now: number, before: number, position = 5, was = 5) => {
    const data = report()
    const [row] = data.groups.page ?? []
    assert.ok(row?.previous)
    Object.assign(row, { clicks: now, position })
    Object.assign(row.previous, { clicks: before, position: was })
    return searchReadings({ ...data, queryPages: [] }, domain, false)(pagePath)
  }
  const advice = (
    reading: ReturnType<typeof clicks>,
    issues: PageInsight['issues'] = [],
    path?: string,
  ) => recommendation({ ...page(path), issues }, reading)
  const still = clicks(40, 40)
  // Everyday swings are no work.
  for (const reading of [clicks(40, 45), clicks(3, 5), clicks(40, 40, 5.4, 5)])
    assert.equal(advice(reading).action, 'ctLeave')
  assert.equal(advice(clicks(310, 980)).reason, 'ctCompareHint')
  assert.equal(advice(clicks(40, 40, 6, 5)).reason, 'ctPositionDown')
  assert.deepEqual(searchDrop(clicks(310, 980, 8.9, 3.1)), { clicks: true, position: true })
  // The certificate and the speed of the server are no matter of the text.
  assert.equal(advice(still, ['http_redirect_missing', 'response_slow']).action, 'ctLeave')
  assert.equal(advice(still, ['http_redirect_missing', 'title_missing']).reason, 'title_missing')
  for (const path of ['/impressum', '/de/datenschutzerklaerung/', '/privacy-policy', '/agb.html'])
    assert.equal(advice(clicks(1, 90), ['description_missing'], path).action, 'ctLeave', path)
  assert.equal(
    advice(still, ['description_missing'], '/ratgeber/impressum-erstellen').action,
    'ctRefresh',
  )
  const gone = { ...page('/impressum'), issues: ['http_error'] as PageInsight['issues'], status: 404 }
  assert.equal(recommendation(gone, still).action, 'ctRedirect')
})

await test('clipped, nonadjacent or failed windows show observed rows without inventing a decline', () => {
  const data = report()
  assert.ok(data.previous)
  const invalid = [
    { ...data, current: { ...data.current, availableFrom: '2026-03-03' } },
    { ...data, previous: { ...data.previous, availableFrom: '2026-02-02' } },
    { ...data, current: { ...data.current, availableTo: '2026-03-25' } },
    { ...data, previous: { ...data.previous, availableTo: '2026-02-25' } },
    { ...data, previous: { ...data.previous, period: { from: '2026-01-31', to: '2026-02-27' } } },
    { ...data, unavailable: ['previous' as const] },
    { ...data, limited: ['previous' as const] },
  ]
  for (const snapshot of [data, ...invalid]) {
    const reading = searchReadings(snapshot, domain, snapshot === data, origin)(pagePath)
    assert.equal(reading.row?.clicks, 6)
    assert.equal(reading.previous, undefined)
    assert.equal(reading.declining, false)
    assert.equal(reading.losingPosition, false)
    assert.ok(!reading.overlap)
    assert.deepEqual(reading.matches[0]?.others, ['/winter/'])
    assert.equal(recommendation(page(), reading).action, 'ctLeave')
  }
  const direct = searchReadings(
    {
      ...data,
      totals: 'direct',
      unavailable: ['date'],
      current: { ...data.current, availableTo: '2026-03-25' },
      previous: { ...data.previous, availableTo: '2026-02-25' },
    },
    domain,
    false,
    origin,
  )(pagePath)
  assert.equal(direct.declining, true)
  assert.equal(direct.losingPosition, true)
})

await test('incomplete page or pair evidence cannot justify a merge review', () => {
  const data = report()
  for (const flag of ['limited', 'unavailable'] as const) {
    const read = (section: 'page' | 'queryPage') =>
      searchReadings({ ...data, [flag]: [section] }, domain, false, origin)(pagePath)
    const partialPage = read('page')
    assert.equal(partialPage.row, data.groups.page?.[0])
    assert.equal(partialPage.declining, false)
    assert.equal(partialPage.losingPosition, false)
    assert.equal(recommendation(page(), partialPage).action, 'ctLeave')
    const partialPair = read('queryPage')
    assert.equal(partialPair.declining, true)
    assert.equal(partialPair.matches[0]?.query, data.queryPages?.[0])
    assert.deepEqual(partialPair.matches[0]?.others, ['/winter/'])
    assert.ok(!partialPair.overlap)
    assert.equal(recommendation(page(), partialPair).action, 'ctRefresh')
  }
})

await test('search work requires the original row, a unique URL and a measured loss', () => {
  const data = report()
  const page = data.groups.page?.[0]
  const pair = data.queryPages?.[1]
  const foreign = data.queryPages?.[2]
  assert.ok(page && pair && pair.previous && foreign)
  const index = (snapshot: GoogleReport, row = pair) =>
    searchWorkIndex(snapshot, 'queryPage', row, domain, origin)
  assert.equal(index(data), undefined)
  data.totals = 'direct'
  assert.equal(index(data), 1)
  assert.equal(index(data, { ...pair }), undefined)
  assert.equal(index(data, foreign), undefined)
  assert.equal(index({ ...data, queryPages: [pair, { ...pair }] }), undefined)
  assert.equal(index({ ...data, limited: ['queryPage'] }), undefined)
  assert.equal(index({ ...data, unavailable: ['previous'] }), undefined)
  assert.equal(index({ ...data, limited: ['page'] }), 1)
  assert.equal(searchWorkIndex(data, 'page', page, domain, origin), 0)
  assert.equal(searchWorkIndex(data, 'page', page, domain, 'http://' + domain), undefined)
  const duplicate = { ...data, groups: { page: [page, { ...page }] } }
  assert.equal(searchWorkIndex(duplicate, 'page', page, domain, origin), undefined)
  pair.previous.clicks = pair.clicks
  assert.equal(index(data), 1)
  pair.previous.position = null
  assert.equal(index(data), undefined)
})

await test('report filters agree with content on ambiguous pairs and incomplete comparisons', () => {
  const data = report()
  const first = data.queryPages?.[0]
  const second = data.queryPages?.[1]
  assert.ok(first && second)
  const duplicated = { ...data, queryPages: [first, second, { ...second }] }
  const overlap = overlappingQueries(duplicated)
  assert.equal(overlap.size, 0)
  assert.deepEqual(searchReadings(duplicated, domain, false, origin)(pagePath).matches[0]?.others, [])
  const clipped = { ...data, current: { ...data.current, availableTo: '2026-03-25' } }
  const [row] = searchRows(clipped, 'page')
  assert.ok(row)
  assert.equal(row.clicks, values.clicks)
  assert.equal(row.prior, null)
  assert.equal(matchesFocus(row, 'decline', overlap), false)
})

await test('reading checks count only measured paragraphs and ignore old or short text', () => {
  const data = {
    words: 410,
    paragraphs: 3,
    sentences: 21,
    longestParagraph: 150,
    subheadings: 0,
    lists: 1,
  }
  assert.deepEqual(structureChecks(undefined), [])
  assert.deepEqual(structureChecks({ ...data, words: 119 }), [])
  assert.deepEqual(
    structureChecks(data).map((check) => check.label),
    ['ctSentence', 'ctSubheadings'],
  )
  const checks = structureChecks({ ...data, paragraphWords: 315 })
  assert.equal(checks[1]?.value, 105)
  assert.deepEqual(
    checks.map((check) => check.pass),
    [true, true, false],
  )
  assert.equal(structureChecks({ ...data, paragraphWords: 363 })[1]?.pass, false)
})

await test('suggestions use observed anchors, exclude old links and disregard terms common to every page', () => {
  const source = page()
  const candidate = page('/rosen/', 'Rosen und Wetter')
  const existing = page('/garten/', 'Garten mit Rosen')
  const irrelevant = page('/kontakt/', 'Kontakt')
  const unsafe = page('/blumen/', 'Rosen sicher versenden')
  assert.ok(unsafe.facts)
  unsafe.facts.noindex = true
  assert.deepEqual(linkTargets(source, [source, candidate], new Set()), [])
  const results = linkTargets(
    source,
    [source, candidate, existing, irrelevant, unsafe],
    new Set([existing.urlId]),
  )
  assert.deepEqual(results, [{ candidate, anchor: 'Rosen und Wetter', shared: ['rosen'] }])
  const available = [source, candidate, existing, irrelevant, unsafe]
  assert.deepEqual(linkTargets(source, available, new Set([existing.urlId]), true), [
    { candidate, anchor: 'Rosen Pflege', shared: ['rosen'] },
  ])
  assert.deepEqual(linkTargets(unsafe, available, new Set(), true), [])
  assert.deepEqual(linkTargets({ ...source, status: 404 }, available, new Set(), true), [])
  assert.deepEqual(
    linkTargets(source, [source, { ...candidate, incoming: 0 }, irrelevant], new Set(), true),
    [],
  )
  assert.equal(contentKind(page('/')), 'ctHome')
  assert.equal(contentKind({ ...candidate, status: 404 }), 'ctURL')
})

await test('ranking comparisons require the identical URL, source, prior time and depth', () => {
  const position = Position.parse({
    observedAt: Date.now(),
    url: origin + '/',
    organic: 2,
    absolute: 3,
    depth: 5,
    source: 'manual',
  })
  const previous = {
    ...position,
    url: 'https://GARTEN.example',
    observedAt: position.observedAt - 1000,
    organic: 3,
  }
  assert.equal(previousRank({ position, previous }), 3)
  assert.equal(previousRank({ position, previous }, previous.observedAt), 3)
  assert.equal(previousRank({ position, previous }, previous.observedAt + 1), null)
  for (const change of [
    { url: href },
    { url: 'http://garten.example/' },
    { url: null },
    { depth: 10 },
    { source: 'file' as const },
    { observedAt: position.observedAt },
  ]) {
    assert.equal(previousRank({ position, previous: { ...previous, ...change } }), null)
  }
})

await test('local markdown analysis keeps scanability and uncited figures separate from the score', () => {
  const text = [
    '## Schnitt im Herbst',
    'Die Ernte steigt um 25 Prozent.',
    'In 2024 berichtete [Fachblatt](https://beispiel.example/bericht/2024) darüber.',
    '1. Werkzeug auswählen\n2. Werkzeug reinigen',
    '![Zweig](/bilder/25.jpg)',
  ].join('\n\n')
  const result = assessText(text, '', '', 'de')
  assert.equal(result.paragraphs, 4)
  assert.equal(result.shortParagraphs, 1)
  assert.equal(result.links, 1)
  assert.equal(result.lists, 1)
  assert.equal(result.headings, 1)
  assert.deepEqual(result.unlinkedNumbers, [1])
  assert.equal(result.total, 1)
  assert.equal(result.passed, 1)
  assert.doesNotMatch(JSON.stringify(result), /Fachblatt|Schnitt im Herbst|beispiel.example/)
})
