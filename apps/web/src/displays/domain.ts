import type { Compact } from '../display/compact.ts'
import { lines, stack } from '../display/charts.ts'
import { metricUsd, supplierAmount, unitPrice } from '../supplier-money.ts'
import { h, moneyTip, type Child } from '../display/dom.ts'
import { displayName } from '../display/format.ts'
import {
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
  table,
  toned,
  type Column,
} from '../display/parts.ts'
import { bandColors, placeText, rankWords } from '../display/ranks.ts'
import { display, typed, type Answer, type Input, type Paint, type View } from '../display/spec.ts'
import { taskMaker, taskTool, taskWords } from '../display/task.ts'
import { listing, periodChoice, walk, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'

const words = {
  ...taskWords,
  ...rankWords,
  history: ['Verlauf', 'History'],
  traffic: ['Besuche im Monat, geschätzt', 'Visits per month, estimated'],
  visits: ['Besuche', 'Visits'],
  keywords: ['Keywords', 'Keywords'],
  valueUsd: ['Wert der Besuche', 'Value of the visits'],
  authority: ['Autorität, 0 bis 100', 'Authority, 0 to 100'],
  linkingDomains: ['Verweisende Domains', 'Linking domains'],
  links: ['Links', 'Links'],
  top3: ['Keywords auf 1 bis 3', 'Keywords on 1 to 3'],
  top10: ['Keywords auf 1 bis 10', 'Keywords on 1 to 10'],
  paidTraffic: ['Besuche über Anzeigen', 'Visits from ads'],
  paidKeywords: ['Keywords mit Anzeigen', 'Keywords with ads'],
  newDomains: ['Neue Domains', 'New domains'],
  lostDomains: ['Verlorene Domains', 'Lost domains'],
  newLinks: ['Neue Links', 'New links'],
  lostLinks: ['Verlorene Links', 'Lost links'],
  measure: ['Kennzahl', 'Figure'],
  now: ['Dieses Jahr', 'This year'],
  yearBefore: ['Ein Jahr davor', 'A year before'],
  worst: [
    'Am stärksten ging es im {month} zurück, um {count}.',
    'The largest loss was in {month}, by {count}.',
  ],
  whatLost: ['Was da verloren ging', 'What was lost then'],
  byMonth: ['Monat für Monat', 'Month by month'],
  monthName: ['Monat', 'Month'],
  gained: ['Neu', 'New'],
  lost: ['Verloren', 'Lost'],
  up: ['Gestiegen', 'Up'],
  down: ['Gefallen', 'Down'],
  every: ['Alle', 'All'],
  show: ['Zeigen', 'Show'],
  lostIn: ['Verlorene Keywords, {month}', 'Lost keywords, {month}'],
  moves_domains: [
    '{gained} neue und {lost} verlorene Domains im Zeitraum',
    '{gained} new and {lost} lost domains in the period',
  ],
  moves_links: [
    '{gained} neue und {lost} verlorene Links im Zeitraum',
    '{gained} new and {lost} lost links in the period',
  ],
  nothing: [
    'Zu dieser Domain ist für den Zeitraum kein Verlauf gespeichert.',
    'No history of this domain is saved for the period.',
  ],
  changes: ['Was sich geändert hat', 'What changed'],
  between: ['{from} gegen {to}', '{from} against {to}'],
  noLists: [
    'Für diesen Zeitraum sind keine zwei Listen gespeichert, die sich vergleichen lassen.',
    'No two lists to compare are saved for this period.',
  ],
  unproven: [
    'Eine der beiden Listen ist nur ein Auszug. Neu und verloren lässt sich daraus nicht belegen.',
    'One of the two lists is only an excerpt. It cannot prove what is new or lost.',
  ],
  noneFound: ['In dieser Auswahl hat sich nichts geändert.', 'Nothing changed in this selection.'],
  keyword: ['Keyword', 'Keyword'],
  volume: ['Volumen', 'Volume'],
  visitsChange: ['Besuche', 'Visits'],
  taskGoal: ['Verlorene Besuche von {domain} zurückholen', 'Win back the lost visits of {domain}'],
  taskWhy: [
    'Zwischen {from} und {to} gingen {lost} Keywords verloren, {down} sind gefallen. Am meisten verloren hat „{phrase}“.',
    '{lost} keywords were lost between {from} and {to}, {down} fell. “{phrase}” lost the most.',
  ],
  spread: ['Verteilung der Positionen', 'Spread of positions'],
  bandTop50: ['21 bis 50', '21 to 50'],
  bandTop100: ['51 bis 100', '51 to 100'],
  strongest: ['Stärkste Keywords', 'Strongest keywords'],
  topPages: ['Stärkste Seiten', 'Strongest pages'],
  page: ['Seite', 'Page'],
  chances: ['Größte Chancen', 'Largest chances'],
  chancesText: [
    '{count, plural, one {# Keyword} other {# Keywords}} auf den Plätzen 4 bis 20, zusammen etwa {gain} Besuche mehr im Monat möglich.',
    '{count, plural, one {# keyword} other {# keywords}} on positions 4 to 20, about {gain} more visits per month possible.',
  ],
  gain: ['Mehr Besuche', 'More visits'],
  yourSite: ['Eigene Website', 'Your website'],
} as const satisfies Words
type Word = keyof typeof words
type V = View<Word>

// The parts of the answers this display reads (contracts agent/domains).
type Head = { domain: string; market: string; language: string; eurPerUsd?: string }
type History = Head & {
  search: {
    month: string
    traffic: number | null
    keywords: number | null
    gained: number | null
    lost: number | null
  }[]
  links: { day: string; linkingDomains: number | null; links: number; authority: number | null }[]
  moves: { unit: 'domains' | 'links'; gained: number; lost: number } | null
  yearOverYear: { month: string; now: number | null; before: number | null }[]
}
type Metric =
  | ('traffic' | 'keywords' | 'valueUsd' | 'top3' | 'top10' | 'paidTraffic' | 'paidKeywords')
  | ('authority' | 'linkingDomains' | 'links' | 'newDomains' | 'lostDomains' | 'newLinks' | 'lostLinks')
type Trends = Head & {
  interval: 'day' | 'week' | 'month'
  trends: { metric: Metric; points: { day: string; value: number }[] }[]
}
type State = 'new' | 'lost' | 'up' | 'down'
type Changes = Head & {
  earlier: { day: string } | null
  later: { day: string } | null
  proof: 'proven' | 'no_earlier' | 'earlier_partial' | 'later_partial'
  counts: { new: number | null; lost: number | null; up: number; down: number }
  items: {
    phrase: string
    state: State
    before: number | null
    after: number | null
    url: string | null
    volume: number | null
    trafficChange: number
  }[]
}
type Figure = {
  name: 'traffic' | 'keywords' | 'valueUsd' | 'authority' | 'linkingDomains' | 'links'
  value: number | null
  change: number | null
}
type Summary = Head & {
  own?: boolean
  figures: Figure[]
  movements: { new: number; up: number; down: number; lost: number | null } | null
  chances?: {
    keywords: number
    gain: number
    top: { phrase: string; position: number; gain: number }[]
  } | null
  bands?: Record<'top3' | 'top10' | 'top20' | 'top50' | 'top100', number> | null
  keywords?: { phrase: string; position: number; change: number | null; traffic: number | null }[]
  pages?: { url: string; keywords: number | null; traffic: number | null }[]
}

const history = 'domains_get'
const compare = 'domains_history'
// The same domain and market for the next question.
const place = ({ input: { domain, market, language } }: V, head?: Head): Input => ({
  domain: head?.domain ?? domain,
  ...(market !== undefined && { market, language }),
})
const about = ({ f }: V, { data, period }: Answer<Head>) => [data.domain, period && f.span(period)]
const shortly = (metric: Metric) => (metric === 'traffic' ? 'visits' : metric)
const amount = (view: V, metric: Metric, rate?: string) =>
  metric === 'valueUsd'
    ? (value: number) => supplierAmount(metricUsd(value), view.locale, rate)
    : view.f.compact
const figure = (view: V, metric: Metric, rate?: string) => (value: number) => {
  const text = amount(view, metric, rate)(value)
  return metric === 'valueUsd' && rate ? moneyTip(text, unitPrice(metricUsd(value), view.locale)) : text
}
const lastDay = (month: string) => {
  const [year = 0, number = 1] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10)
}
const ends = <T>(list: T[], pick: (entry: T) => number | null) => {
  const values = list.map(pick).filter((value) => value !== null)
  return { first: values[0], last: values.at(-1) }
}

function course(view: V, answer: Answer<History>, go: Go): Paint {
  const { t, f, can, draw } = view
  const { data } = answer
  const { search, links, yearOverYear, moves } = data
  const has = {
    traffic: search.some(({ traffic }) => traffic !== null),
    keywords: search.some(({ keywords }) => keywords !== null),
    linkingDomains: links.some(({ linkingDomains }) => linkingDomains !== null),
  }
  type Shown = keyof typeof has
  const offered = (Object.keys(has) as Shown[]).filter((name) => has[name])
  let [shown] = offered
  const figure = (name: Word, { first, last }: ReturnType<typeof ends>) => ({
    label: t(name),
    value: known(view, last, f.compact),
    more: last !== undefined && first !== undefined && change(view, last, first, 'more'),
  })
  // What the list of this month misses against the one before it.
  const lostIn = (month: string) =>
    go(compare, {
      ...{ ...place(view, data), view: 'changes', state: 'lost' },
      ...{ from: lastDay(shiftMonth(month, -1)), to: lastDay(month) },
    })
  const chart = (): Child => {
    if (shown === 'linkingDomains')
      return lines(view, {
        label: t('linkingDomains'),
        points: links.map(({ day }) => f.date(day)),
        series: [
          {
            ...{ name: t('linkingDomains'), color: 'var(--viz-self)' },
            values: links.map(({ linkingDomains }) => linkingDomains),
          },
        ],
        format: f.compact,
      })
    const years = shown === 'traffic' && yearOverYear.some(({ before }) => before !== null)
    const rows = years ? yearOverYear : search
    return lines(view, {
      label: t(shown === 'traffic' ? 'traffic' : 'keywords'),
      points: rows.map(({ month }) => f.month(month)),
      series: years
        ? [
            {
              ...{ name: t('now'), color: 'var(--viz-self)' },
              values: yearOverYear.map(({ now }) => now),
            },
            {
              ...{ name: t('yearBefore'), color: 'var(--viz-neutral)', dashed: true },
              values: yearOverYear.map(({ before }) => before),
            },
          ]
        : [
            {
              name: t(shown === 'traffic' ? 'visits' : 'keywords'),
              color: 'var(--viz-self)',
              values: search.map((row) => row[shown === 'traffic' ? 'traffic' : 'keywords']),
            },
          ],
      format: f.compact,
      from: 0,
    })
  }
  const fallen = () => {
    if (shown !== 'traffic' && shown !== 'keywords') return null
    let worst: { month: string; by: number } | undefined
    for (const [index, row] of search.entries()) {
      const [now, before] = [row[shown], search[index - 1]?.[shown]]
      const by = now !== null && typeof before === 'number' ? before - now : 0
      if (by > (worst?.by ?? 0)) worst = { month: row.month, by }
    }
    if (!worst) return null
    const { month, by } = worst
    return h(
      'div',
      { class: 'panel' },
      h('p', null, t('worst', { month: f.month(month), count: f.compact(by) })),
      can(compare) && button(t('whatLost'), () => lostIn(month), { kind: 'link', key: 'worst' }),
    )
  }
  type Row = History['search'][number]
  const columns: Column<Row>[] = [
    { key: 'month', title: t('monthName'), cell: ({ month }) => f.month(month) },
    ...(['traffic', 'keywords'] as const).map((name): Column<Row> => {
      return {
        ...{ key: name, title: t(name === 'traffic' ? 'visits' : 'keywords'), number: true },
        cell: (row) => known(view, row[name], f.compact),
      }
    }),
    {
      key: 'gained',
      title: t('gained'),
      number: true,
      from: 'medium',
      cell: ({ gained }) => known(view, gained, f.compact),
    },
    {
      ...{ key: 'lost', title: t('lost'), number: true },
      cell: ({ month, lost }) =>
        lost && can(compare)
          ? button(f.compact(lost), () => lostIn(month), {
              ...{
                kind: 'link',
                key: 'lost-' + month,
                label: `${t('lostIn', { month: f.month(month) })}: ${f.compact(lost)}`,
              },
            })
          : known(view, lost, f.compact),
    },
  ]
  const latest = [...search].reverse()
  return () =>
    card(
      view,
      {
        title: t('history'),
        about: about(view, answer),
        answer,
        actions: [
          can(compare) &&
            search.length > 0 &&
            button(t('changes'), () =>
              go(compare, { ...place(view, data), view: 'changes', period: '12m' }),
            ),
        ],
      },
      periodChoice(view, go, ['3m', '12m'], '12m'),
      shown
        ? [
            figures([
              ...(has.traffic
                ? [
                    figure(
                      'visits',
                      ends(search, ({ traffic }) => traffic),
                    ),
                  ]
                : []),
              ...(has.keywords
                ? [
                    figure(
                      'keywords',
                      ends(search, ({ keywords }) => keywords),
                    ),
                  ]
                : []),
              ...(has.linkingDomains
                ? [
                    figure(
                      'linkingDomains',
                      ends(links, ({ linkingDomains }) => linkingDomains),
                    ),
                    figure(
                      'authority',
                      ends(links, ({ authority }) => authority),
                    ),
                  ]
                : []),
            ]),
            section(
              t(shown),
              chart(),
              shown === 'linkingDomains' &&
                moves &&
                h(
                  'p',
                  { class: 'sub' },
                  t(moves.unit === 'links' ? 'moves_links' : 'moves_domains', {
                    gained: f.number(moves.gained),
                    lost: f.number(moves.lost),
                  }),
                ),
              offered.length > 1 &&
                choice(
                  t('measure'),
                  offered.map((value) => ({
                    value,
                    text: t(value === 'traffic' ? 'visits' : value),
                  })),
                  shown,
                  (value) => {
                    shown = value
                    draw()
                  },
                ),
            ),
            fallen(),
            latest.length > 1 && section(t('byMonth'), table(columns, latest, { label: t('byMonth') })),
          ]
        : notice(t('nothing')),
    )
}
function shiftMonth(month: string, by: number) {
  const [year = 0, number = 1] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7)
}

function trends(view: V, answer: Answer<Trends>, go: Go): Paint {
  const { t, f, draw } = view
  const { data } = answer
  const list = data.trends.filter(({ points }) => points.length > 0)
  let shown = list[0]?.metric
  return () => {
    const trend = list.find(({ metric }) => metric === shown)
    const day = data.interval === 'month' ? f.month : f.date
    return card(
      view,
      { title: t('history'), about: about(view, answer), answer },
      periodChoice(view, go, ['3m', '12m'], '12m'),
      trend
        ? [
            figures(
              list.map(({ metric, points }) => {
                const { first, last } = ends(points, ({ value }) => value)
                return {
                  label: t(shortly(metric)),
                  value: known(view, last, figure(view, metric, data.eurPerUsd)),
                  more:
                    metric !== 'valueUsd' &&
                    last !== undefined &&
                    first !== undefined &&
                    change(view, last, first, metric.startsWith('lost') ? 'less' : 'more'),
                }
              }),
            ),
            section(
              t(trend.metric),
              lines(view, {
                label: t(trend.metric),
                points: trend.points.map((point) => day(point.day)),
                series: [
                  {
                    ...{ name: t(shortly(trend.metric)), color: 'var(--viz-self)' },
                    values: trend.points.map(({ value }) => value),
                  },
                ],
                format: amount(view, trend.metric, data.eurPerUsd),
                from: 0,
              }),
              list.length > 1 &&
                choice(
                  t('measure'),
                  list.map(({ metric }) => ({ value: metric, text: t(shortly(metric)) })),
                  shown,
                  (value) => {
                    shown = value
                    draw()
                  },
                ),
            ),
          ]
        : notice(t('nothing')),
    )
  }
}

const states = { new: 'gained', lost: 'lost', up: 'up', down: 'down' } as const
function changes(view: V, answer: Answer<Changes>, go: Go): Paint {
  const { t, f, can, input } = view
  const { data, site } = answer
  const { earlier, later, counts, proof } = data
  const list = listing<Changes['items'][number]>(view, answer)
  const tasks = taskMaker(view)
  const state = Object.keys(states).find((name): name is State => name === input.state)
  const columns: Column<Changes['items'][number]>[] = [
    {
      ...{ key: 'phrase', title: t('keyword') },
      cell: ({ phrase, url }) => [phrase, url && h('span', { class: 'sub' }, pathOf(url))],
    },
    {
      ...{ key: 'before', title: earlier ? f.dayMonth(earlier.day) : '', number: true },
      cell: ({ before }) => placeText(view, before),
    },
    {
      ...{ key: 'after', title: later ? f.dayMonth(later.day) : '', number: true },
      cell: ({ after }) => placeText(view, after),
    },
    {
      ...{ key: 'volume', title: t('volume'), number: true, from: 'medium' },
      cell: ({ volume }) => known(view, volume, f.compact),
    },
    {
      ...{ key: 'traffic', title: t('visitsChange'), number: true },
      cell: ({ trafficChange }) => change(view, trafficChange, 0, 'more') ?? '0',
    },
  ]
  return () => {
    const worst = list.rows.filter(({ trafficChange }) => trafficChange < 0)
    const pages = [...new Set(worst.flatMap(({ url }) => (url?.startsWith('http') ? [url] : [])))]
    const buttons = [
      list.more(),
      // Only for the own website: nobody can work on the pages of a competitor.
      site?.domain === data.domain &&
        earlier &&
        later &&
        worst[0] &&
        tasks.offer('changes', {
          goal: t('taskGoal', { domain: data.domain }),
          rationale: t('taskWhy', {
            ...{ from: f.date(earlier.day), to: f.date(later.day), phrase: worst[0].phrase },
            ...{ lost: f.number(counts.lost ?? 0), down: f.number(counts.down) },
          }),
          subject: `domain:${later.day}`,
          ...(pages.length > 0 && { pages: pages.slice(0, 50) }),
        }),
    ].filter(Boolean)
    return card(
      view,
      {
        title: t('changes'),
        about: [
          data.domain,
          earlier && later && t('between', { from: f.date(earlier.day), to: f.date(later.day) }),
        ],
        answer: list.answer,
      },
      !earlier || !later
        ? notice(t('noLists'))
        : [
            figures(
              (Object.keys(states) as State[]).map((name) => ({
                label: t(states[name]),
                value: known(view, counts[name], (value) =>
                  toned(name === 'new' || name === 'up' ? 'good' : 'bad', f.compact(value)),
                ),
              })),
            ),
            proof !== 'proven' && notice(t('unproven'), 'warn'),
            can(compare) &&
              choice(
                t('show'),
                [
                  { value: 'every' as const, text: t('every') },
                  ...(Object.keys(states) as State[]).map((value) => ({
                    value,
                    text: t(states[value]),
                  })),
                ],
                state ?? 'every',
                (value) =>
                  go(
                    compare,
                    { ...input, state: value === 'every' ? undefined : value, cursor: undefined },
                    'swap',
                  ),
              ),
            list.rows.length
              ? table(columns, list.rows, { label: t('changes') })
              : notice(t('noneFound')),
            list.failure,
            buttons.length > 0 && h('div', { class: 'actions' }, buttons),
          ],
    )
  }
}

function summary(view: V, answer: Answer<Summary>, go: Go): Paint {
  const { t, f, can } = view
  const { data } = answer
  const { movements, chances, bands, keywords = [], pages = [] } = data
  const bandList = bands && [
    { name: t('bandTop3'), value: bands.top3 },
    { name: t('bandTop10'), value: bands.top10 },
    { name: t('bandTop20'), value: bands.top20 },
    { name: t('bandTop50'), value: bands.top50 },
    { name: t('bandTop100'), value: bands.top100 },
  ]
  type Phrase = { phrase: string; position: number }
  const phrase: Column<Phrase> = { key: 'phrase', title: t('keyword'), cell: (row) => row.phrase }
  const position: Column<Phrase> = {
    ...{ key: 'position', title: t('position'), number: true },
    cell: (row) => placeText(view, row.position),
  }
  return () =>
    card(
      view,
      {
        title: data.domain,
        about: [
          data.domain === answer.site?.domain
            ? t('yourSite')
            : displayName(view.locale, 'region', data.market.toUpperCase()),
          answer.period && f.span(answer.period),
        ],
        answer,
        actions: [
          can(history) &&
            button(t('history'), () => go(history, { ...place(view, data), view: 'history' }), {
              kind: 'primary',
            }),
          can(compare) &&
            button(t('changes'), () => go(compare, { ...place(view, data), view: 'changes' })),
        ],
      },
      figures(
        data.figures.map(({ name, value, change: by }) => ({
          label: t(name === 'traffic' ? 'visits' : name),
          value: known(view, value, figure(view, name, data.eurPerUsd)),
          more:
            value !== null &&
            by !== null &&
            name !== 'valueUsd' &&
            change(view, value, value - by, 'more'),
        })),
      ),
      movements &&
        h(
          'p',
          { class: 'dotted' },
          (Object.keys(states) as State[]).map((name) =>
            h('span', null, `${t(states[name])} `, h('b', null, known(view, movements[name], f.number))),
          ),
        ),
      bandList &&
        section(
          t('spread'),
          stack(
            t('spread'),
            bandList.map((entry, index) => ({ ...entry, color: bandColors[index] ?? '' })),
            f.compact,
          ),
        ),
      chances &&
        chances.keywords > 0 &&
        section(
          t('chances'),
          h('p', null, t('chancesText', { count: chances.keywords, gain: f.compact(chances.gain) })),
          table<Phrase & { gain: number }>(
            [
              phrase,
              position,
              { key: 'gain', title: t('gain'), number: true, cell: ({ gain }) => '+' + f.compact(gain) },
            ],
            chances.top,
            { label: t('chances') },
          ),
        ),
      keywords.length > 0 &&
        section(
          t('strongest'),
          table<(typeof keywords)[number]>(
            [
              phrase,
              {
                ...position,
                cell: ({ position: at, change: by }) =>
                  placeText(view, at, by === null ? undefined : at + by),
              },
              {
                ...{ key: 'traffic', title: t('visits'), number: true },
                cell: ({ traffic }) => known(view, traffic, f.compact),
              },
            ],
            keywords,
            { label: t('strongest'), even: true },
          ),
        ),
      pages.length > 0 &&
        section(
          t('topPages'),
          table<(typeof pages)[number]>(
            [
              { key: 'url', title: t('page'), cell: ({ url }) => pathOf(url) },
              {
                ...{ key: 'keywords', title: t('keywords'), number: true },
                cell: (row) => known(view, row.keywords, f.compact),
              },
              {
                ...{ key: 'traffic', title: t('visits'), number: true },
                cell: ({ traffic }) => known(view, traffic, f.compact),
              },
            ],
            pages,
            { label: t('topPages'), even: true },
          ),
        ),
    )
}

// One domain: where it stands, how it got there and which keywords moved. Saved data only,
// nothing here fetches anything new.
export default /* @__PURE__ */ display({
  shows: [history, compare],
  calls: [history, compare, taskTool],
  words,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      if ('yearOverYear' in data) return course(view, typed(answer), go)
      if ('trends' in data) return trends(view, typed(answer), go)
      if ('proof' in data && 'earlier' in data) return changes(view, typed(answer), go)
      if ('figures' in data && 'movements' in data) return summary(view, typed(answer), go)
      return () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t, f }) => {
  const data = typed<History | Summary | Changes | Trends>(answer).data
  const title = data.domain ?? t('domain')
  if ('search' in data || 'trends' in data) {
    const trend =
      'search' in data
        ? data.search.map((p) => [f.month(p.month), p.traffic] as const)
        : (data.trends
            .find((entry) => entry.metric === 'traffic')
            ?.points.map((p) => [f.dayMonth(p.day), p.value] as const) ?? [])
    return {
      title,
      label: 'search' in data ? t('month') : t('day'),
      metric: t('visits'),
      trend,
      rows: trend.slice(-5).reverse(),
    }
  }
  if ('movements' in data && data.movements) {
    const counts = data.movements
    return {
      title,
      label: t('changes'),
      metric: t('keywords'),
      rows: (['up', 'down', 'new', 'lost'] as const).map((key) => [t(key), counts[key]]),
    }
  }
  return {
    title,
    label: t('keyword'),
    metric: t('position'),
    rank: true,
    rows:
      'items' in data
        ? data.items.map((row) => [row.phrase, row.after, row.before])
        : (data.keywords ?? []).map((row) => [row.phrase, row.position]),
  }
}
