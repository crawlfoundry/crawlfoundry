import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StoredAnswers, type LiveAnswer, type BrandAnswers } from '@crawlfoundry/contracts/ai-tools'
import {
  answerSources,
  brandReport,
  brandTable,
  firstMention,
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
    answerText(
      '## Tools\\.\n\n- **Ahrefs** ist gut.[ahrefs.com](https://ahrefs.com/a_(b)) [[3]](x) [1, 2] [0.1].\n\n\n\n[Mehr dazu](https://x.example)',
    ),
    '## Tools.\n\n- **Ahrefs** ist gut..\n\nMehr dazu',
  )
})

await test('requests name their highest price and escape supplier syntax', () => {
  assert.equal(storedAnswersRequest({ topic: 'seo' }, place, 100, 't').maximumUsd, '0.200')
  assert.throws(() => storedAnswersRequest({ topic: 'seo' }, place, 101, 't'))
  assert.throws(() => storedAnswersRequest({ topic: ' ' }, place, 10, 't'))
  const [body] = liveAnswerRequest('chatgpt', '100 % C++?', place, 't').body
  assert.equal(body.keyword, '100 %25 C%2B%2B?')
  assert.equal(body.location_code, 2276)
  assert.equal(liveAnswerRequest('perplexity', '100 %?', place, 't').body[0].user_prompt, '100 %?')
  assert.equal(webMoodRequest('A "B" \\', 'b.example', 't').body[0].keyword, '"A B"')
  // Claude is asked with the model the rest of the product uses, at the same highest price.
  const claude = liveAnswerRequest('claude', 'seo', place, 't')
  assert.equal(claude.body[0].model_name, VISIBILITY_MODEL_DEFAULTS.anthropic.defaultModel)
  assert.equal(claude.maximumUsd, '0.100')
  // Without it the supplier adds a paid check that the highest price above does not contain.
  const overview = liveAnswerRequest('aiOverview', 'seo', place, 't')
  assert.equal(overview.body[0].resolve_poisoned_results, false)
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
