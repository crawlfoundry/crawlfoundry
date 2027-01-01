import type { Compact } from '../display/compact.ts'
import { lines } from '../display/charts.ts'
import { h, type Child } from '../display/dom.ts'
import { measurer, measureWords } from '../display/measure.ts'
import { plainName } from '../display/names.ts'
import {
  across,
  button,
  card,
  change,
  choice,
  figures,
  known,
  notice,
  pathOf,
  plainCard,
  section,
  spanOf,
  table,
  toned,
  type Better,
  type Column,
} from '../display/parts.ts'
import { band, placeText, rankStack, rankWords, type Place } from '../display/ranks.ts'
import { display, typed, type Answer, type Input, type Paint, type View } from '../display/spec.ts'
import { listing, periodChoice, sorter, walk, without, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'
import type { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'

const sold = [
  'vaItem_ranking_measurement',
  'vaItem_complete_results',
  'vaItem_second_measurement',
] as const
const words = {
  ...rankWords,
  ...measureWords,
  title: ['Rankings', 'Rankings'],
  visibility: ['Sichtbarkeit', 'Visibility'],
  average: ['Mittlere Position', 'Average position'],
  top3: ['Unter den ersten 3', 'In the top 3'],
  top10: ['Unter den ersten 10', 'In the top 10'],
  best: ['Top 10', 'Top 10'],
  all: ['Keywords', 'Keywords'],
  clicks: ['Geschätzte Klicks', 'Estimated clicks'],
  spread: ['Verteilung', 'Distribution'],
  sinceStart: ['Seit Beginn des Zeitraums', 'Since the period began'],
  sinceLast: ['Seit der letzten Messung', 'Since the last measurement'],
  sinceDay: ['Seit der Messung vom {date}', 'Since the measurement of {date}'],
  up: ['Gestiegen', 'Up'],
  down: ['Gefallen', 'Down'],
  new: ['Neu gefunden', 'Newly found'],
  lost: ['Verloren', 'Lost'],
  showCourse: ['Verlauf zeigen', 'Show the course'],
  showMovers: ['Gewinner und Verlierer', 'Winners and losers'],
  course: ['Verlauf der Rankings', 'Course of the rankings'],
  courseOf: ['Verlauf von „{phrase}“', 'Course of “{phrase}”'],
  measure: ['Kennzahl', 'Figure'],
  winners: ['Gewinner', 'Winners'],
  losers: ['Verlierer', 'Losers'],
  noMoves: ['In diesem Zeitraum hat sich nichts bewegt.', 'Nothing moved in this period.'],
  nothing: ['Hier ist noch nichts gemessen.', 'Nothing is measured here yet.'],
  keyword: ['Keyword', 'Keyword'],
  volume: ['Volumen', 'Volume'],
  openKeyword: ['Verlauf von {phrase} zeigen', 'Show the course of {phrase}'],
  keywords: [
    '{count, plural, one {# Keyword} other {# Keywords}}',
    '{count, plural, one {# keyword} other {# keywords}}',
  ],
  shown: ['{count, number} gezeigt', '{count, number} shown'],
  flags: ['Auffällig', 'What stands out'],
  leftTop100: ['nicht mehr in den ersten 100', 'left the first 100'],
  leftTop10: ['nicht mehr in den ersten 10', 'left the first 10'],
  drop: ['stark gefallen', 'large drop'],
  urlChanged: ['andere Seite rankt', 'another page ranks'],
  multipleUrls: ['mehrere eigene Seiten', 'several own pages'],
  targetMismatch: ['nicht die Zielseite', 'not the target page'],
  unconfirmed: ['zweite Messung steht aus', 'a second measurement is due'],
  own: ['Eigene Website', 'Own website'],
  pageChanges: ['Wechsel der Seite', 'Changes of the page'],
  noPage: ['keine Seite', 'no page'],
  target: ['Zielseite {path}', 'Target page {path}'],
  heatmap: ['Positionen je Tag', 'Positions per day'],
  groups: ['Gruppen', 'Groups'],
  group: ['Gruppe', 'Group'],
  noTopic: ['Ohne Thema', 'No topic'],
  competing: ['Konkurrierende eigene Seiten', 'Own pages competing'],
  switches: [
    '{count, plural, one {# Wechsel} other {# Wechsel}} im Zeitraum',
    '{count, plural, one {# change} other {# changes}} in the period',
  ],
  noCompeting: ['Keine eigenen Seiten machen sich Konkurrenz.', 'No own pages compete with each other.'],
  rivals: ['Wettbewerber', 'Competitors'],
  start: ['Änderung seit Beginn des Zeitraums', 'Change since the period began'],
  previous: ['Änderung zur Messung davor', 'Change since the measurement before'],
  website: ['Website', 'Website'],
  sample: [
    'Aus {count, number} Keywords mit gespeicherter Ergebnisliste',
    'From {count, number} keywords with a stored result list',
  ],
} as const satisfies Words
type Word = keyof typeof words | (typeof sold)[number]
type V = View<Word>

// The parts of the answers this display reads (contracts agent/rankings).
type Figures = {
  measured: number
  visibility: number | null
  averagePosition: number | null
  top3: number | null
  top10: number | null
  top20: number | null
  top100: number | null
  estimatedClicks: number | null
}
type Moves = Record<'up' | 'down' | 'new' | 'lost', number>
type Summary = {
  keywords: number
  current: Figures
  previous: Figures
  // The keywords of previous, now. Null: nothing was measured before.
  compared: Figures | null
  // Against the start of the period, like previous, and against the measurement before.
  sinceStart: Moves
  sinceLast: Moves & { comparedWith: string | null }
  nearTop10: number | null
}
type Course = { points: (Figures & { day: string })[] }
type Mover = {
  id: string
  phrase: string
  position: Place
  previousPosition: Place
  url: string | null
  volume: number | null
}
type Baseline = { baseline: 'start' | 'previous' }
type Movers = Baseline & { counts: Moves } & Record<'up' | 'down' | 'new' | 'lost', Mover[]>
type Row = Mover & { flags?: string[]; state?: string }
type History = {
  keyword: { id: string; phrase: string; targetPage: string | null }
  points: { day: string; position: Place; url: string | null }[]
  competitors: { host: string; positions: (number | null)[] }[]
  urlChanges: { day: string; from: string | null; to: string | null }[]
}
type Heatmap = { days: string[]; items: { id: string; phrase: string; positions: Place[] }[] }
type Groups = {
  by: string
  items: {
    name: string | null
    keywords: number
    averagePosition: number | null
    change: number | null
    traffic: number | null
    volume: number | null
  }[]
}
type Cannibals = {
  items: {
    id: string
    phrase: string
    position: Place
    urls: { url: string; position: number }[]
    switches: object[]
  }[]
}
type Rival = {
  host: string
  keywords: number
  top3: number
  top10: number
  averagePosition: number | null
  visibility: number
}
type Rivals = { sample: number; own: Rival | null; items: Rival[] }
type RivalCourse = {
  days: string[]
  websites: { host: string; own: boolean; visibility: (number | null)[] }[]
}

// Keywords and period of the question before, for the next one.
const same = ({ input: { period, from, to, filter } }: V): Input => ({
  ...(period !== undefined && { period }),
  ...(from !== undefined && { from, to }),
  ...(filter !== undefined && { filter }),
})
// Measures the keywords of the answer again: by default those the question chose.
const measuring = (view: V, go: Go, any: boolean, chosen: Input = {}) =>
  measurer(view, {
    offered: any && view.can('rankings_preview'),
    named: (item) => {
      const label = sold.find((name) => name === `vaItem_${item}`)
      return label ? view.t(label) : plainName(item)
    },
    price: () => {
      const { filter } = view.input
      return view.call<PurchasePreview>('rankings_preview', {
        ...(filter !== undefined && { filter }),
        ...chosen,
      })
    },
    show: () => go(view.tool, without(view.input, 'cursor'), 'swap'),
  })
// The name of a keyword opens its course.
const opener = (view: V, go: Go, { id, phrase }: { id: string; phrase: string }) =>
  view.can('rankings_keywords')
    ? button(
        h('b', null, phrase),
        () =>
          go('rankings_keywords', {
            ...without(same(view), 'filter'),
            view: 'history',
            keywordId: id,
          }),
        { kind: 'link', key: 'keyword-' + id, label: view.t('openKeyword', { phrase }) },
      )
    : h('b', null, phrase)

// A change only counts keywords measured at both ends.
function standing(view: V, now: Figures, ends?: { before: Figures; now: Figures }) {
  const { t, f } = view
  const entry = (
    label: Word,
    name: keyof Figures,
    format: (value: number) => string,
    better: Better,
  ) => {
    const [previous, then] = [ends?.before[name], ends?.now[name]]
    return {
      label: t(label),
      value: known(view, now[name], format),
      more:
        typeof previous === 'number' && typeof then === 'number' && change(view, then, previous, better),
    }
  }
  return figures([
    entry('visibility', 'visibility', f.percent, 'more'),
    entry('average', 'averagePosition', f.number, 'rank'),
    entry('top3', 'top3', f.number, 'more'),
    entry('top10', 'top10', f.number, 'more'),
    entry('clicks', 'estimatedClicks', f.compact, 'more'),
  ])
}
const moved = ({ t, f }: V, counts: Moves) =>
  figures(
    (['up', 'down', 'new', 'lost'] as const).map((name) => ({
      label: t(name),
      value: toned(
        !counts[name] ? 'plain' : name === 'up' || name === 'new' ? 'good' : 'bad',
        f.number(counts[name]),
      ),
    })),
  )
function summary(view: V, answer: Answer<Summary>, go: Go): Paint {
  const { t, f, can } = view
  const { keywords, current, previous, compared, sinceStart, sinceLast } = answer.data
  const { comparedWith } = sinceLast
  const frame = measuring(view, go, keywords > 0)
  return () =>
    frame(
      {
        title: t('title'),
        about: spanOf(view, answer),
        answer,
        actions: [
          current.measured > 0 &&
            can('rankings_get') &&
            button(t('showCourse'), () => go('rankings_get', { ...same(view), view: 'timeline' }), {
              kind: 'primary',
            }),
          current.measured > 0 &&
            can('rankings_get') &&
            button(t('showMovers'), () => go('rankings_get', { ...same(view), view: 'movers' })),
        ],
      },
      periodChoice(view, go),
      current.measured
        ? [
            standing(view, current, compared ? { before: previous, now: compared } : undefined),
            section(t('spread'), rankStack(view, t('spread'), current)),
            section(t('sinceStart'), moved(view, sinceStart)),
            section(
              comparedWith ? t('sinceDay', { date: f.day(comparedWith) }) : t('sinceLast'),
              moved(view, sinceLast),
            ),
          ]
        : notice(t('nothing')),
    )
}

const measures = {
  visibility: { word: 'visibility', reversed: false },
  averagePosition: { word: 'average', reversed: true },
  top10: { word: 'top10', reversed: false },
  estimatedClicks: { word: 'clicks', reversed: false },
} as const
type Measure = keyof typeof measures
function timeline(view: V, answer: Answer<Course>, go: Go): Paint {
  const { t, f, can, draw } = view
  const { points } = answer.data
  const [first, last] = [points[0], points.at(-1)]
  let shown: Measure = 'visibility'
  const frame = measuring(view, go, points.length > 0)
  return () =>
    frame(
      {
        title: t('course'),
        about: spanOf(view, answer),
        answer,
        actions: [
          can('rankings_get') &&
            button(t('showMovers'), () => go('rankings_get', { ...same(view), view: 'movers' })),
        ],
      },
      periodChoice(view, go),
      last
        ? [
            standing(
              view,
              last,
              first && first !== last && first.measured === last.measured
                ? { before: first, now: last }
                : undefined,
            ),
            section(
              t(measures[shown].word),
              lines(view, {
                label: t(measures[shown].word),
                points: points.map(({ day }) => f.date(day)),
                series: [
                  {
                    name: t(measures[shown].word),
                    color: 'var(--viz-self)',
                    values: points.map((point) => point[shown]),
                  },
                ],
                format: shown === 'visibility' ? f.percent : f.compact,
                reversed: measures[shown].reversed,
                ...(!measures[shown].reversed && { from: 0 }),
              }),
              choice(
                t('measure'),
                (Object.keys(measures) as Measure[]).map((value) => ({
                  value,
                  text: t(measures[value].word),
                })),
                shown,
                (value) => {
                  shown = value
                  draw()
                },
              ),
            ),
            section(t('spread'), rankStack(view, t('spread'), last)),
          ]
        : notice(t('nothing')),
    )
}

const phraseColumn = (view: V, go: Go): Column<Row> => ({
  key: 'phrase',
  title: view.t('keyword'),
  cell: (row) => {
    const reasons = [...(row.flags ?? []), ...(row.state === 'unconfirmed' ? ['unconfirmed'] : [])]
      .filter((name): name is Word => name in words)
      .map((name) => view.t(name))
    return [
      opener(view, go, row),
      row.url && h('span', { class: 'sub' }, pathOf(row.url)),
      reasons.length > 0 && h('span', { class: 'sub' }, reasons.join(', ')),
    ]
  },
})
const placeColumn = (view: V): Column<Row> => ({
  key: 'position',
  title: view.t('position'),
  number: true,
  cell: ({ position, previousPosition }) => placeText(view, position, previousPosition),
})
const volumeColumn = (view: V): Column<Row> => ({
  key: 'volume',
  title: view.t('volume'),
  number: true,
  from: 'medium',
  cell: ({ volume }) => known(view, volume, view.f.compact),
})
function movers(view: V, answer: Answer<Movers>, go: Go): Paint {
  const { t } = view
  const { data } = answer
  const list = (word: Word, rows: Mover[]) =>
    rows.length > 0 &&
    section(
      t(word),
      table([phraseColumn(view, go), volumeColumn(view), placeColumn(view)], rows, {
        label: t(word),
        even: true,
      }),
    )
  const frame = measuring(view, go, true)
  return () =>
    frame(
      { title: t('showMovers'), about: [...spanOf(view, answer), t(data.baseline)], answer },
      periodChoice(view, go),
      moved(view, data.counts),
      data.up.length + data.down.length + data.new.length + data.lost.length
        ? [
            list('losers', data.down),
            list('lost', data.lost),
            list('winners', data.up),
            list('new', data.new),
          ]
        : notice(t('noMoves')),
    )
}
function rows(view: V, first: Answer<Baseline & { items: Row[] }>, go: Go): Paint {
  const { t } = view
  const list = listing(view, first, 'position')
  const sorting = sorter(view, list)
  const { measured } = view.input
  const frame = measuring(view, go, first.data.items.length > 0, {
    ...(measured !== undefined && { measured }),
  })
  return () => {
    const { answer, rows, failure, more } = list
    const total = answer.page?.total ?? rows.length
    return frame(
      {
        title: t('keywords', { count: total }),
        about: [
          ...spanOf(view, answer),
          t(first.data.baseline),
          total > rows.length && t('shown', { count: rows.length }),
        ],
        answer,
        actions: [more()],
      },
      null,
      failure,
      rows.length
        ? table(
            [
              { ...phraseColumn(view, go), ...sorting('phrase') },
              { ...volumeColumn(view), ...sorting('volume', true) },
              { ...placeColumn(view), ...sorting('position') },
            ],
            rows,
            { label: t('keywords', { count: rows.length }) },
          )
        : notice(t('nothing')),
    )
  }
}

const rivalColors = [
  'var(--viz-domain-1)',
  'var(--viz-domain-2)',
  'var(--viz-domain-3)',
  'var(--viz-domain-4)',
]
const numeric = (place: Place) => (typeof place === 'number' ? place : null)
function history(view: V, answer: Answer<History>, go: Go): Paint {
  const { t, f } = view
  const { keyword, points, competitors, urlChanges } = answer.data
  const last = points.at(-1)
  const first = points.find(({ position }) => typeof position === 'number')
  const page = (url: string | null) => (url ? pathOf(url) : t('noPage'))
  const frame = measuring(view, go, true, { keywordIds: [keyword.id] })
  return () =>
    frame(
      {
        title: t('courseOf', { phrase: keyword.phrase }),
        about: [
          ...spanOf(view, answer),
          keyword.targetPage && t('target', { path: pathOf(keyword.targetPage) }),
        ],
        answer,
      },
      periodChoice(view, go),
      last
        ? [
            figures([{ label: t('position'), value: placeText(view, last.position, first?.position) }]),
            lines(view, {
              label: t('courseOf', { phrase: keyword.phrase }),
              points: points.map(({ day }) => f.date(day)),
              series: [
                {
                  name: t('own'),
                  color: 'var(--viz-self)',
                  values: points.map(({ position }) => numeric(position)),
                },
                ...competitors.slice(0, 4).map(({ host, positions }, index) => ({
                  name: host,
                  color: rivalColors[index] ?? '',
                  values: positions,
                  dashed: true,
                })),
              ],
              format: f.number,
              reversed: true,
              from: 1,
            }),
            urlChanges.length > 0 &&
              section(
                t('pageChanges'),
                h(
                  'ul',
                  { class: 'entries' },
                  urlChanges
                    .slice(-5)
                    .reverse()
                    .map(({ day, from, to }) =>
                      h(
                        'li',
                        null,
                        h('span', { class: 'faint' }, f.date(day)),
                        ` ${page(from)} → ${page(to)}`,
                      ),
                    ),
                ),
              ),
          ]
        : notice(t('nothing')),
    )
}
function heatmap(view: V, answer: Answer<Heatmap>, go: Go): Paint {
  const { t, f } = view
  const { days, items } = answer.data
  type Item = (typeof items)[number]
  const frame = measuring(view, go, items.length > 0)
  return () =>
    frame(
      { title: t('heatmap'), about: spanOf(view, answer), answer },
      periodChoice(view, go),
      items.length && days.length
        ? across(
            t('heatmap'),
            table<Item>(
              [
                { key: 'phrase', title: t('keyword'), cell: (item) => opener(view, go, item) },
                ...days.map((day, index): Column<Item> => ({
                  key: day,
                  title: f.dayMonth(day),
                  number: true,
                  cell: ({ positions }) => {
                    const place = positions[index]
                    return h(
                      'span',
                      { class: `cell band-${band(place)}` },
                      typeof place === 'number' ? f.number(place) : placeText(view, place),
                    )
                  },
                })),
              ],
              items,
              { label: t('heatmap') },
            ),
            true,
          )
        : notice(t('nothing')),
    )
}
function groups(view: V, first: Answer<Groups>, go: Go): Paint {
  const { t, f } = view
  const list = listing(view, first, '-traffic')
  const sorting = sorter(view, list)
  const isPage = ['page', 'directory'].includes(first.data.by)
  type Group = Groups['items'][number]
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      { title: t('groups'), about: spanOf(view, answer), answer, actions: [more()] },
      periodChoice(view, go),
      failure,
      rows.length
        ? table<Group>(
            [
              {
                key: 'name',
                title: t('group'),
                ...sorting('name'),
                cell: ({ name }) =>
                  h('b', null, name === null ? t('noTopic') : isPage ? pathOf(name) : name),
              },
              {
                key: 'keywords',
                title: t('all'),
                number: true,
                from: 'medium',
                ...sorting('keywords', true),
                cell: ({ keywords }) => f.number(keywords),
              },
              {
                key: 'position',
                title: t('average'),
                number: true,
                ...sorting('position'),
                cell: ({ averagePosition, change: gain }) =>
                  known(view, averagePosition, (value) => [
                    f.number(value),
                    gain ? [' ', h('small', null, change(view, value, value + gain, 'rank'))] : null,
                  ]),
              },
              {
                key: 'traffic',
                title: t('clicks'),
                number: true,
                from: 'medium',
                ...sorting('traffic', true),
                cell: ({ traffic }) => known(view, traffic, f.compact),
              },
            ],
            rows,
            { label: t('groups') },
          )
        : notice(t('nothing')),
    )
  }
}
function competing(view: V, answer: Answer<Cannibals>, go: Go): Paint {
  const { t } = view
  const { items } = answer.data
  return () =>
    card(
      view,
      { title: t('competing'), about: spanOf(view, answer), answer },
      items.length
        ? table<Cannibals['items'][number]>(
            [
              {
                key: 'phrase',
                title: t('keyword'),
                cell: (item) => [
                  opener(view, go, item),
                  item.urls.map(({ url, position }) =>
                    h('span', { class: 'sub' }, `${position}. ${pathOf(url)}`),
                  ),
                  item.switches.length > 0 &&
                    h('span', { class: 'sub' }, t('switches', { count: item.switches.length })),
                ],
              },
              {
                key: 'position',
                title: t('position'),
                number: true,
                cell: ({ position }) => placeText(view, position),
              },
            ],
            items,
            { label: t('competing') },
          )
        : notice(t('noCompeting'), 'good'),
    )
}
function rivals(view: V, answer: Answer<Rivals>): Paint {
  const { t, f } = view
  const { sample, own, items } = answer.data
  const all = [...(own ? [own] : []), ...items]
  return () =>
    card(
      view,
      { title: t('rivals'), about: spanOf(view, answer), answer },
      all.length
        ? table<Rival>(
            [
              {
                key: 'host',
                title: t('website'),
                cell: ({ host }) => [
                  h('b', null, host),
                  host === own?.host && h('span', { class: 'sub' }, t('own')),
                ],
              },
              {
                key: 'visibility',
                title: t('visibility'),
                number: true,
                cell: ({ visibility }) => f.percent(visibility),
              },
              { key: 'top10', title: t('best'), number: true, cell: ({ top10 }) => f.number(top10) },
              {
                key: 'average',
                title: t('average'),
                number: true,
                from: 'medium',
                cell: ({ averagePosition }) => known(view, averagePosition, f.number),
              },
            ],
            all,
            { label: t('rivals') },
          )
        : notice(t('nothing')),
      h('p', { class: 'sub' }, t('sample', { count: sample })),
    )
}
function rivalCourse(view: V, answer: Answer<RivalCourse>, go: Go): Paint {
  const { t, f } = view
  const { days, websites } = answer.data
  let color = 0
  const series = websites.slice(0, 5).map(({ host, own, visibility }) => ({
    name: host,
    color: own ? 'var(--viz-self)' : (rivalColors[color++] ?? ''),
    values: visibility,
    dashed: !own,
  }))
  return () =>
    card(
      view,
      { title: t('visibility'), about: spanOf(view, answer), answer },
      periodChoice(view, go),
      days.length
        ? lines(view, {
            label: t('visibility'),
            points: days.map((day) => f.date(day)),
            series,
            format: f.percent,
            from: 0,
          })
        : notice(t('nothing')),
    )
}

// Where the website stands, how that changed and because of which keywords.
export default /* @__PURE__ */ display({
  shows: ['rankings_get', 'rankings_keywords'],
  calls: ['rankings_get', 'rankings_keywords', 'rankings_preview', 'purchases_confirm'],
  catalog: sold,
  words,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      const known: [string, (view: V, answer: Answer<never>, go: Go) => Paint][] = [
        ['sinceLast', summary],
        [
          'points' in data && 'keyword' in data ? 'keyword' : 'points',
          'keyword' in data ? history : timeline,
        ],
        ['counts', movers],
        [
          'days' in data && 'websites' in data ? 'websites' : 'days',
          'websites' in data ? rivalCourse : heatmap,
        ],
        ['by', groups],
        ['own', rivals],
        ['switches', competing],
      ]
      const found = known.find(([field]) => field in data)
      if (found) return found[1](view, typed(answer), go)
      const [row] = Array.isArray(data.items) ? (data.items as object[]) : []
      if (row && 'previousPosition' in row) return rows(view, typed(answer), go)
      return () => plainCard(view, answer) satisfies Child
    }),
})

export const compact: Compact = (answer, { t, f }) => {
  const title = t('rankings')
  const label = t('keyword')
  const metric = t('position')
  const data = typed<
    Summary | Course | History | Movers | Groups | Heatmap | Rivals | RivalCourse | { items: Row[] }
  >(answer).data
  if ('current' in data) {
    const { current, sinceStart } = data
    return {
      title,
      label: t('changes'),
      metric: t('keywords'),
      ...(current.visibility != null && { headline: f.percent(current.visibility) }),
      rows: current.measured
        ? (['down', 'up', 'new', 'lost'] as const).map((key) => [t(key), sinceStart[key]])
        : [],
    }
  }
  if ('points' in data) {
    const rank = 'keyword' in data
    const trend = data.points.map(
      (p) => [f.dayMonth(p.day), 'position' in p ? p.position : p.visibility] as const,
    )
    return {
      title: rank ? data.keyword.phrase : title,
      label: t('day'),
      metric: rank ? metric : t('visibility'),
      rank,
      percent: !rank,
      trend,
      rows: trend.slice(-5).reverse(),
    }
  }
  if ('websites' in data) {
    const own = data.websites.find((site) => site.own)
    return {
      title,
      label: t('domain'),
      metric: t('visibility'),
      percent: true,
      trend: data.days.map((day, i) => [f.dayMonth(day), own?.visibility[i]]),
      rows: data.websites.map((site) => [site.host, site.visibility.at(-1)]),
    }
  }
  if ('by' in data)
    return {
      title,
      label: t('group'),
      metric: t('keywords'),
      rows: data.items.map((row) => [row.name ?? t('unknown'), row.keywords]),
    }
  if ('own' in data)
    return {
      title,
      label: t('domain'),
      metric: t('visibility'),
      percent: true,
      rows: data.items.map((row) => [row.host, row.visibility]),
    }
  if ('days' in data)
    return {
      title,
      label,
      metric,
      rank: true,
      rows: data.items.map((row) => [row.phrase, row.positions.at(-1), row.positions.at(-2)]),
    }
  const list = 'counts' in data ? [...data.down, ...data.up, ...data.new, ...data.lost] : data.items
  return {
    title,
    label,
    metric,
    rank: true,
    rows: (list ?? []).map((row) => [row.phrase, row.position, row.previousPosition]),
  }
}
