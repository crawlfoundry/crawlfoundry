import type { Frame } from '@crawlfoundry/contracts/agent/common'
import type { Chances, KeywordItem, ListRow } from '@crawlfoundry/contracts/agent/keywords'
import { Cents } from '@crawlfoundry/contracts/access'
import type { FrameLocator } from 'playwright'
import type { z } from 'zod'
import { frame, preview } from './purchase.ts'

const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const measuredAt = '2026-12-19T08:00:00.000Z'
const row = (
  n: number,
  phrase: string,
  volume: number | null,
  difficulty: number | null,
  position: number | null,
  more: Partial<KeywordItem> = {},
): KeywordItem => ({
  id: id(n),
  phrase,
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  topic: null,
  targetPage: null,
  priority: null,
  status: 'backlog',
  tags: [],
  lists: [],
  tracked: false,
  origin: 'manual',
  volume,
  difficulty,
  competition: null,
  cpc: volume === null ? null : { minor: 40 + n * 13, currency: 'EUR' },
  intent: 'commercial',
  measuredAt: volume === null ? null : measuredAt,
  position,
  previousPosition: null,
  previousAt: null,
  url: null,
  depth: null,
  positionAt: null,
  doubt: null,
  localVolume: null,
  createdAt: measuredAt,
  updatedAt: measuredAt,
  version: 1,
  ...more,
})
export const rows: KeywordItem[] = [
  row(1, 'laufschuhe damen', 60500, 62, 8, {
    previousPosition: 11,
    url: 'https://laufschuhe-profi.example/damen/laufschuhe',
    lists: ['Kategorie Damen'],
    status: 'in_progress',
    intent: 'transactional',
  }),
  row(2, 'laufanalyse kiel', 880, 14, 2, {
    previousPosition: 2,
    url: 'https://laufschuhe-profi.example/laufanalyse',
    status: 'published',
  }),
  row(3, 'trailrunning schuhe wasserdicht', 5400, 38, 17, {
    previousPosition: 13,
    url: 'https://laufschuhe-profi.example/ratgeber/trailrunning-schuhe-wasserdicht',
    lists: ['Trailrunning', 'Ratgeber'],
    status: 'researched',
  }),
  row(4, 'welche laufschuhe bei überpronation', 2900, 27, null, {
    depth: 100,
    intent: 'informational',
    lists: ['Ratgeber'],
  }),
  row(5, 'laufschuhe für breite füße mit dämpfung für schwere läufer', null, null, null, {
    intent: null,
  }),
  row(6, 'laufschuhe marathon', 3600, 44, 34, {
    previousPosition: 41,
    url: 'https://laufschuhe-profi.example/marathon',
  }),
]
const answer = (data: object, more: Partial<Frame> = {}) => ({
  ...frame,
  asOf: measuredAt,
  source: 'purchased' as const,
  link: 'https://app.example/o/nordlicht/w/laufschuhe/keywords/library',
  untrusted: ['data.items[].phrase'],
  ...more,
  data,
})
const term = (n: number) => {
  const { id: key, phrase, volume, position, targetPage } = rows[n - 1] ?? row(n, '', 0, 0, 0)
  return { id: key, phrase, volume, position, targetPage }
}
type Chance = z.infer<typeof Chances>['items'][number]
const chance = (n: number, more: Pick<Chance, 'score' | 'next' | 'reasons'>): Chance => {
  const { previousPosition, volume, difficulty, url, topic, intent } = rows[n - 1] ?? row(n, '', 0, 0, 0)
  return {
    ...{ ...term(n), previousPosition, volume: volume ?? 0, difficulty, url, topic, intent },
    ...{ previousDay: null, demandChange: null, potential: 900, ...more },
  }
}
export const chances: Chance[] = [
  chance(3, { score: 78, next: 'optimize_page', reasons: ['near_top', 'easy', 'falling'] }),
  chance(4, { score: 64, next: 'create_content', reasons: ['easy', 'no_page'] }),
  chance(1, { score: 38, next: 'optimize_page', reasons: ['near_top'] }),
]
// The columns the tool answers with while nobody names others.
export const short = ({
  id,
  phrase,
  score,
  next,
  reasons,
  volume,
  difficulty,
  position,
  url,
}: Chance) => ({
  ...{ id, phrase, score, next, reasons, volume, difficulty, position, url },
})
const group = (
  name: string | null,
  count: number,
  volume: number | null,
  difficulty: number | null,
  top10: number,
  phrase: string | null,
  position: number | null,
) => ({
  ...{ name, count, tracked: top10 * 2, volume, withVolume: volume ? count : 0, difficulty },
  ...{ ranked: top10 * 2, top10, averagePosition: position && position + 9 },
  best: phrase && position ? { id: id(count), phrase, position } : null,
})
const list = (n: number, name: string): ListRow => ({
  id: id(n),
  name,
  mode: 'manual',
  rules: null,
  color: 'teal',
  icon: 'list',
  count: 12,
  withVolume: 10,
  volume: 12000,
  difficulty: 31,
  top10: 3,
  updatedAt: measuredAt,
})
// Answers to the calls of the buttons.
export const answers: Record<string, (input: Record<string, unknown>) => object> = {
  keyword_groups_list: ({ view }) =>
    answer(
      view === 'lists'
        ? { items: [list(41, 'Kategorie Damen'), list(42, 'Ratgeber'), list(43, 'Trailrunning')] }
        : {
            stages: ['backlog', 'researched', 'in_progress', 'published', 'archived'].map((key) => ({
              key,
              name: key === 'researched' ? 'Bereit zum Schreiben' : null,
              color: 'teal',
              count: 3,
            })),
          },
    ),
  keywords_save: ({ keywordIds }) =>
    answer({ ids: keywordIds, changed: (keywordIds as string[]).length, refused: [] }),
  items_delete: ({ ids }) =>
    answer({
      items: (ids as string[]).map((entry) => ({
        id: entry,
        error: null,
        label: 'Keyword',
        result: 'deleted',
        restorableUntil: '2027-01-24T08:00:00.000Z',
      })),
    }),
  // Prices exactly the chosen keywords. Those with figures come free.
  keyword_data_preview: ({ keywordIds }) => {
    const chosen = rows.filter(({ id: key }) => (keywordIds as string[]).includes(key))
    const quantity = chosen.filter(({ volume }) => volume === null).length
    const cents = Cents.parse(Math.ceil(quantity * 0.04 + 1))
    return answer({
      ...preview,
      maximumCents: cents,
      items: [{ item: 'keyword_metrics', quantity, unitPrice: '0.0004', fee: '0.01', cents }],
      reused: { count: chosen.length - quantity, oldestAt: measuredAt, newestAt: measuredAt },
    })
  },
  keywords_list: () => answer({ items: [...rows].reverse() }, { page: { next: null, total: 6 } }),
}
const tool = 'keywords_list'
const reply = (name: string, input: Record<string, unknown>) => {
  const data = answers[name]?.(input)
  return data && { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
}
const pick = async (view: FrameLocator) => {
  await view.getByRole('checkbox').nth(3).check()
  await view.getByRole('checkbox').nth(5).check()
}
const listed = answer(
  { items: rows },
  {
    page: { next: 'bmV4dC1wYWdl', total: 1530 },
    coverage: { known: 5, total: 6 },
    missing: [{ fields: ['volume', 'difficulty'], reason: 'not_measured' }],
  },
)
const button = (view: FrameLocator, name: string) => view.getByRole('button', { name })
export const cases = {
  zeilen: { tool, input: { view: 'rows' }, answered: listed },
  status: {
    tool,
    input: { view: 'rows' },
    answered: listed,
    answer: reply,
    act: async (view: FrameLocator) => {
      await pick(view)
      await button(view, 'Status setzen').click()
    },
  },
  liste: {
    tool,
    input: { view: 'rows' },
    answered: listed,
    answer: reply,
    act: async (view: FrameLocator) => {
      await pick(view)
      await button(view, 'In Liste legen').click()
    },
  },
  kaufen: {
    tool,
    input: { view: 'rows' },
    answered: listed,
    answer: reply,
    act: async (view: FrameLocator) => {
      await pick(view)
      await button(view, 'Kennzahlen holen').click()
    },
  },
  leer: {
    tool,
    input: { view: 'rows' },
    answered: answer({ items: [] }, { page: { next: null, total: 0 } }),
  },
  summe: {
    tool,
    input: { view: 'summary' },
    answered: answer(
      {
        total: 1530,
        tracked: 210,
        withMetrics: 1284,
        withPosition: 210,
        volume: 1284000,
        difficulty: 41,
        top3: 18,
        top10: 74,
        up: 31,
        down: 22,
        new: 4,
        statuses: { backlog: 1120, researched: 240, in_progress: 48, published: 122 },
        intents: {
          commercial: 610,
          informational: 420,
          transactional: 231,
          navigational: 23,
          unknown: 246,
        },
        demand: Array.from({ length: 24 }, (_, n) => ({
          month: `${n < 12 ? 2025 : 2026}-${String((n % 12) + 1).padStart(2, '0')}-01`,
          volume: Math.round(900000 + 380000 * Math.sin((n / 12) * 2 * Math.PI - 1) + n * 9000),
          counted: 1200,
        })),
        demandChange: 12,
        positions: { top3: 18, pos4_10: 56, pos11_20: 71, pos21_plus: 41, unranked: 1344 },
        open: {
          ...{ withoutVolume: 246, purchasable: 231, outdated: 88, withoutPosition: 1320 },
          ...{ withoutTopic: 0, withoutTargetPage: 1402, withoutList: 1490 },
        },
      },
      { coverage: { known: 1284, total: 1530 } },
    ),
  },
  chancen: {
    tool,
    input: { view: 'chances' },
    answered: answer(
      {
        reasons: { near_top: 71, easy: 118, falling: 22, rising_demand: 9, wrong_page: 4, no_page: 640 },
        items: chances,
      },
      { page: { next: 'bmV4dC1wYWdl', total: 804 } },
    ),
  },
  gruppen: {
    tool,
    input: { view: 'groups', by: 'topic' },
    answered: answer(
      {
        items: [
          group('Trailrunning: wasserdicht', 212, 96000, 31, 9, 'trailrunning schuhe', 5),
          group('Laufanalyse', 64, 5400, 14, 21, 'laufanalyse kiel', 2),
          group(null, 246, null, null, 0, null, null),
        ],
      },
      { page: { next: null, total: 3 } },
    ),
  },
  konkurrenz: {
    tool,
    input: { view: 'overlaps' },
    answered: answer(
      {
        checked: 210,
        items: [
          {
            keyword: term(1),
            pages: [
              { url: 'https://laufschuhe-profi.example/damen/laufschuhe', position: 8 },
              { url: 'https://laufschuhe-profi.example/ratgeber/laufschuhe-damen', position: 14 },
            ],
            ...{ other: null, shared: null },
          },
          { keyword: term(3), pages: [], other: term(6), shared: 6 },
        ],
      },
      { page: { next: null, total: 2 } },
    ),
  },
  verteilung: {
    tool,
    input: { view: 'spread', field: 'difficulty' },
    answered: answer({
      field: 'difficulty',
      steps: [40, 122, 210, 260, 241, 180, 120, 71, 30, 10].map((count, n) => ({ from: n * 10, count })),
      unknown: 246,
    }),
  },
  themen: {
    tool,
    input: { view: 'matrix', axis: 'intent' },
    answered: answer({
      axis: 'intent',
      total: 1530,
      volume: 1284000,
      topics: (
        [
          ['Damen', 320, 482000, [12, 18, 122, 168]],
          ['Trailrunning', 212, 96000, [88, 2, 90, 32]],
          ['Laufanalyse', 64, 5400, [31, 20, 9, 4]],
          [null, 246, null, [0, 0, 0, 0]],
        ] as const
      ).map(([topic, total, volume, counts]) => ({
        topic,
        total,
        volume,
        cells: ['informational', 'navigational', 'commercial', 'transactional'].map((column, n) => ({
          column,
          count: counts[n] ?? 0,
          volume: null,
        })),
      })),
    }),
  },
  potenzial: {
    tool,
    input: { view: 'opportunities' },
    answered: answer({
      total: 1530,
      placed: 1284,
      withoutDifficulty: 246,
      withoutVolume: 246,
      median: { volume: 720, difficulty: 38 },
      quick: 311,
      big: 331,
      niche: 330,
      hold: 312,
    }),
  },
  vergleich: {
    tool,
    input: {
      view: 'compare',
      domains: ['schuhriese.example', 'laufwelt-hamburg.example'],
      market: 'DE',
      language: 'de',
    },
    answered: answer(
      {
        items: rows.slice(0, 4).map(({ id: key, phrase, volume, difficulty, position }, n) => ({
          id: key,
          phrase,
          volume,
          difficulty,
          measuredAt,
          depth: 100,
          ranks: [
            { domain: 'laufschuhe-profi.example', position, url: null },
            { domain: 'schuhriese.example', position: n + 1, url: null },
            { domain: 'laufwelt-hamburg.example', position: n === 2 ? null : 9 + n * 4, url: null },
          ],
        })),
      },
      { page: { next: null, total: 4 } },
    ),
  },
  text: {
    tool,
    input: { view: 'lookup', phrases: ['laufschuhe'], market: 'DE', language: 'de' },
    answered: answer({ matches: [{ phrase: 'laufschuhe', id: rows[0]?.id, tracked: true }] }),
  },
}
