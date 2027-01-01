import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  ComparisonReason,
  ComparisonView,
  placeStateOf,
  type Answer,
  type GooglePage,
  type Result,
} from '@crawlfoundry/contracts/content-comparison'
import type { contentComparison } from '@crawlfoundry/database'
import { honest } from '../../packages/core/src/comparison-honest.ts'
import { textRefusal } from '../../packages/core/src/comparison-text.ts'
import { comparisonTopics } from '../../packages/core/src/content-comparison-topics.ts'
import { passagesOf } from '../../packages/core/src/passages.ts'
import { resultOf } from '../browser/content-comparison-fixture.ts'

const phrase = 'Welches SEO-Tool eignet sich für Agenturen?'
const domain = 'werkzeug.example'
function page(
  host: string,
  path: string,
  title: string,
  text: string,
  role: 'own' | 'cited' | 'result',
) {
  const id = randomUUID()
  const url = 'https://' + host + path
  const value: contentComparison.WorkPage = {
    id,
    host,
    url,
    urlKey: id,
    role,
    place: role === 'result' ? 1 : null,
    facts: {
      title,
      headings: [...text.matchAll(/^## (.+)$/gmu)].map((match) => match[1]!),
      kind: 'guide',
    },
    reason: null,
    whole: true,
    attempts: 1,
    state: 'ready',
    leaseUntil: null,
    readAt: 1,
    passages: passagesOf({ key: id, version: '1', text }),
  }
  return value
}
const own = page(
  domain,
  '/blog/ist-seo-tot',
  'Ist SEO tot?',
  [
    '## Was kostet eine Prüfung?',
    'Eine Prüfung kostet 20 Euro.',
    '## Was du diese Woche tun kannst',
    'Prüfe diese Woche deine Titel und deine Überschriften.',
    '## Für wen es nichts ist',
    'Für wen es nichts ist, der braucht keine Prüfung.',
  ].join('\n'),
  'own',
)
const cited = page(
  'vergleich.example',
  '/seo-tools',
  'SEO-Tools für Agenturen',
  [
    '## Was kostet ein SEO-Tool für Agenturen?',
    'Ein SEO-Tool für Agenturen kostet 120 Euro im Monat.',
    '## Was kostet eine Prüfung?',
    'Eine Prüfung kostet 90 Euro.',
  ].join('\n'),
  'cited',
)
const answer: Answer = {
  provider: 'perplexity',
  state: 'ready',
  reason: null,
  noOverview: false,
  text: 'Ein SEO-Tool für Agenturen kostet zwischen 100 und 200 Euro im Monat. Eine Prüfung kostet 50 Euro.',
  mentionedAt: null,
  measuredAt: 1,
  sources: [cited.id],
}
const input = { phrase, language: 'de', pages: [own, cited], answers: [answer], asOf: 1 }

await test('only questions of others that belong to the search appear', async () => {
  const { topics } = await comparisonTopics(input)
  assert.deepEqual(
    topics.map(({ question }) => question),
    ['Was kostet ein SEO-Tool für Agenturen?'],
  )
  // The own website alone never brings up a question.
  assert.deepEqual((await comparisonTopics({ ...input, pages: [own], answers: [] })).topics, [])
})

await test('a related question of Google needs no shared word, but another website that says something', async () => {
  const ask = (pages: contentComparison.WorkPage[]) =>
    comparisonTopics({
      ...input,
      pages,
      answers: [{ ...answer, sources: [] }],
      questions: ['Was kostet eine Prüfung?'],
    })
  const shown = (await ask([own, cited])).topics.map(({ question }) => question)
  assert.ok(shown.includes('Was kostet eine Prüfung?'), shown.join())
  assert.deepEqual((await ask([own])).topics, [])
})

await test('parts of a sentence are no questions', async () => {
  const texts = ['one.example', 'two.example'].map((host) =>
    page(
      host,
      '/seo-tools',
      'SEO-Tools',
      [
        '## Was du für SEO-Tools brauchst',
        'Du brauchst für SEO-Tools nur einen Browser.',
        '## Wie ein SEO-Tool hilft',
        'Ein SEO-Tool hilft beim Finden von Fehlern.',
        '## Wie hilft ein SEO-Tool?',
        'Ein SEO-Tool hilft beim Finden von Fehlern.',
      ].join('\n'),
      'cited',
    ),
  )
  const { topics } = await comparisonTopics({ ...input, pages: texts, answers: [] })
  assert.deepEqual(
    topics.map(({ question }) => question),
    ['Wie hilft ein SEO-Tool?'],
  )
})

await test('one shared word is no matching page, a clear match is', async () => {
  const missing = (await comparisonTopics(input)).own
  assert.ok('reason' in missing)
  assert.equal(missing.reason, 'no_match')
  assert.deepEqual(
    missing.nearest.map(({ url }) => url),
    [own.url],
  )
  const fitting = page(domain, '/agenturen', 'SEO-Tool für Agenturen', 'Ein Werkzeug für alle.', 'own')
  const found = (await comparisonTopics({ ...input, pages: [own, fitting, cited] })).own
  assert.ok('url' in found)
  assert.equal(found.url, fitting.url)
  // Somebody who names the page decides.
  const chosen = (await comparisonTopics({ ...input, ownChoice: own.url })).own
  assert.ok('url' in chosen)
  assert.equal(chosen.how, 'chosen')
})

await test('a missing place says how much is known about it', () => {
  const state = (google: GooglePage) => placeStateOf(null, google)
  assert.equal(state({ state: 'ready', unknown: [] }), 'outside')
  assert.equal(state({ state: 'empty', unknown: [] }), 'outside')
  assert.equal(state({ state: 'ready', unknown: [4] }), 'unclear')
  assert.equal(state({ state: 'failed', unknown: [] }), 'unknown')
  assert.equal(state({ state: 'open', unknown: [] }), 'unknown')
  assert.equal(placeStateOf(3, { state: 'failed', unknown: [1] }), 'ranked')
})

function viewOf(result: Result, serp: 'ready' | 'failed' | 'unknown'): ComparisonView {
  return ComparisonView.parse({
    ...{ id: randomUUID(), number: 1, phrase, market: 'DE', language: 'de', device: 'desktop' },
    ...{ location: null, assistants: [], ownChoice: null, method: 'words', state: 'partial' },
    ...{ reason: 'supplier', createdAt: 1, finishedAt: 2, expiresAt: 3, visibility: true },
    parts: [
      {
        ...{ operationId: randomUUID(), kind: 'serp', provider: null, state: serp },
        reason: serp === 'ready' ? null : 'supplier',
      },
    ],
    ...{ progress: { done: 1, total: 1 }, own: result.own, result, entries: {}, chargedCents: 0 },
  })
}

await test('results from before keep what is proven and lose what never was', async () => {
  const fresh = await comparisonTopics(input)
  const source = (id: string) => fresh.sources.find((row) => row.id === id)!
  const cells = (level: 'own' | 'cited') => [
    { source: (level === 'own' ? own : cited).id, level: 'mentioned' as const },
  ]
  const quoted = (id: string, text: string) => ({ text, source: id, start: 0, end: text.length })
  const old: Result = {
    ...fresh,
    topics: [
      ...fresh.topics,
      ...['Was du diese Woche tun kannst?', 'Für wen es nichts ist?'].map((question, i) => ({
        id: 'old' + i,
        question,
        type: 'other' as const,
        cells: cells('own').map((cell) => ({ ...cell, quote: quoted(own.id, 'Ein eigener Satz.') })),
      })),
    ],
    own: { url: own.url, title: 'Ist SEO tot?', place: null, how: 'words' },
    drafts: [{ topic: 'old0', parts: [{ gap: 'old0', label: 'Was fehlt?' }] }],
  }
  const view = honest(viewOf(old, 'failed'))
  const { result } = view
  assert.ok(result)
  assert.deepEqual(
    result.topics.map(({ question }) => question),
    fresh.topics.map(({ question }) => question),
  )
  assert.deepEqual(result.drafts, [])
  assert.ok('reason' in result.own && result.own.reason === 'no_match')
  assert.deepEqual(view.own, result.own)
  assert.equal(result.google?.state, 'failed')
  const row = result.sources.find(({ id }) => id === source(cited.id).id)
  assert.ok(row && row.role !== 'answer')
  assert.deepEqual([row.place, row.placeState], [null, 'unknown'])
  // What REST and MCP answer still fits their contract, also after a second reading.
  assert.deepEqual(honest(ComparisonView.parse(view)), view)
})

await test('an old results page with gaps never says that a website stands outside', () => {
  // Stored before the results page was kept with its gaps.
  const old = (results: number) => {
    const { google, ...rest } = resultOf(domain, { results, assistants: [] })
    void google
    return rest
  }
  const whole = honest(viewOf(old(10), 'ready')).result
  const gaps = honest(viewOf(old(7), 'ready')).result
  assert.equal(whole?.google?.state, 'ready')
  assert.deepEqual([whole?.google?.unknown, gaps?.google?.unknown], [[], [8, 9, 10]])
  const open = honest(viewOf(old(0), 'unknown')).result
  assert.equal(open?.google?.state, 'open')
})

await test('the named refusal of a text survives, also one that is added later', () => {
  const refused = (reason: string, busy = false, personal = false) =>
    textRefusal({ ok: false, confirmedUnbilled: true, busy, reason: reason as never }, personal)
  for (const reason of ['provider_balance', 'provider_access', 'model_unavailable', 'model_price'])
    assert.deepEqual(refused(reason, reason === 'provider_balance'), {
      reason: ComparisonReason.parse(reason),
    })
  assert.deepEqual(textRefusal({ ok: false, confirmedUnbilled: true, busy: true }), {
    reason: 'provider_busy',
  })
  assert.deepEqual(refused('Your credit balance is too low'), {})
  assert.deepEqual(refused('provider_balance', false, true), {})
  assert.deepEqual(refused('model_unavailable', false, true), { reason: 'model_unavailable' })
})
