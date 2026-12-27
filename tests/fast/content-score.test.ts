import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ContentFeatures, type ScorePart, type ScorePoint } from '@crawlfoundry/contracts/agent/content'
import { PageProfile } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { analyze } from '../../packages/core/src/rules.ts'
import {
  days,
  scoreChange,
  scoreContent,
  unscored,
  type ScoreInput,
} from '../../packages/core/src/content-score.ts'
import { possibleClicks } from '../../packages/core/src/content-opportunities.ts'
import { compareResults } from '../../packages/core/src/serp-benchmarks.ts'

const profile = (html: string, path = '/') => {
  const { signals, facts } = analyze(html, 'https://garten.example', path)
  assert.ok(signals.profile)
  const data = JSON.parse(signals.profile) as { features: unknown }
  return {
    bytes: Buffer.byteLength(signals.profile),
    headings: facts.headings,
    ...ContentFeatures.parse(data.features),
  }
}

await test('hidden headings and headings outside main stay out of the outline', () => {
  const html = '<h1>Außen</h1><main><h1>Rosen</h1><h2 hidden>Intern</h2></main>'
  assert.deepEqual(profile(html).outline, [{ level: 1, text: 'Rosen' }])
})

await test('a first heading in the header of an article counts and opens the outline', () => {
  const { outline, headings, terms } = profile(
    '<main><article><header><h1>Hochbeet bauen</h1></header><h2>Holz</h2><p>Text.</p></article></main>',
  )
  assert.equal(headings, 1)
  assert.deepEqual(
    outline.map(({ level, text }) => [level, text]),
    [
      [1, 'Hochbeet bauen'],
      [2, 'Holz'],
    ],
  )
  assert.ok(terms.includes('hochbeet'))
})

const german =
  'Die Rosen brauchen im Sommer viel Wasser und einen Platz an der Sonne. Der Boden ist locker und nicht zu nass. '
const english =
  'The roses need a lot of water in the summer and a place in the sun. You can plant them with the help of a friend. '

await test('main text alone determines the fingerprint, outline and words', () => {
  const html = '<main><h1>Rosen</h1><p>Rosen brauchen Wasser.</p></main>'
  const one = profile(html)
  assert.deepEqual(one.outline, [{ level: 1, text: 'Rosen' }])
  assert.ok(one.terms.includes('rosen'))
  assert.equal(profile('<nav>Änderung</nav>' + html).fingerprint, one.fingerprint)
  assert.notEqual(profile(html.replace('Wasser', 'Licht')).fingerprint, one.fingerprint)
  assert.deepEqual(profile('<p>Post an rosen.meister@garten.example</p>').terms, ['post'])
})

await test('readability reads running text and only languages it was made for', () => {
  const text = (words: string, times: number) => '<main><p>' + words.repeat(times) + '</p></main>'
  // 21 words in 2 sentences, one of them longer than 6 letters: 21 / 2 + 100 × 1 / 21.
  const de = profile(text(german, 6))
  assert.deepEqual([de.language, de.lix, de.hardest], ['de', 15.3, 1])
  const en = profile(text(english, 6))
  // 26 words in 2 sentences, none longer than 6 letters.
  assert.deepEqual([en.language, en.lix], ['en', 13])
  // Headings and short list items are no sentences and change nothing.
  const items = '<li>Gartenbedarfsartikel</li>'.repeat(50)
  const listed = profile(
    text(german, 6).replace('</main>', '<h2>Gartenbedarf</h2><ul>' + items + '</ul></main>'),
  )
  assert.equal(listed.lix, 15.3)
  assert.equal(profile(text(german, 2)).lix, null)
  const polish = 'Róże potrzebują dużo wody i słońca przez całe lato oraz dobrej ziemi w ogrodzie. '
  assert.deepEqual([profile(text(polish, 12)).language, profile(text(polish, 12)).lix], [null, null])
  assert.equal(profile(text('玫瑰需要充足的阳光和水分。', 200)).lix, null)
})

await test('only statistics and studies need a source, and only another website is one', () => {
  const plain = profile(
    '<p>Ruf an: 0211 123456.</p><p>Nur 49,90 € statt 60 €, 20 % Rabatt.</p><p>Seit 1998 in 40211 Düsseldorf.</p><p>Preis inkl. 19 % MwSt.</p>',
  )
  assert.deepEqual([plain.claims, plain.cited, plain.firstUncited], [0, 0, null])
  const facts = profile(
    '<p>Im Garten.</p><p>73 % der Rosen <a href="/pflege">wachsen</a> im ersten Jahr.</p><p>Eine <a href="https://studie.example/a">Studie</a> zeigt es am Beispiel Köln.</p><p>3 Millionen Rosen im Jahr. Quelle: Verband.</p>',
  )
  assert.deepEqual([facts.claims, facts.cited, facts.firstUncited], [3, 2, 2])
  // The label of a chart is no statement.
  assert.equal(profile('<p>78 % in beiden Datensätzen</p>').claims, 0)
})

await test('the UTF-8 budget bounds a 5000 page run even with escaped and multibyte headings', () => {
  const heading = '<h2>' + 'Größe "桃" '.repeat(24) + '</h2>'
  const { bytes, outline } = profile('<main>' + heading.repeat(60) + '</main>')
  assert.ok(outline.length > 0 && outline.length < 40)
  assert.ok(bytes <= 5000 && bytes * 5000 <= 25_000_000)
})

const at = Date.UTC(2026, 11, 26)
const text = { language: 'de', lix: 50, claims: 2, cited: 2, terms: 'rosen kaufen' } as const
const full: ScoreInput = {
  at,
  changedAt: at - 10 * days,
  since: at - 10 * days,
  title: 'Rosen kaufen',
  queries: [{ name: 'rosen kaufen', impressions: 200 }],
  types: ['Product'],
  incoming: 3,
  headings: 1,
  words: 300,
  subheadings: 1,
  text,
}
const valueOf = (input: ScoreInput, name: string) =>
  scoreContent(input).parts.find(({ part }) => part === name)
// What a page can still win and what it has add up to the full score.
const complete = (result: ReturnType<typeof scoreContent>) => {
  for (const { part, value, weight } of result.parts) {
    const lost = result.steps.filter((step) => step.part === part).reduce((sum, s) => sum + s.gain, 0)
    const missing = value === null ? 0 : ((100 - value) * weight) / result.measured
    assert.ok(Math.abs(lost - missing) < 0.02, part)
  }
}

await test('all seven components are weighted, bounded and explained, with a strict 60 point cut', () => {
  const result = scoreContent(full)
  assert.deepEqual(
    result.parts.map((p) => p.weight),
    [30, 15, 15, 10, 10, 10, 10],
  )
  assert.ok(result.parts.every((p) => p.value === 100 && p.evidence && p.reason === null))
  assert.deepEqual(
    [result.score, result.measured, result.provisional, result.steps],
    [100, 100, false, []],
  )
  const empty: ScoreInput = {
    ...full,
    ...{ text: null, incoming: null, queries: [], changedAt: null, since: null, words: null },
  }
  const none = scoreContent(empty)
  assert.deepEqual([none.score, none.unscored, none.reason], [null, null, 'not_measured'])
  assert.ok(none.parts.every((p) => p.value === null && p.reason))
  const partial = scoreContent({ ...empty, incoming: 0 })
  assert.deepEqual([partial.score, partial.measured, partial.provisional], [0, 10, true])
  const sixty = scoreContent({
    ...empty,
    ...{ queries: full.queries, words: 300, text: { ...text, lix: null, claims: 0, cited: 0 } },
  })
  assert.deepEqual([sixty.measured, sixty.score, sixty.provisional], [60, 100, false])
  const only = (part: ScorePart): ScorePoint['values'] => ({
    ...{ topics: null, intent: null, structure: null, readability: null, freshness: null },
    ...{ links: null, sources: null, [part]: 60 },
  })
  const point: ScorePoint = {
    version: 1,
    at: new Date(at).toISOString(),
    score: 60,
    measured: 10,
    values: only('links'),
    provisional: true,
    reason: null,
    unscored: null,
  }
  assert.equal(scoreChange(point, { ...point, score: 50 }).change, 10)
  assert.equal(scoreChange(point, { ...point, version: 2 }).change, null)
  assert.equal(scoreChange(point, { ...point, values: only('sources') }).change, null)
})

await test('every lost point belongs to one step with its own proof', () => {
  const result = scoreContent({
    ...full,
    title: 'Garten',
    types: ['Article'],
    incoming: 0,
    headings: 0,
    words: 900,
    text: { ...text, terms: 'garten', cited: 1 },
    places: { hardest: 4, firstUncited: 3 },
  })
  complete(result)
  assert.deepEqual(
    result.steps.map(({ action, gain }) => [action, gain]),
    [
      ['cover_terms', 30],
      ['match_intent', 15],
      ['link_page', 10],
      ['fix_headings', 7.5],
      ['cite', 5],
      ['add_subheadings', 4.95],
    ].sort((a, b) => Number(b[1]) - Number(a[1])),
  )
  const cite = result.steps.find(({ action }) => action === 'cite')
  assert.deepEqual([cite?.location.number, cite?.evidence.observed, cite?.evidence.target], [3, 1, 2])
  const [first] = result.steps
  assert.deepEqual(first?.evidence.terms, ['rosen', 'kaufen'])
})

await test('topics count endings, compounds and the text, and leave out what the audit cannot know', () => {
  const topics = (name: string, terms: string, title = 'Garten') =>
    valueOf({ ...full, title, queries: [{ name, impressions: 50 }], text: { ...text, terms } }, 'topics')
  assert.equal(topics('rosen pflegen', 'rosenpflege schnitt')?.value, 100)
  assert.equal(topics('rosenpflege', 'rosen pflegen')?.value, 100)
  assert.equal(topics('rosen schneiden', 'prosecco schneiden')?.value, 50)
  // Question words and words the audit never keeps are no missing topic.
  assert.equal(topics('warum rosen gute', 'rosen')?.value, 100)
  assert.equal(topics('seo', 'agentur')?.reason, 'not_measured')
  assert.equal(topics('玫瑰护理', 'rosen')?.value, null)
  // A handful of impressions says nothing about a page.
  assert.equal(
    valueOf({ ...full, queries: [{ name: 'tulpen', impressions: 3 }] }, 'topics')?.value,
    null,
  )
})

await test('the intent follows the impressions and never guesses', () => {
  const intent = (types: string[], ...names: [string, number][]) =>
    valueOf(
      { ...full, types, queries: names.map(([name, impressions]) => ({ name, impressions })) },
      'intent',
    )
  assert.equal(intent(['Product'], ['rosen kaufen', 300], ['wie rosen schneiden', 100])?.value, 75)
  assert.equal(intent(['Product'], ['was kosten rosen', 300])?.value, null)
  assert.equal(intent([], ['rosen kaufen', 300])?.value, null)
  assert.equal(intent(['Product', 'Article'], ['rosen kaufen', 300])?.value, null)
  assert.equal(intent(['Product', 'FAQPage'], ['rosen kaufen', 300])?.value, 100)
  assert.equal(intent(['FAQPage'], ['rosen kaufen', 300])?.value, null)
  // Most impressions come from queries without a clear intent.
  assert.equal(intent(['Product'], ['rosen', 1500], ['was sind rosen', 200])?.value, null)
  assert.equal(intent(['Product'], ['rosen', 200], ['was sind rosen', 200])?.value, 0)
})

await test('an age nobody saw begin counts only as a lower bound', () => {
  const fresh = (changedAt: number | null, since: number) =>
    valueOf({ ...full, changedAt, since }, 'freshness')
  assert.deepEqual(
    [fresh(null, at - 30 * days)?.value, fresh(null, at - 30 * days)?.reason],
    [null, 'no_comparison'],
  )
  const old = fresh(null, at - 400 * days)
  assert.deepEqual([old?.value, old?.evidence?.atLeast, old?.evidence?.observed], [40, true, 400])
  assert.equal(fresh(at - 400 * days, at - 400 * days)?.evidence?.atLeast, undefined)
})

await test('pages a score would mislead about have none, with the reason', () => {
  const page = (path: string, facts: object = {}, status = 200) =>
    unscored({
      ...{ urlId: '' as never, path, status, incoming: 0, issues: [], graph: null },
      facts: {
        ...{ titles: 1, title: 'Titel', noindex: false, canonicals: 1 },
        content: { words: 500, sentences: 20, paragraphs: 9, subheadings: 2 },
        ...facts,
      },
    })
  assert.equal(page('/rosen'), null)
  assert.equal(page('/impressum'), 'legal')
  assert.equal(page('/kontakt/'), 'service')
  assert.equal(page('/shop/warenkorb'), 'service')
  assert.equal(page('/kontaktlinsen'), null)
  assert.equal(page('/anfahrt', { structured: { types: ['ContactPage'] } }), 'service')
  assert.equal(page('/rosen', { noindex: true }), 'not_indexable')
  assert.equal(page('/rosen', {}, 404), 'not_indexable')
  assert.equal(
    page('/rosen', { content: { words: 80, sentences: 4, paragraphs: 2, subheadings: 0 } }),
    'short',
  )
  const none = scoreContent({ ...full, unscored: 'legal' })
  assert.deepEqual([none.score, none.measured, none.steps, none.reason], [null, 0, [], 'left_out'])
  assert.ok(none.parts.every((part) => part.value === null && part.reason === 'left_out'))
  // The home page is linked from everywhere, so its links say nothing.
  assert.equal(valueOf({ ...full, home: true, incoming: 0 }, 'links')?.reason, 'left_out')
})

await test('potential clicks are additional, use better places only and need enough own data', () => {
  const row = { clicks: 4, impressions: 200, position: 11 }
  const rows = [
    { clicks: 10, impressions: 50, position: 2 },
    { clicks: 5, impressions: 100, position: 7 },
    row,
  ]
  const estimate = possibleClicks(rows)
  // 15 of 150 impressions were clicked: 200 × 10 % = 20, less the 4 clicks there are.
  assert.deepEqual(estimate(row), { clicks: 16, basis: { rate: 0.1, impressions: 150 } })
  assert.equal(estimate({ ...row, clicks: 90 })?.clicks, 0)
  assert.equal(estimate({ ...row, position: 2 }), null)
  assert.equal(estimate({ ...row, position: null }), null)
  assert.equal(estimate({ ...row, position: 5 }), null)
  assert.equal(possibleClicks([])(row), null)
})

await test('topic coverage names the actual results, including topics shared by the own page', () => {
  const row = (place: number, terms: string[]) => ({
    place,
    position: place || null,
    host: 'garten.example',
    url: null,
    state: 'read' as const,
    reason: null,
    facts: PageProfile.parse({
      terms,
      topical: terms.length,
      words: 40,
      title: null,
      headings: 0,
      internalLinks: 0,
      externalLinks: 0,
      outline: [],
    }),
  })
  const { coverage } = compareResults(
    [row(0, ['rosen']), row(1, ['rosen', 'sorten']), row(3, ['rosen']), row(7, ['sorten'])],
    new Map(),
  )
  assert.deepEqual(
    coverage.find((c) => c.word === 'rosen'),
    {
      word: 'rosen',
      own: true,
      positions: [1, 3],
    },
  )
  assert.deepEqual(
    coverage.find((c) => c.word === 'sorten'),
    {
      word: 'sorten',
      own: false,
      positions: [1, 7],
    },
  )
})
