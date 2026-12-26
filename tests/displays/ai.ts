import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const measuredAt = '2026-12-23T06:30:00.000Z'
const period = {
  ...{ from: '2026-09-25', to: '2026-12-24', interval: 'week' },
  compare: { from: '2026-06-25', to: '2026-09-24' },
}
const answered = (data: object, more?: object) => ({
  ...frame,
  data,
  period,
  asOf: measuredAt,
  source: 'mixed',
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/ai-visibility',
  ...more,
})
const one = (rows: number) => ({ page: { next: null, total: rows } })
const days = Array.from({ length: 13 }, (_, week) =>
  new Date(Date.UTC(2026, 8, 25 + week * 7)).toISOString().slice(0, 10),
)
const tally = (answers: number, mentioned: number, cited: number) => ({
  ...{ answers, mentioned, cited },
  mentionedPercent: answers ? Math.round((mentioned / answers) * 100) : null,
  citedPercent: answers ? Math.round((cited / answers) * 100) : null,
})
const models = [
  { provider: 'openai', model: 'gpt-6-luna' },
  { provider: 'gemini', model: 'gemini-3-pro' },
  { provider: 'perplexity', model: 'sonar-pro' },
  { provider: 'anthropic', model: 'claude-sonnet' },
]
const comparison = { state: 'ready', coveragePercent: 96 }
const brands = [
  ['laufschuhe-profi.example', 'Laufschuhe Profi', true, 48, 24],
  ['sportwelt.example', 'Sportwelt', false, 81, 41],
  ['laufladen-nord.example', null, false, 52, 26],
  ['schuhriese.example', 'Schuhriese', false, 18, 9],
].map(([domain, brand, own, mentioned, sharePercent]) => ({
  ...{ domain, brand, own, mentioned, sharePercent },
}))
const voices = { reason: null, brandQuestions: 38, brands, changePoints: 5 }
// Named and linked, named, only linked, not named, not asked.
const cell = (n: number, look: string) => ({
  answerId: id(100 + n),
  mentioned: 'ln'.includes(look) || /\d/.test(look),
  cited: 'lc'.includes(look),
  rank: /\d/.test(look) ? Number(look) : null,
})
const question = (n: number, text: string, topic: string | null, looks: string) => {
  const assistants = models.flatMap((model, at) =>
    looks[at] === '-' ? [] : [{ ...model, ...cell(n * 10 + at, looks[at] ?? 'x'), competitors: [] }],
  )
  return {
    ...{ promptId: id(n), question: text, topic, measuredAt, answers: assistants.length, assistants },
    ...{ sources: [{ domain: 'laufmagazin.example', answers: 2 }], sourceCount: 1 },
    mentioned: assistants.filter(({ mentioned }) => mentioned).length,
    cited: assistants.filter(({ cited }) => cited).length,
  }
}
const questions = [
  question(1, 'Wo kann ich in Hamburg eine Laufanalyse machen?', 'Laufanalyse', '1l3n'),
  question(2, 'Welche Laufschuhe eignen sich für breite Füße?', 'Passform', '4xcx'),
  question(3, 'Was ist der beste Laufschuhladen in Norddeutschland?', 'Laden', 'xxx-'),
  question(
    4,
    'Welcher Schuh hilft bei Überpronation, wenn ich gerade erst mit dem Laufen angefangen habe?',
    'Passform',
    'nx-x',
  ),
]
const text = [
  'Für eine Laufanalyse in Hamburg gibt es mehrere gute Adressen:',
  '1. **Laufschuhe Profi** in Altona bietet eine Analyse auf dem Laufband an und nimmt sich etwa 45 Minuten Zeit.\n2. **Sportwelt** in Eimsbüttel arbeitet mit einer Druckmessplatte.\n3. **Laufladen Nord** filmt den Laufstil von hinten und von der Seite.',
  'Achte darauf, dass du deine alten Schuhe mitbringst. Das Abriebmuster der Sohle verrät viel über deinen Laufstil. '.repeat(
    8,
  ),
  'Ruf am besten vorher an, weil Termine am Samstag oft schon Wochen vorher vergeben sind.',
].join('\n\n')
const tool = 'ai_visibility_get'

export const cases: Record<string, Sample> = {
  ueberblick: {
    tool,
    input: { view: 'summary', period: '3m' },
    answered: answered({
      ...{ verdict: 'Named in 31 percent of the answers.', questions: 42, origin: 'api' },
      origins: [
        { origin: 'api', answers: 160 },
        { origin: 'search', answers: 84 },
      ],
      total: tally(160, 49, 22),
      change: { mentioned: 6, cited: -2 },
      comparison,
      assistants: models.map((model, n) => ({ ...model, ...tally(40, 18 - n * 4, 9 - n * 2) })),
      points: days.map((day, week) => ({
        day,
        ...tally(160, 30 + week * 2 - (week % 3) * 3, 24 - (week % 4) * 2),
      })),
      sources: [
        { domain: 'laufmagazin.example', answers: 61, own: false },
        { domain: 'laufschuhe-profi.example', answers: 22, own: true },
        { domain: 'forum.example', answers: 14, own: false },
      ],
      shareOfVoice: voices,
      ...{ counting: false, running: null },
    }),
  },
  leer: {
    tool,
    input: { view: 'summary' },
    answered: answered(
      {
        ...{ verdict: 'No answers are stored yet.', questions: 0, origin: null, origins: [] },
        ...{ total: null, change: null, comparison: { state: 'none', coveragePercent: null } },
        ...{ assistants: [], points: [], sources: [], counting: false, running: null },
        shareOfVoice: { reason: 'none', brandQuestions: 0, brands: [], changePoints: null },
      },
      { asOf: null, missing: [{ fields: ['total'], reason: 'not_measured' }] },
    ),
  },
  matrix: {
    tool,
    input: { view: 'results', period: '3m' },
    answered: answered({ days: ['2026-12-23'], day: '2026-12-23', items: questions }, one(4)),
  },
  anteile: {
    tool,
    input: { view: 'share_of_voice', period: '3m' },
    answered: answered({
      ...{ origin: 'api', comparison, ...voices },
      points: days.map((from, week) => ({
        ...{ from, answers: 160 },
        brands: brands.map(({ domain, own }, n) => ({
          ...{ domain, mentioned: 20 },
          sharePercent: n === 3 && week < 3 ? null : own ? 14 + week : 44 - n * 11 - (week % 4),
        })),
      })),
    }),
  },
  bewegung: {
    tool,
    input: { view: 'changes' },
    answered: answered(
      {
        ...{ day: '2026-12-23', base: '2026-12-16', compared: 156 },
        ...{ mentioned: { won: 7, lost: 2 }, cited: { won: 0, lost: 3 }, rank: { won: 1, lost: 0 } },
        items: [
          ['won', null, null],
          [null, 'lost', { before: 4, now: 2 }],
          ['lost', 'lost', null],
        ].map(([mentioned, cited, rank], n) => ({
          ...{ promptId: id(n + 1), question: questions[n]?.question, ...models[n] },
          ...{ mentioned, cited, rank, answerId: id(200 + n), earlierAnswerId: id(300 + n) },
        })),
      },
      one(3),
    ),
  },
  themen: {
    tool,
    input: { view: 'topics', period: '3m' },
    answered: answered(
      {
        origin: 'api',
        shareOfVoicePercent: 28,
        items: [
          {
            ...{ topic: 'Laufanalyse', important: true, questions: 9, ...tally(36, 25, 14) },
            ...{ weightPercent: 30, searchesPerMonth: 5400, keywords: 12, keywordsWithVolume: 11 },
            ...{ shareOfVoicePercent: 52, shareOfVoiceChangePoints: 4 },
            ...{ worthWorkFor: [], points: null },
          },
          {
            ...{ topic: 'Passform', important: false, questions: 21, ...tally(84, 19, 6) },
            ...{ weightPercent: 70, searchesPerMonth: 9900, keywords: 31, keywordsWithVolume: 28 },
            ...{ shareOfVoicePercent: 18, shareOfVoiceChangePoints: -3 },
            ...{ worthWorkFor: ['answers', 'searches'], points: null },
          },
          {
            ...{ topic: null, important: false, questions: 12, ...tally(0, 0, 0) },
            ...{ weightPercent: 0, searchesPerMonth: null, keywords: 0, keywordsWithVolume: 0 },
            ...{ shareOfVoicePercent: null, shareOfVoiceChangePoints: null },
            ...{ worthWorkFor: [], points: null },
          },
        ],
      },
      one(3),
    ),
  },
  marke: {
    tool,
    input: { view: 'brand_report' },
    answered: answered(
      {
        ...{ brand: 'Laufschuhe Profi', questions: 42 },
        models: models.slice(0, 2).map(({ model }, n) => ({
          ...{ model, ...tally(40, 18 - n * 10, 9) },
          examples: [{ question: questions[n]?.question, measuredAt, ...cell(400 + n, '2') }],
        })),
      },
      { period: null },
    ),
  },
  text: {
    tool,
    input: { view: 'providers' },
    answered: answered({ assistants: [], notInLanguage: [] }, { period: null, asOf: null }),
  },
  quelle: {
    tool: 'ai_answers',
    input: { view: 'cited_questions', item: 'laufmagazin.example' },
    answered: answered({ item: 'laufmagazin.example', url: null, total: 0, questions: [] }),
  },
  antworten: {
    tool: 'ai_answers',
    input: { view: 'list', period: '3m' },
    answered: answered(
      {
        items: questions.slice(0, 3).map(({ promptId, question }, n) => ({
          ...{ id: id(500 + n), promptId, question, ...models[n], origin: 'api', measuredAt },
          ...{ mentioned: n < 2, cited: n === 0, rank: n === 1 ? 2 : null, competitors: ['Sportwelt'] },
          ...{ excerpt: text.slice(0, 180), characters: text.length },
        })),
      },
      { page: { next: 'cursor-2-abcdef', total: 160 } },
    ),
  },
  antwort: {
    tool: 'ai_answers',
    input: { view: 'answer', answerId: id(500) },
    answered: answered(
      {
        ...{ id: id(500), version: 1, promptId: id(1), question: questions[0]?.question },
        ...{ ...models[0], origin: 'api', measuredAt, mentioned: true, cited: true, rank: 1 },
        brands: [
          { domain: 'sportwelt.example', named: true, cited: false },
          { domain: 'schuhriese.example', named: false, cited: false },
        ],
        ...{ text, textFrom: 0, characters: text.length, textNext: null },
        ...{ citationCount: 2, sourceCount: 0, sources: [] },
        citations: [
          'https://laufschuhe-profi.example/laufanalyse',
          'https://www.laufmagazin.example/test/laufanalyse-in-hamburg-im-vergleich',
        ],
        followUps: ['Was kostet eine Laufanalyse?', 'Brauche ich dafür einen Termin?'],
      },
      { period: null },
    ),
  },
}
export const answers = ({ view, action }: Record<string, unknown>) =>
  action === 'create'
    ? { ...frame, data: { task: id(900), number: 41, status: 'created' } }
    : (Object.values(cases).find(({ input }) => input?.view === view)?.answered ?? {})
