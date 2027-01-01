import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { assess, auditIssue, review, type Context } from '../../packages/core/src/action-evidence.ts'
import {
  groupRepairs,
  repairGroup,
  type AuditSuggestion,
} from '../../packages/core/src/audit-suggestions.ts'
import { auditCard, dataCard } from '../../packages/core/src/review-cards.ts'
import { repairWords } from '../../packages/core/src/finding-words.ts'
import { ReviewCard, ReviewChoice } from '@crawlfoundry/contracts/task-work'
import { CreatePackage, DataSnapshot, type Rule } from '@crawlfoundry/contracts/evidence'
import { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Position } from '@crawlfoundry/contracts/keywords'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import {
  assessText,
  lossWindow,
  positionChange,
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

await test('a gap needs its own subject, a local match and a credible source', async () => {
  const now = Date.now()
  const context: Context = {
    domain,
    now,
    country: 'DE',
    area: 'bremen',
    business: ['kletterrosen duengen'],
    pages: new Map(),
    rivals: new Set(['beet example', 'portal example']),
    search: null,
  }
  const check = (keyword: string, patch: object = {}, chosen = false) =>
    assess(
      DataSnapshot.parse({
        source: 'gap',
        rival: 'beet.example',
        url: 'https://beet.example/pflege',
        keyword,
        volume: 60,
        position: 10,
        ...patch,
      }),
      now,
      context,
      chosen,
    )
  const phrase = 'Kletterrosen düngen'
  assert.ok('key' in (await check(phrase)))
  assert.ok('key' in (await check(phrase + ' Bremen')))
  assert.deepEqual(await check(phrase + ' Leipzig'), { reason: 'place' })
  for (const suffix of [' in der Nähe', ' Kontakt', ' beet', ' Login'])
    assert.deepEqual(await check(phrase + suffix), { reason: 'navigation' })
  for (const keyword of ['Kletterrosen online', phrase + ' Phantasiename', 'Wanderschuhe düngen'])
    assert.ok('reason' in (await check(keyword)))
  assert.deepEqual(await check(phrase, { position: 11 }), { reason: 'small_sample' })
  assert.deepEqual(await check(phrase, { volume: null }), { reason: 'small_sample' })
  assert.deepEqual(
    await check(phrase, { rival: 'portal.example', url: 'https://portal.example/pflege' }),
    { reason: 'platform' },
  )
  assert.deepEqual(await check(phrase, { url: 'https://fremd.example/' }), { reason: 'foreign' })
  // A village of that name is no reason once the website itself writes the word.
  context.country = 'CH'
  assert.deepEqual(await check('Hochbeet bauen'), { reason: 'place' })
  context.business.push('hochbeet bauen', 't shirt bedrucken')
  assert.ok('key' in (await check('Hochbeet bauen')))
  assert.ok('key' in (await check('T-Shirt bedrucken')))
  assert.deepEqual(await check('Hochbeet x bauen'), { reason: 'navigation' })
  // A person decides about the topic, never about a broken or foreign finding.
  assert.ok('key' in (await check('Wanderschuhe düngen', {}, true)))
  assert.deepEqual(await check('Wanderschuhe düngen', { url: 'https://fremd.example/' }, true), {
    reason: 'foreign',
  })
  context.search = report()
  context.search.groups.query = [{ ...values, name: phrase, previous: null }]
  assert.deepEqual(await check(phrase), { reason: 'already_visible' })
})

await test('one gap keeps the strongest spelling, its evidence and the matching page', async () => {
  const now = Date.now()
  const target = { path: pagePath, topic: 'custom bikes', status: 200, blocked: false, merge: false }
  const context: Context = {
    domain,
    now,
    country: 'DE',
    pages: new Map([[pagePath, target]]),
    business: ['custom bikes'],
    rivals: new Set(['beet example']),
    area: '',
    search: null,
  }
  const raw = ['custom bikes bikes', 'bikes custom', 'custom bikes'].map((keyword, i) => ({
    ref: String(i).repeat(64),
    checkedAt: now,
    finding: DataSnapshot.parse({
      source: 'gap',
      keyword,
      rival: 'beet.example',
      url: 'https://beet.example/bikes',
      position: 4,
      volume: 40 + i,
    }),
  }))
  const { suggestions, rejected } = await review(raw, context)
  const [item] = suggestions
  assert.ok(item)
  assert.equal(suggestions.length, 1)
  assert.equal(item.ref, raw[2]?.ref)
  assert.equal(rejected.size, 2)
  const card = ReviewCard.parse(dataCard(item, context, {}))
  assert.equal(card.action, 'improve')
  assert.equal(card.steps[0]?.code, 'reviewImprove')
  assert.deepEqual(card.pages, [href])
  assert.equal(card.evidence.length, 3)
  // An older, higher figure of the same keyword neither leads nor stands beside the newer one.
  const older = (index: number, volume: number) => {
    const row = raw[index]
    assert.ok(row)
    const finding = DataSnapshot.parse({ ...row.finding, volume })
    return { ref: String(index + 5).repeat(64), checkedAt: now - 3 * 86_400_000, finding }
  }
  for (const list of [
    [older(2, 90), older(1, 80), ...raw],
    [...raw, older(1, 80), older(2, 90)],
  ]) {
    const [lead] = (await review(list, context)).suggestions
    assert.ok(lead)
    assert.equal(lead.ref, raw[2]?.ref)
    const facts = dataCard(lead, context, {}).evidence
    assert.equal(facts.length, 3)
    assert.ok(facts.every(({ checkedAt }) => checkedAt === now))
  }
  const tied = raw.map((item) => ({
    ...item,
    finding: DataSnapshot.parse({ ...item.finding, volume: 60 }),
  }))
  const preferred = (await review(tied, context)).suggestions[0]
  assert.equal(preferred?.ref, raw[2]?.ref)
  assert.equal(preferred?.support?.length, 2)
  assert.equal((await review(tied.slice(0, 2), context)).suggestions[0]?.ref, raw[0]?.ref)
  context.business = []
  context.pages.clear()
  const second = '/angebote/bikes'
  context.pages.set('/shop/rad', { ...target, path: '/shop/rad', topic: 'custom bikes handarbeit' })
  context.pages.set(second, { ...target, path: second, merge: true })
  const both = (await review(raw, context)).suggestions
  assert.equal(both.length, 1)
  assert.equal(both[0]?.targetPage, origin + second)
  assert.equal(dataCard(both[0], context, {}).action, 'improve')
  // A hyphen on either side is the same spelling.
  const hyphen = structuredClone(tied)
  if (hyphen[2]?.finding.source === 'gap') hyphen[2].finding.keyword = 'Custom-Bikes'
  assert.equal((await review(hyphen, context)).suggestions[0]?.ref, raw[2]?.ref)
  const search = report()
  // As Google delivers it: marked as partial, the last days still missing.
  assert.equal(search.partial, true)
  search.current.availableTo = search.current.period.from
  search.groups.page = [
    { ...values, name: origin + second, previous: null },
    { ...values, name: origin + '/shop/rad', impressions: 140, previous: null },
  ]
  context.search = search
  const chosen = async () => (await review(raw, context)).suggestions[0]?.targetPage
  assert.equal(await chosen(), origin + '/shop/rad')
  search.limited = ['page']
  assert.equal(await chosen(), origin + second)
  search.limited = []
  search.current.availableTo = '2000-01-01'
  assert.equal(await chosen(), origin + second)
  delete search.current.availableTo
  search.groups.page[0]!.impressions = 140
  assert.equal(await chosen(), origin + second)
  context.search = null
  context.pages.clear()
  for (const path of ['/glossar/bikes', '/en/glossary/custom'])
    context.pages.set(path, { ...target, path })
  assert.deepEqual((await review(raw, context)).suggestions, [])
  context.pages.clear()
  const path = '/artikel/rad'
  context.pages.set(path, { ...target, path, topic: 'fremdrad bikes' })
  const article = {
    ...raw[0]!,
    finding: DataSnapshot.parse({ ...raw[0]!.finding, keyword: 'Fremdrad Bikes' }),
  }
  assert.deepEqual((await review([article], context)).suggestions, [])
  context.pages.clear()
  context.business = ['custom bikes']
  const create = (await review(raw, context)).suggestions[0]
  assert.ok(create)
  assert.equal(dataCard(create, context, {}).action, 'write')
  assert.equal((await review(tied, context)).suggestions[0]?.ref, raw[0]?.ref)
})

await test('the same action on the same page has one proposal and additional evidence', async () => {
  const now = Date.now()
  const target = { path: pagePath, topic: 'rosen pflegen', status: 200, blocked: false, merge: false }
  const context: Context = {
    domain,
    now,
    business: [],
    area: '',
    rivals: new Set(),
    search: null,
    pages: new Map([[pagePath, target]]),
  }
  const finding = DataSnapshot.parse({
    source: 'ranking',
    keyword: 'Rosen pflegen',
    position: 5,
    url: href,
  })
  const market = { source: 'market', keyword: 'Rosen pflegen', position: 5, url: href, volume: 110 }
  const signal = (patch: object) => DataSnapshot.parse({ ...market, signal: 'striking', ...patch })
  const first = { ref: 'a'.repeat(64), checkedAt: now, finding }
  const second = { ref: 'b'.repeat(64), checkedAt: now, finding: signal({}) }
  const result = await review([first, second], context)
  assert.equal(result.suggestions.length, 1)
  assert.deepEqual(result.suggestions[0]?.support?.[0]?.finding, second.finding)
  assert.equal(result.rejected.get(second.ref), 'duplicate')
  const check = (item: DataSnapshot) => assess(item, now, context)
  assert.ok('key' in (await check(signal({ signal: 'authority', own: 25, average: 75 }))))
  assert.deepEqual(await check(signal({ signal: 'authority', own: 25, average: 74 })), {
    reason: 'wrong_action',
  })
  target.merge = true
  assert.deepEqual(await check(finding), { reason: 'overlap' })
  target.merge = false
  target.blocked = true
  assert.deepEqual(await check(finding), { reason: 'wrong_action' })
  target.blocked = false
  const age = 30 * 86400000
  assert.ok('key' in (await assess(finding, now - age, context)))
  assert.deepEqual(await assess(finding, now - age - 1, context), { reason: 'stale' })
  assert.equal(auditIssue('title_missing', now, false, now), undefined)
  assert.equal(auditIssue('title_missing', now - age - 1, false, now), 'stale')
  assert.equal(auditIssue('noindex', now, false, now), 'wrong_action')
  assert.equal(auditIssue('response_very_slow', now, true, now), 'unverified')
  assert.equal(auditIssue('response_very_slow', now, false, now), undefined)
  assert.equal(auditIssue('heading_missing', now, true, now), 'unverified')
  const spam = (links: number) =>
    check(DataSnapshot.parse({ source: 'spam', domain: 'other.example', links, spam: 80 }))
  assert.ok('key' in (await spam(10)))
  assert.deepEqual(await spam(9), { reason: 'small_sample' })
  const link = (status: number) =>
    check(
      DataSnapshot.parse({
        source: 'link',
        url: origin + '/alt',
        links: 1,
        status,
      }),
    )
  assert.ok('key' in (await link(404)))
  assert.deepEqual(await link(403), { reason: 'unverified' })
  context.search = report()
  context.search.totals = 'direct'
  const pair = context.search.queryPages?.[0]
  assert.ok(pair)
  pair.impressions = 29
  assert.deepEqual(await check(finding), { reason: 'small_sample' })
  pair.impressions++
  assert.ok('key' in (await check(finding)))
  const feature = signal({ signal: 'feature', traffic: 200, features: ['featured_snippet'] })
  pair.clicks = 0
  assert.deepEqual(await check(feature), { reason: 'no_clicks' })
  pair.clicks++
  assert.ok('key' in (await check(feature)))
  target.topic = 'keyword datenbank'
  const keyword = 'keyword datenbanken'
  pair.name = keyword
  pair.clicks = 0
  const chance = signal({ keyword, signal: 'pageTwo', position: 14 })
  pair.position = 10
  assert.deepEqual(await check(chance), { reason: 'no_clicks' })
  pair.position = 14
  assert.ok('key' in (await check(chance)))
  context.search = 'unknown'
  assert.deepEqual(await check(chance), { reason: 'search_unknown' })
})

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
  data.totals = 'direct'
  const peer = data.queryPages?.[1]
  assert.ok(peer)
  const target = page()
  const action = (snapshot: GoogleReport, stale = false) =>
    recommendation(target, searchReadings(snapshot, domain, stale)(pagePath)).action
  assert.equal(action(data), 'ctRefresh')
  data.groups.page?.push({ ...values, name: peer.page, impressions: 180, previous: old })
  peer.impressions = 9
  assert.equal(action(data), 'ctRefresh')
  peer.impressions = 150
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
  for (const status of [403, 429, 503, null]) {
    const { action } = recommendation({ ...missing, status }, active)
    assert.notEqual(action, 'ctRedirect')
    assert.notEqual(action, 'ctRemove')
  }
})

await test('advice names only what somebody can do about the content', () => {
  const clicks = (now: number, before: number, position = 5, was = 5) => {
    const data = report()
    const [row] = data.groups.page ?? []
    assert.ok(row?.previous)
    Object.assign(row, { clicks: now, position })
    Object.assign(row.previous, { clicks: before, position: was })
    const queryPages = [{ ...row, name: 'rosen pflegen', page: row.name }]
    return searchReadings({ ...data, totals: 'direct', queryPages }, domain, false)(pagePath)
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

await test('positions require the same queries and comparable demand', () => {
  const data = report()
  data.totals = 'direct'
  const query = data.queryPages?.[0]
  const row = data.groups.page?.[0]
  assert.ok(row?.previous && query?.previous && data.previous)
  const reading = () => searchReadings(data, domain, false)(pagePath)
  const drop = () => searchDrop(reading()).position
  assert.equal(drop(), true)
  assert.equal(positionChange([{ query: { ...query, previous: null } }]), null)
  for (const side of [query, query.previous, row, row.previous]) {
    side.impressions = 29
    assert.equal(drop(), false)
    side.impressions = 30
    assert.equal(drop(), true)
  }
  row.clicks = row.previous.clicks + 1
  assert.equal(drop(), false)
  row.clicks--
  query.name = 'sommer pflegen'
  assert.equal(drop(), false)
  assert.equal(reading().seasonal, true)
  query.name = 'rosen pflegen'
  data.previous.period = { from: '2026-03-01', to: '2026-03-08' }
  data.current.period = { from: '2026-03-09', to: '2026-03-16' }
  assert.equal(lossWindow(data), 'weekdays')
  // 88 delivered days of 90 start on another weekday. One more or less says nothing by then.
  data.previous.period = { from: '2026-05-22', to: '2026-08-19' }
  data.current.period = { from: '2026-08-20', to: '2026-11-17' }
  data.previous.availableTo = '2026-08-17'
  data.current.availableTo = '2026-11-15'
  assert.equal(lossWindow(data), 'matched')
  delete data.previous.availableTo
  delete data.current.availableTo
  data.current.period = { from: '2026-12-24', to: '2026-12-30' }
  data.previous.period = { from: '2026-12-17', to: '2026-12-23' }
  assert.equal(lossWindow(data), 'season')
  assert.equal(drop(), false)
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
  data.totals = 'direct'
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
  assert.equal(index(data), undefined)
  data.groups.page?.push({ ...values, name: pair.page, previous: old })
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

await test('ranking comparisons require the identical URL, source, prior time and sufficient depth', () => {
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
  assert.equal(previousRank({ position, previous: { ...previous, depth: 10 } }), 3)
  assert.equal(previousRank({ position, previous }, previous.observedAt), 3)
  assert.equal(previousRank({ position, previous }, previous.observedAt + 1), null)
  for (const change of [
    { url: href },
    { url: 'http://garten.example/' },
    { url: null },
    { depth: 10, organic: 6 },
    { depth: 2 },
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

await test('review cards use real values only, including zero and comparable pages', () => {
  const now = Date.now()
  const search = report()
  const context: Context = {
    domain,
    now,
    search,
    searchAt: now,
    pages: new Map(),
    area: '',
    business: [],
    rivals: new Set(),
  }
  const item = {
    ref: 'a'.repeat(64),
    checkedAt: now,
    finding: DataSnapshot.parse({ source: 'ranking', position: 5, url: href, keyword: 'rosen pflegen' }),
  }
  const card = () => ReviewCard.parse(dataCard(item, context, {}))
  assert.equal('chart' in card(), false)
  const other = { ...values, name: origin + '/rot', impressions: 29, clicks: 0, previous: null }
  search.groups.page?.push(other)
  assert.equal(card().chart, undefined)
  other.impressions = 30
  assert.deepEqual(card().chart?.clicksPerHundred, { page: 5, others: 0, pages: 1 })
  other.position = 6
  assert.equal(card().chart, undefined)
  const evidence = Array.from({ length: 4 }, () => ({ finding: item.finding, checkedAt: now }))
  const supported = dataCard({ ...item, support: evidence }, context, {})
  assert.equal(supported.evidence.length, 3)
  assert.ok(ReviewCard.safeParse(supported).success)
  for (const patch of [
    { steps: [] },
    { steps: Array(4).fill(supported.steps[0]) },
    { evidence: [...supported.evidence, supported.evidence[0]] },
    { trace: 'private' },
  ])
    assert.equal(ReviewCard.safeParse({ ...supported, ...patch }).success, false)
})

await test('audit repairs share a rule and host, and keep page-specific fixes separate', () => {
  const auditId = randomUUID()
  const item = (rule: Rule, path: string, host?: string): AuditSuggestion => {
    const cluster = repairGroup(rule, path, host)
    return {
      title: rule,
      finding: CreatePackage.parse({ auditId, urlId: randomUUID(), rule }),
      path,
      status: 200,
      fresh: false,
      ...(cluster && { cluster }),
    }
  }
  const paths = ['/', '/garten/', '/kontakt/', '/pflege/', '/a/', '/b/', '/c/']
  const rows = paths.map((path) => item('viewport_missing', path))
  for (const rule of ['title_duplicate', 'description_duplicate'] as const) {
    const key = repairGroup(rule, '/a', undefined, 'Beetpflege')
    assert.ok(key)
    assert.equal(key, repairGroup(rule, '/b', undefined, 'Beetpflege'))
    assert.notEqual(key, repairGroup(rule, '/b', undefined, 'Rosenpflege'))
  }
  const destination = repairGroup('http_error', '/weg', undefined, 'weg')
  assert.ok(destination)
  assert.equal(destination, repairGroup('link_broken', '/a', undefined, 'weg'))
  assert.notEqual(destination, repairGroup('link_broken', '/a', undefined, 'anders'))
  const mixed = groupRepairs([
    ...rows,
    item('viewport_missing', '/', 'shop.garten.example'),
    item('description_missing', '/rose/'),
    item('description_missing', '/beet/'),
    item('title_multiple', '/beet/a'),
    item('title_multiple', '/beet/b'),
    item('title_multiple', '/rose/b'),
    item('link_broken', '/beet/a'),
    item('link_broken', '/beet/b'),
  ])
  const cards = mixed.map((row) => ReviewCard.parse(auditCard(row, Date.now())))
  assert.deepEqual(
    cards.map(({ statement }) => statement.code === 'reviewIssue' && statement.pages),
    [7, 1, 2, 2, 1, 1, 1],
  )
  assert.deepEqual(cards[0]?.pages, paths.slice(0, 5))
  assert.notEqual(cards[0]?.ref, auditCard(groupRepairs(rows.slice(0, 6))[0]!, Date.now()).ref)
  for (const pageCount of [3, 250]) {
    const all = Array.from({ length: pageCount }, (_, i) => item('heading_missing', '/p' + i))
    const grouped = groupRepairs(all)
    assert.equal(grouped.length, 1)
    const card = ReviewCard.parse(auditCard(grouped[0]!, Date.now()))
    assert.deepEqual(card.statement, { code: 'reviewIssue', rule: 'heading_missing', pages: pageCount })
    const group = { pageCount, pages: card.pages }
    const de = repairWords(group, 'de', 'Hauptüberschrift fehlt')
    const en = repairWords(group, 'en', 'Missing heading')
    assert.ok(de.goal.includes(`alle ${pageCount} Seiten`))
    assert.ok(en.goal.includes(`all ${pageCount} pages`))
    for (const words of [de, en]) {
      assert.match(words.title, /Site Audit/)
      assert.ok(words.title.includes(card.pages.join(', ')))
      assert.equal(words.title.includes('/p5'), false)
      assert.equal(words.title.includes('245'), pageCount === 250)
      assert.match(words.goal, /Vorlage|template/)
      assert.deepEqual(
        words.evidence.slice(0, 5).map((e) => e.value),
        card.pages,
      )
    }
  }
})

await test('loss evidence names two complete consecutive periods of at least four weeks', async () => {
  const now = Date.now()
  const card = async (search: GoogleReport) => {
    const context: Context = {
      domain,
      now,
      search,
      searchAt: now,
      pages: new Map(),
      area: '',
      business: [],
      rivals: new Set(),
    }
    const finding = DataSnapshot.parse({
      source: 'ranking',
      position: 5,
      url: href,
      keyword: 'rosen pflegen',
    })
    const { suggestions } = await review([{ ref: 'a'.repeat(64), checkedAt: now, finding }], context)
    assert.ok(suggestions[0])
    return ReviewCard.parse(dataCard(suggestions[0], context, {}))
  }
  const data = report()
  data.totals = 'direct'
  const first = await card(data)
  assert.equal(first.action, 'recover')
  assert.deepEqual(first.evidence[0]?.fact, {
    code: 'reviewLoss',
    clicks: 6,
    before: 12,
    from: '2026-03-01',
    to: '2026-03-28',
    previousFrom: '2026-02-01',
    previousTo: '2026-02-28',
  })
  assert.ok(data.previous)
  const { current, previous } = data
  for (const search of [
    { ...data, previous: null },
    { ...data, limited: ['previous' as const] },
    { ...data, unavailable: ['page' as const] },
    { ...data, current: { ...current, days: [{ ...values, date: '2026-03-14' }] } },
    { ...data, previous: { ...previous, period: { from: '2026-01-31', to: '2026-02-27' } } },
    {
      ...data,
      current: { ...current, period: { from: '2026-03-01', to: '2026-03-21' } },
      previous: { ...previous, period: { from: '2026-02-08', to: '2026-02-28' } },
    },
    {
      ...data,
      current: { ...current, availableTo: '2026-03-21' },
      previous: { ...previous, availableTo: '2026-02-21' },
    },
  ]) {
    const fallback = await card(search)
    assert.equal(fallback.action, 'improve')
    assert.equal(
      fallback.evidence.some(({ fact }) => fact.code === 'reviewLoss'),
      false,
    )
  }
})

await test('review accepts only references and exactly one reason per rejection', () => {
  const ref = 'b'.repeat(64)
  for (const reason of ['later', 'not_relevant', 'wrong_finding'])
    assert.ok(ReviewChoice.safeParse({ kind: 'reject', ref, reason }).success)
  assert.ok(ReviewChoice.safeParse({ kind: 'plan', refs: [ref] }).success)
  assert.ok(ReviewChoice.safeParse({ kind: 'undo', decisionId: randomUUID() }).success)
  for (const input of [
    { kind: 'plan', refs: [] },
    { kind: 'plan', refs: [ref, ref] },
    { kind: 'plan', refs: [ref], finding: {} },
    { kind: 'reject', ref },
    { kind: 'reject', ref, reason: ['later', 'not_relevant'] },
    { kind: 'reject', ref, reason: 'not_now' },
    { kind: 'reject', ref, reason: 'later', until: Date.now() },
    { kind: 'undo', ref },
  ])
    assert.equal(ReviewChoice.safeParse(input).success, false)
})
