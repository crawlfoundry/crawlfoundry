import { validQuestions } from '../../packages/core/src/providers/question-delivery.ts'
import { supportsQuestions } from '../../packages/core/src/providers/dataforseo-questions.ts'
import type { CheckAccount } from '../../packages/core/src/providers/check-account.ts'
import { aiSteps } from '../../packages/core/src/ai-check-plan.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StoredAnswers, type LiveAnswer, type BrandAnswers } from '@crawlfoundry/contracts/ai-tools'
import {
  answerSources,
  brandReport,
  brandTable,
  firstMention,
  matchesQuestion,
  questionCitation,
  questionFinding,
  requests,
  searches,
  sourceMap,
  verifiedJudgement,
} from '@crawlfoundry/contracts/ai-tools-report'
import {
  answerText,
  judgementRequest,
  liveAnswerRequest,
  readJudgement,
  readLiveAnswer,
  readSources,
  readStoredAnswers,
  readWebMood,
  storedAnswersRequest,
  webMoodRequest,
} from '@crawlfoundry/core/dataforseo-ai-tools'
import { VISIBILITY_MODEL_DEFAULTS } from '../../packages/core/src/providers/visibility-models.ts'
import * as recorded from '../fixtures/ai-answers.ts'

const place = { market: 'DE', language: 'de' } as const
const live = (engine: LiveAnswer['engine'], answer: string | null, more: Partial<LiveAnswer> = {}) =>
  ({ engine, answer, sources: [], searches: [], names: [], ...more }) satisfies LiveAnswer

await test('reads stored answers with volume, months and real sources', () => {
  const { report, partial } = readStoredAnswers(recorded.storedAnswers)
  assert.equal(partial, false)
  assert.deepEqual(StoredAnswers.parse(report), report)
  assert.equal(report.total, 157)
  const [first, second, third] = report.rows
  assert.deepEqual([first?.volume, first?.months.length], [260, 12])
  // Oldest month first, whatever order the supplier uses.
  assert.deepEqual([first?.months[0], first?.months.at(-1)], [150, 260])
  assert.equal(first?.monthKeys?.[0], '2025-11')
  assert.equal(first?.monthKeys?.at(-1), '2026-10')
  assert.equal(first?.seen, Date.UTC(2026, 9, 1, 21, 15, 29))
  assert.deepEqual(
    first?.sources.map((entry) => entry.url),
    ['https://www.radtest.example/ratgeber/laufrad', 'https://kindertest.example/ratgeber/laufrad'],
  )
  assert.doesNotMatch(first?.answer ?? '', /\]\(|\[\[?\d*\]/u)
  assert.deepEqual(second?.sources, [])
  assert.deepEqual([third?.engine, third?.months], ['chatgpt', []])
})

await test('stored volumes keep calendar gaps and never invent a month', () => {
  const row = { platform: 'google', question: 'a', answer: 'b', sources: null }
  const monthly_searches = [
    { year: 2026, month: 3, search_volume: 0 },
    { year: 2026, month: 2, search_volume: null },
    { year: 2026, month: 1, search_volume: 19 },
    { year: 2026, month: 13, search_volume: 7 },
    { year: 2026, month: 4, search_volume: 'bad' },
  ]
  const { report, partial } = readStoredAnswers({
    items: [
      { ...row, monthly_searches },
      { ...row, question: 'other' },
    ],
  })
  assert.equal(partial, false)
  assert.deepEqual(report.rows[0]?.months, [7, 19, 0])
  assert.deepEqual(report.rows[0]?.monthKeys, [null, '2026-01', '2026-03'])
  assert.equal(report.rows[1]?.monthKeys, undefined)
  const old = { ...report.rows[0], months: [10], monthKeys: undefined }
  assert.equal(StoredAnswers.parse({ ...report, rows: [old] }).rows[0]?.monthKeys, undefined)
})

await test('an unknown volume stays unknown and a broken row does not discard the rest', () => {
  const row = { platform: 'google', question: 'a', answer: 'b', sources: null, ai_search_volume: null }
  const { report, partial } = readStoredAnswers({
    total_count: 9,
    items: [row, { platform: 'google' }, 7],
  })
  assert.equal(partial, true)
  assert.equal(readStoredAnswers({ items: [7, {}, { ...row, answer: '  ' }] }).unreadable, 3)
  assert.equal(readStoredAnswers({ items: [row, row] }).unreadable, 0)
  assert.equal(report.total, 9)
  assert.equal(report.skipped, 2)
  assert.equal(report.rows[0]?.volume, null)
  assert.deepEqual(readStoredAnswers({ total_count: 0, items: null }).report.rows, [])
  assert.throws(() => readStoredAnswers({ items: 'x' }))
})

await test('reads every engine from its own format', () => {
  for (const engine of ['chatgpt', 'gemini', 'perplexity', 'aiMode', 'aiOverview'] as const) {
    const answer = readLiveAnswer(engine, recorded[engine])
    const text = answer.answer ?? ''
    assert.ok(text.includes('verstellbare Sitzhöhe') && text.includes('Innenbeinlänge'), engine)
    assert.deepEqual(
      answer.sources.map((entry) => entry.domain).toSorted(),
      [
        'elternblatt.example',
        'kindertest.example',
        engine === 'chatgpt' ? 'shop.radhaus.example' : 'radtest.example',
      ],
      engine,
    )
    assert.ok(
      answer.sources.every((entry) => !/[?#]|goto/u.test(entry.url)),
      engine,
    )
    assert.equal(answer.at, Date.UTC(2026, 10, 9, 18, 30, 45), engine)
    // No link, source mark, image or escape of the supplier stays in the text.
    assert.doesNotMatch(text, /\]\(|\[\[?\d+\]|images\.example|\.png|\\/u, engine)
    assert.doesNotMatch(text, /Nur gedacht/u, engine)
  }
  const { names, searches } = readLiveAnswer('chatgpt', recorded.chatgpt)
  assert.deepEqual(names, ['Radhaus', 'Laufladen'])
  assert.equal(searches.length, 2)
})

await test('a missing AI overview is no answer, an unreadable one is an error', () => {
  const none = readLiveAnswer('aiOverview', { items: [{ type: 'organic', url: 'https://a.example/' }] })
  assert.equal(none.answer, null)
  assert.throws(() => readLiveAnswer('aiOverview', { items: [{ type: 'ai_overview', markdown: 7 }] }))
})

await test('sources drop unreadable and duplicate links and unwrap redirects', () => {
  const list = [
    { url: 'https://www.a.example/x?utm=1#y', title: ' A\u0000 ' },
    { url: 'https://www.a.example/x' },
    { url: 'https://www.google.com/goto?url=opaque', domain: 'www.b.example' },
    { url: 'javascript:alert(1)', domain: 'c.example' },
    { url: 'https://user:pw@d.example/' },
    { url: 'https://www.google.com/search' },
  ]
  assert.deepEqual(readSources(list, 9), [
    { url: 'https://www.a.example/x', domain: 'a.example', title: 'A' },
    { url: 'https://b.example', domain: 'b.example' },
  ])
})

await test('late citations keep the original position and all own pages', () => {
  const sources = Array.from({ length: 44 }, (_, i) => ({ url: 'https://site' + i + '.example/' }))
  sources.push({ url: 'https://shop.b.example/a' }, { url: 'https://b.example/b' })
  const { report } = readStoredAnswers(
    {
      items: [{ platform: 'google', question: 'Where?', answer: 'Here', sources }],
    },
    'b.example',
  )
  assert.equal(report.rows[0]?.sources.length, 22)
  const map = sourceMap(report.rows, 'b.example')
  assert.deepEqual(map.own.places, [45])
  assert.equal(map.pages.length, 2)
})

await test('answers keep their structure without source marks', () => {
  assert.equal(
    answerText('![Cover](cover.png?size[w]=42) [Books](https://shop.example/a_(b)?f[color]=red)'),
    'Books',
  )
  assert.equal(answerText('![Logo](logo.png) [Books](https://books.example)  .'), 'Books.')
  assert.equal(
    answerText(
      '## Tools\\.\n\n- **Ahrefs** ist gut.[ahrefs.com](https://ahrefs.com/a_(b)) [[3]](x) [1, 2] [0.1].\n\n\n\n[Mehr dazu](https://x.example)',
    ),
    '## Tools.\n\n- **Ahrefs** ist gut..\n\nMehr dazu',
  )
})

await test('requests name their highest price and escape supplier syntax', () => {
  assert.equal(storedAnswersRequest({ topic: 'seo' }, place, 100, 't').maximumUsd, '0.200')
  for (const rows of [101, 250])
    assert.throws(() => storedAnswersRequest({ topic: 'seo' }, place, rows, 't'), {
      code: 'invalid_request',
    })
  assert.throws(() => storedAnswersRequest({ topic: ' ' }, place, 10, 't'))
  const [body] = liveAnswerRequest('chatgpt', '100 % C++?', place, 't').body
  assert.equal(body.keyword, '100 %25 C%2B%2B?')
  assert.equal(body.location_code, 2276)
  assert.equal(liveAnswerRequest('perplexity', '100 %?', place, 't').body[0].user_prompt, '100 %?')
  assert.equal(webMoodRequest('A "B" \\', 'b.example', 't').body[0].keyword, '"A B"')
  // Claude is asked with the model the rest of the product uses, at the same highest price.
  const claude = liveAnswerRequest('claude', 'seo', place, 't')
  assert.equal(claude.body[0].model_name, VISIBILITY_MODEL_DEFAULTS.anthropic.defaultModel)
  assert.equal(claude.maximumUsd, '0.12')
  assert.equal(claude.maximumUsd, VISIBILITY_MODEL_DEFAULTS.anthropic.maximumUsd)
  // Without it the supplier adds a paid check that the highest price above does not contain.
  const overview = liveAnswerRequest('aiOverview', 'seo', place, 't')
  assert.equal(overview.body[0].resolve_poisoned_results, false)
  assert.equal(overview.body[0].resolve_goto_urls, true)
  assert.equal('resolve_goto_urls' in body, false)
  assert.equal(overview.maximumUsd, '0.004')
  assert.equal('resolve_poisoned_results' in body, false)
})

await test('the source map weighs questions by known volume only', () => {
  const row = (question: string, volume: number | null, ...hosts: string[]) => ({
    question,
    engine: 'google' as const,
    volume,
    months: [],
    answer: '',
    sources: hosts.map((domain) => ({ url: `https://${domain}/p`, domain })),
  })
  const map = sourceMap(
    [
      row('klein', 100, 'rival.example', 'blog.own.example'),
      row('groß', 300, 'rival.example', 'rival.example'),
      row('unbekannt', null, 'own.example'),
      row('ohne Quelle', 900),
    ],
    'own.example',
  )
  assert.deepEqual(
    map.questions.map((entry) => entry.question),
    ['groß', 'klein', 'unbekannt'],
  )
  assert.equal(map.withoutSources, 1)
  const both = sourceMap(
    [
      row('same', 100, 'other.example'),
      { ...row('same', 100, 'own.example'), engine: 'chatgpt' },
      row('other', 100, 'other.example'),
    ],
    'own.example',
  )
  assert.deepEqual(both.platforms, [
    { engine: 'google', count: 2, cited: 0 },
    { engine: 'chatgpt', count: 1, cited: 1 },
  ])
  assert.equal(both.own.reach, 0.5)
  assert.equal(both.sites[0]?.reach, 1)
  assert.deepEqual(map.own.places, [0, 2, 1])
  assert.equal(map.own.reach, 0.25)
  assert.equal(map.own.average, 1.5)
  assert.equal(map.rank, 2)
  const tied = sourceMap([row('tie', null, 'a.example', 'own.example')], 'own.example')
  assert.equal(tied.rank, 1)
  assert.equal(tied.own.reach, null)
  assert.deepEqual(map.gaps, [0])
  assert.equal(map.pages.length, 2)
  // A similar name is no subdomain.
  assert.equal(sourceMap([row('q', 1, 'notown.example')], 'own.example').rank, null)
  assert.equal(sourceMap([row('q', null, 'own.example')], 'own.example').own.reach, null)
})

await test('mentions are whole words and ignore addresses', () => {
  assert.equal(firstMention('Siehe https://moz.com/x und Mozart', 'Moz'), -1)
  assert.ok(firstMention('Gut ist Moz.', 'moz') > 0)
  assert.equal(firstMention('text', ''), -1)
  assert.equal(firstMention('GÄRTEN und Ga\u0308rten', 'Gärten'), 0)
  assert.equal(firstMention('Ga\u0308rten', { names: ['Gärten'], excludes: ['Gärten'] }), -1)
})

await test('topic questions compare only stored text, independently of citations and demand', () => {
  const domain = 'garten.example'
  const watched = {
    own: { names: ['Blumen Garten', 'Garten'], excludes: ['im Garten'] },
    rivals: [
      { domain: 'beet.example', names: ['Beet & Blatt', 'Blatt'] },
      { domain: 'rose.example', names: ['Rose'] },
    ],
  }
  const row = {
    engine: 'google' as const,
    question: 'Garten und Rose?',
    months: [],
    volume: 0,
    answer: 'GARTEN, Blatt und Beet & Blatt. Rosen.',
    sources: [{ domain: 'shop.garten.example', place: 1 }],
  }
  const cut = (answer: string) =>
    questionFinding({ ...row, answer, answerTruncated: true }, domain, watched)
  assert.equal(cut('Ein Garten').brandReason, 'short_answer')
  assert.equal(cut('Garten und Rose').competitors, null)
  assert.equal(cut('Garten und Rose.').mentioned, true)
  assert.deepEqual(cut('Garten und Rose.').competitors, ['rose.example'])
  const found = questionFinding(row, domain, watched)
  assert.deepEqual(found, {
    brandStatus: 'with_link',
    brandReason: null,
    mentioned: true,
    competitors: ['beet.example'],
  })
  assert.ok(matchesQuestion(found, { brandStatus: 'with_link', competitor: 'beet.example' }))
  assert.ok(!matchesQuestion(found, { brandStatus: 'without_link', competitor: 'beet.example' }))
  assert.ok(!matchesQuestion(found, { competitor: 'rose.example' }))
  const other = { ...row, sources: [{ domain: 'notgarten.example', place: 1 }] }
  assert.equal(questionFinding(other, domain, watched).brandStatus, 'without_link')
  const text = { ...row, answer: 'Im Garten https://garten.example/Rose' }
  assert.deepEqual(questionFinding(text, domain, watched), {
    brandStatus: 'not_mentioned',
    brandReason: null,
    mentioned: false,
    competitors: [],
  })
  assert.equal(questionCitation(text, domain), true)
  assert.equal(
    questionFinding({ ...text, answerTruncated: true }, domain, watched).brandReason,
    'short_answer',
  )
  assert.equal(questionFinding(row, domain).brandReason, 'no_site')
  assert.deepEqual(questionFinding({ ...row, answer: '  ' }, domain, watched), {
    brandStatus: 'unknown',
    brandReason: 'no_answer',
    mentioned: null,
    competitors: null,
  })
  const bare = { ...row, sources: [] }
  assert.equal(questionCitation(bare, domain), null)
  assert.deepEqual(questionFinding(bare, domain, watched), {
    brandStatus: 'unknown',
    brandReason: 'no_sources',
    mentioned: true,
    competitors: ['beet.example'],
  })
  const ai = { ...row, engine: 'chatgpt' as const, volume: 800 }
  assert.deepEqual([searches(ai), requests(ai), searches(row), requests(row)], [null, 800, 0, null])
  const demand = sourceMap(
    [ai, { ...other, volume: 10 }, { ...other, question: 'Noch eine Frage?', volume: 10 }],
    domain,
  )
  assert.equal(demand.own.reach, 0.5)
  assert.equal(sourceMap([ai], domain).own.reach, null)
  assert.deepEqual(demand.platforms, [
    { engine: 'google', count: 2, cited: 0 },
    { engine: 'chatgpt', count: 1, cited: 1 },
  ])
})

await test('brand places follow the first mention in each answer', () => {
  const answers = [
    live('chatgpt', 'Erst Beta, dann Alpha.', { names: ['Alpha', 'Beta'] }),
    live('gemini', 'Alpha und Alpha.'),
    live('aiOverview', null),
  ]
  const table = brandTable(answers, 'Gamma')
  assert.deepEqual(table.own?.places, [0, 0, 0])
  assert.deepEqual(
    table.others.map((row) => [row.name, row.places]),
    [
      ['Alpha', [2, 1, 0]],
      ['Beta', [1, 0, 0]],
    ],
  )
  assert.equal(table.answered, 2)
  // Without stated names, two answers must highlight the same one.
  const loose = brandTable(
    [live('gemini', '**Alpha** und **Beta**'), live('aiMode', '### 1. Alpha')],
    null,
  )
  assert.deepEqual(
    loose.others.map((row) => row.name),
    ['Alpha'],
  )
})

const brand = (judgement: BrandAnswers['judgement']): BrandAnswers => ({
  brand: 'Gartenwerk',
  domain: 'gartenwerk.example',
  questions: { known: 'k?', facts: 'f?', tone: 't?', advice: 'a?' },
  facts: [
    { label: 'Versand', value: '6,90 €' },
    { label: 'Garantie', value: '2 Jahre' },
  ],
  answers: {
    known: [live('chatgpt', '**Gartenwerk** ist eine Gärtnerei.'), live('gemini', 'Unbekannt.')],
    facts: [
      live('chatgpt', 'Der Versand kostet 9,90 €.', {
        sources: [{ url: 'https://test.example/', domain: 'test.example' }],
      }),
    ],
    tone: [live('chatgpt', 'Kunden loben die „gute Beratung“.')],
    advice: [
      live('chatgpt', 'Staudenpark, Gartenwerk', { names: ['Staudenpark'] }),
      live('gemini', 'Staudenpark'),
    ],
  },
  judgement,
  mood: null,
})

await test('a judgement without its literal quote never reaches the report', () => {
  const data = brand({
    known: [
      { engine: 'chatgpt', verdict: 'yes', note: 'Gärtnerei', quote: 'Gartenwerk ist eine Gärtnerei' },
      { engine: 'gemini', verdict: 'yes', note: 'erfunden', quote: 'Marktführer' },
      { engine: 'claude', verdict: 'no', note: 'nie gefragt', quote: null },
    ],
    facts: [
      { engine: 'chatgpt', fact: 0, verdict: 'wrong', said: '9,90 €', quote: 'Versand kostet 9,90 €' },
      { engine: 'chatgpt', fact: 1, verdict: 'missing', said: null, quote: null },
      { engine: 'chatgpt', fact: 7, verdict: 'right', said: null, quote: 'Versand' },
    ],
    tone: [{ engine: 'chatgpt', verdict: 'positive', quote: 'gute Beratung' }],
    themes: [
      { name: 'Beratung', voices: [{ engine: 'chatgpt', praise: true, quote: '„gute Beratung“' }] },
      { name: 'Erfunden', voices: [{ engine: 'chatgpt', praise: false, quote: 'viel zu teuer' }] },
    ],
  })
  const kept = verifiedJudgement(data.judgement!, data.answers, data.facts.length)
  assert.deepEqual(
    kept.known.map((row) => row.engine),
    ['chatgpt'],
  )
  assert.deepEqual(
    kept.facts.map((row) => row.fact),
    [0, 1],
  )
  assert.equal(brandReport(data).prompted, false)
  data.questions.advice = 'Welche Anbieter sind mit Gartenwerk vergleichbar?'
  const report = brandReport(data)
  assert.equal(report.prompted, true)
  const cell = (row: number, column: number) => report.matrix[row]!.cells[column]!
  assert.deepEqual(cell(0, 1).result, { kind: 'open' })
  // A fact the answer leaves out does not count against the engine.
  assert.deepEqual(cell(1, 0).result, { kind: 'facts', right: 0, wrong: [0], of: 1 })
  assert.deepEqual(cell(3, 0).result, { kind: 'advice', place: 2, before: ['Staudenpark'] })
  assert.equal(cell(3, 1).rating, 'bad')
  assert.deepEqual(report.mistakes, [
    { label: 'Versand', value: '6,90 €', said: [{ engine: 'chatgpt', text: '9,90 €' }] },
  ])
  assert.deepEqual(
    report.themes.map((theme) => theme.name),
    ['Beratung'],
  )
  assert.deepEqual(brandReport(brand(null)).mistakes, [])
})

await test('an engine without a stored answer keeps its column and stays open', () => {
  const data = brand(null)
  data.answers.known = [live('gemini', 'Unbekannt.')]
  const report = brandReport(data)
  assert.deepEqual(report.engines, ['chatgpt', 'gemini'])
  assert.deepEqual(report.matrix[0]!.cells[0], {
    engine: 'chatgpt',
    rating: 'none',
    result: { kind: 'open' },
    answer: null,
  })
})

await test('reads the evaluation of a model and keeps usable entries', () => {
  const data = brand(null)
  const reply = (text: string) => ({ items: [{ type: 'message', sections: [{ text }] }] })
  const found = readJudgement(
    reply(
      '```json\n{"known":[{"engine":"chatgpt","verdict":"yes","note":"Gärtnerei","quote":"eine Gärtnerei"},{"engine":"x"}],"tone":"?"}\n```',
    ),
    data,
  )
  assert.equal(found?.known.length, 1)
  assert.deepEqual(found?.tone, [])
  assert.equal(readJudgement(reply('Das kann ich nicht.'), data), null)
  assert.equal(readJudgement(reply('{}'), data), null)
  assert.equal(
    readJudgement(reply('{"tone":[{"engine":"chatgpt","verdict":"positive","quote":"absent"}]}'), data),
    null,
  )
  const [body] = judgementRequest(data, 'de', 't').body
  assert.ok(String(body.user_prompt).includes('9,90'))
})

await test('reads the mood without treating missing counts as an error', () => {
  const mood = readWebMood({
    total_count: 10,
    connotation_types: { positive: 6, negative: 2 },
    top_domains: [
      { domain: 'www.a.example', count: 3 },
      { domain: 'a.example', count: 1 },
      { domain: '?', count: 9 },
    ],
  })
  assert.deepEqual([mood.total, mood.positive, mood.neutral, mood.negative], [10, 6, 0, 2])
  assert.deepEqual(mood.sites, [{ domain: 'a.example', count: 4 }])
})

await test('lists the websites several engines rely on first', () => {
  const at = (domain: string) => ({ url: `https://${domain}/`, domain })
  const rows = answerSources([
    live('chatgpt', 'x', { sources: [at('b.example')] }),
    live('gemini', 'x', { sources: [at('a.example'), at('b.example')] }),
  ])
  assert.deepEqual(
    rows.map((row) => [row.domain, row.count]),
    [
      ['b.example', 2],
      ['a.example', 1],
    ],
  )
})

await test('250 question rows fit storage even with wide text and late citations', () => {
  const send = (size: number) =>
    storedAnswersRequest({ topic: 'Rosen' }, place, size, 'topic', { onlyWithRequests: true })
  assert.equal(send(250).maximumUsd, '0.350')
  assert.throws(() => send(251))
  const sources = Array.from({ length: 10 }, (_, i) => ({
    domain: String(i) + 'a'.repeat(60) + ('.' + 'b'.repeat(61)).repeat(3) + '.de',
  }))
  sources.push({ domain: 'own.example' })
  const monthly_searches = Array.from({ length: 24 }, (_, i) => ({
    year: 2022 + Math.floor(i / 12),
    month: 1 + (i % 12),
    search_volume: 10000000000,
  }))
  const items = Array.from({ length: 250 }, (_, i) => ({
    platform: 'chat_gpt',
    question: String(i).padStart(700, '界'),
    answer: '界'.repeat(3100),
    ai_search_volume: 10000000000,
    monthly_searches,
    sources,
  }))
  const value = { total_count: 250, items }
  const request = send(250)
  const task = {
    id: '00000000-0000-4000-8000-000000000001',
    status_code: 20000,
    cost: 0.35,
    data: { tag: 'topic' },
    path: ['v3', ...request.path.split('/')],
    result: [value],
  }
  const raw = JSON.stringify({ status_code: 20000, cost: 0.35, tasks: [task] })
  assert.ok(Buffer.byteLength(raw) < 4 * 1024 * 1024)
  assert.ok(validQuestions(request.body, raw))
  const { report } = readStoredAnswers(value, 'own.example', true)
  assert.equal(report.rows.length, 250)
  assert.ok(Buffer.byteLength(JSON.stringify(report)) < 2800000)
  assert.equal(report.rows[0]?.sources.length, 8)
  assert.deepEqual(report.rows[0]?.sources.at(-1), { domain: 'own.example', place: 11 })
  assert.equal(report.rows[0]?.answer.length, 1500)
  assert.partialDeepStrictEqual(report.rows[0], { answerTruncated: true, sourcesTruncated: true })
  const exactly = {
    ...items[0],
    answer: 'a'.repeat(1500) + ' [[1]]',
    sources: [...sources.slice(0, 8), sources[0]],
  }
  const row = readStoredAnswers({ items: [exactly] }, null, true).report.rows[0]
  assert.equal(row?.answer.length, 1500)
  assert.equal(row?.sources.length, 8)
  assert.equal(row?.answerTruncated, undefined)
  assert.equal(row?.sourcesTruncated, undefined)
})

await test('one filtered call, explicit empty proof, strict invoice and row bounds', async () => {
  const check = {
    kind: 'mentions',
    domain: 'garten.example',
    topic: 'Rosen',
    rows: 2,
    research: 1,
  } as const
  const tag = 'topic'
  const steps = aiSteps(check, place, tag)
  assert.equal(steps.length, 1)
  const request = steps[0]!.request!
  assert.equal(request.maximumUsd, '0.102')
  assert.equal(request.body[0].platform, undefined)
  assert.deepEqual(request.body[0].filters, ['ai_search_volume', '>', 0])
  assert.equal(
    aiSteps({ ...check, engine: 'chatgpt' }, place, tag)[0]?.request?.body[0].platform,
    'chat_gpt',
  )
  const valid = (result: unknown, cost = 0.1, order = request.body, task = {}) =>
    validQuestions(
      order,
      JSON.stringify({
        status_code: 20000,
        cost,
        tasks: [
          {
            status_code: 20000,
            id: '00000000-0000-4000-8000-000000000001',
            cost,
            path: ['v3', ...request.path.split('/')],
            data: { tag },
            result: [result],
            ...task,
          },
        ],
      }),
    )
  const row = {
    question: 'Wie pflegt man Rosen?',
    answer: 'Mit Wasser.',
    platform: 'google',
    ai_search_volume: 0,
  }
  const both = [row, { ...row, platform: 'chat_gpt', ai_search_volume: 17 }]
  const sources = [{ url: 'https://example.org/private', title: 'Private' }]
  const { report } = readStoredAnswers(
    { total_count: 2, items: both.map((item) => ({ ...item, sources })) },
    null,
    true,
  )
  const [google, chat] = report.rows
  assert.equal(google?.volume, 0)
  assert.equal(chat?.volume, null)
  assert.equal(chat?.aiRequests?.estimate, 17)
  assert.deepEqual(chat?.sources, [{ domain: 'example.org', place: 1 }])
  const missing = readStoredAnswers(
    { total_count: 1, items: [{ ...row, platform: 'chat_gpt', ai_search_volume: null }] },
    null,
    true,
  )
  assert.equal(missing.report.rows[0]?.aiRequests, null)
  assert.equal(missing.report.rows[0]?.aiRequestsReason, 'not_reported')
  assert.equal(valid({ total_count: 2, items: both }, 0.102), true)
  assert.equal(valid({ total_count: 2, items: both }, 0.103), false)
  const delivered = { total_count: 2, items: both }
  assert.equal(valid(delivered, 0.102, [{ ...request.body[0], tag: 'other' }]), false)
  assert.equal(valid(delivered, 0.102, [{ ...request.body[0], platform: 'google' }]), false)
  for (const total_count of [null, undefined]) {
    assert.equal(valid({ total_count, items_count: 0, items: null }), true)
    assert.equal(valid({ total_count, items_count: 2, items: both }, 0.102), true)
    assert.equal(valid({ total_count, items_count: 1, items: both }, 0.102), false)
    assert.equal(valid({ total_count, items_count: 0, items: null }, 0.101), false)
    assert.equal(readStoredAnswers({ total_count, items: both }, null, true).report.rows.length, 2)
  }
  for (const result of [null, [], undefined]) {
    const task = { result_count: 0, result }
    assert.equal(valid(null, 0.1, request.body, task), true)
    assert.equal(valid(null, 0.101, request.body, task), false)
    assert.equal(valid(null, 0.1, request.body, { ...task, result_count: 1 }), false)
  }
  assert.equal(valid({ total_count: 0, items: null }), true)
  assert.equal(valid({ total_count: 0, items_count: 1, items: null }), false)
  assert.equal(valid({ total_count: 1, items: null }), false)
  assert.equal(valid({ total_count: 0, items: [] }, 0.101), false)
  for (const item of [
    {},
    null,
    { ...row, question: 'x'.repeat(701) },
    { ...row, question: 'bad\u0000text' },
    { ...row, platform: 'unknown' },
    { ...row, ai_search_volume: -1 },
    { ...row, ai_search_volume: 2.5 },
    { ...row, answer: '' },
    { ...row, answer: 'bad\uFFFDtext' },
  ]) {
    assert.equal(valid({ total_count: 1, items: [item] }), false)
    const mixed = { total_count: 2, items: [item, row] }
    assert.equal(valid(mixed, 0.102), true)
    const read = readStoredAnswers(mixed, null, true)
    assert.equal(read.report.skipped, 1)
    assert.equal(read.unreadable, 1)
    assert.equal(read.report.rows[0]?.answer, row.answer)
  }
  assert.equal(valid({ total_count: 3, items: [...both, row] }), false)
  assert.equal(valid({}), false)
  const partial = <T>(value: Partial<T>) => value as T
  const relay = partial<NonNullable<CheckAccount['relay']>>({
    questionSources: () => Promise.resolve(null),
  })
  const old = partial<CheckAccount>({ relay })
  assert.equal(await supportsQuestions(old, check, place), false)
})
