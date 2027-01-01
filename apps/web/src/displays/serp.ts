import type { Compact } from '../display/compact.ts'
import type { SerpType } from '@crawlfoundry/contracts/rankings'
import { lines } from '../display/charts.ts'
import { h, type Child } from '../display/dom.ts'
import { displayName } from '../display/format.ts'
import { plainName } from '../display/names.ts'
import {
  button,
  card,
  choice,
  figures,
  fold,
  known,
  meter,
  notice,
  pathOf,
  plainCard,
  section,
  table,
  toned,
  type Column,
  type Tone,
} from '../display/parts.ts'
import { placeText, rankWords } from '../display/ranks.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import { taskMaker, taskTool, taskWords } from '../display/task.ts'
import { listing, periodChoice, walk, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'
import type { Label } from '../messages.ts'

const words = {
  ...taskWords,
  ...rankWords,
  compared: ['Vergleich mit den ersten zehn Treffern', 'Comparison with the first ten results'],
  comparisons: ['Vergleiche mit den Treffern', 'Comparisons with the results'],
  reading: [
    '{done, number} von {total, number} Seiten gelesen. Meist dauert das unter einer Minute.',
    '{done, number} of {total, number} pages read. This usually takes less than a minute.',
  ],
  readPages: ['Gelesene Seiten', 'Pages read'],
  look: ['Stand abrufen', 'Get the state'],
  showIt: ['Vergleich zeigen', 'Show the comparison'],
  stopped: [
    'Der Vergleich endete vorzeitig. Es zählen die {done, number} von {total, number} gelesenen Seiten.',
    'The comparison ended early. It counts the {done, number} of {total, number} pages that were read.',
  ],
  ownUnread: [
    'Die eigene Seite ließ sich nicht lesen. {reason} Bitte beheben und dann neu vergleichen.',
    'Your page could not be read. {reason} Please fix that and compare again.',
  ],
  noneRead: ['Keine der anderen Seiten ließ sich lesen.', 'None of the other pages could be read.'],
  whyRobots: ['Die robots.txt verbietet das Lesen.', 'The robots.txt forbids reading it.'],
  whyDenied: ['Die Seite hat den Abruf abgelehnt.', 'The page refused the request.'],
  whyOther: ['Die Seite war nicht lesbar.', 'The page was not readable.'],
  distance: ['Abstand zu den Treffern', 'Distance to the results'],
  middle: ['Mitte {median}, von {lowest} bis {highest}', 'Middle {median}, from {lowest} to {highest}'],
  how: [
    'Punkt: eigene Seite. Strich: Mitte der Treffer. Balken: kleinster bis größter Wert.',
    'Dot: your page. Line: middle of the results. Bar: smallest to largest value.',
  ],
  distanceAlone: ['Werte der Treffer', 'Values of the results'],
  howAlone: [
    'Strich und Zahl: Mitte der Treffer. Balken: kleinster bis größter Wert.',
    'Line and number: middle of the results. Bar: smallest to largest value.',
  ],
  sameKind: [
    'Es zählen nur Seiten derselben Art wie die eigene.',
    'Only pages of the same kind as your page count.',
  ],
  kindUnknown: [
    'Es zählen alle Seiten, weil die Art der eigenen nicht eindeutig ist.',
    'All pages count, because the kind of your page is not clear.',
  ],
  fewOfKind: [
    'Es zählen alle Seiten, weil weniger als drei von der Art der eigenen sind.',
    'All pages count, because fewer than three are of the kind of your page.',
  ],
  words: ['Wörter', 'Words'],
  headings: ['Überschriften', 'Headings'],
  internalLinks: ['Interne Links', 'Internal links'],
  externalLinks: ['Externe Links', 'External links'],
  authority: ['Autorität, 0 bis 100', 'Authority, 0 to 100'],
  authorityShort: ['Autorität', 'Authority'],
  topics: ['Was auf der eigenen Seite fehlt', 'What your page is missing'],
  topicsText: [
    'Diese Wörter nutzt mindestens die Hälfte der verglichenen Seiten. Prüfe zuerst, welche Themen dahinter zur Seite passen. Mehr Text allein bringt keinen besseren Platz.',
    'At least half of the compared pages use these words. First check which topics behind them fit your page. More text alone brings no better position.',
  ],
  topicsAlone: ['Was die Treffer gemeinsam haben', 'What the results share'],
  topicsAll: [
    'Diese Wörter nutzt mindestens die Hälfte der verglichenen Seiten. Sie zeigen, welche Themen eine neue Seite behandeln sollte.',
    'At least half of the compared pages use these words. They show which topics a new page should cover.',
  ],
  noTopicsAlone: ['Die Treffer haben kein Thema gemeinsam.', 'The results share no topic.'],
  topicPages: ['{pages} von {all}', '{pages} of {all}'],
  noTopics: [
    'Kein Thema, das die Treffer gemeinsam haben, fehlt auf der eigenen Seite.',
    'Your page misses no topic that the results share.',
  ],
  pages: ['Alle Seiten', 'All pages'],
  page: ['Seite', 'Page'],
  ownPage: ['Eigene Seite', 'Your page'],
  outlines: ['Gliederungen zeigen', 'Show the outlines'],
  outline: ['Gliederungen', 'Outlines'],
  headingCount: [
    '{count, plural, =0 {Keine Überschriften} one {# Überschrift} other {# Überschriften}}',
    '{count, plural, =0 {No headings} one {# heading} other {# headings}}',
  ],
  again: ['Neu vergleichen', 'Compare again'],
  compare: ['Mit eigener Seite vergleichen', 'Compare with your page'],
  compareHow: [
    'Die eigene Website steht nicht unter diesen Treffern. Nenne im Gespräch eine eigene Seite, dann lässt sie sich vergleichen.',
    'Your website is not among these results. Name one of your pages in the chat to compare it.',
  ],
  taskGoal: ['{page} für „{phrase}“ ergänzen', 'Extend {page} for “{phrase}”'],
  taskWhy: [
    'Im Vergleich mit {compared} Treffern fehlen {count} Wörter, die mindestens die Hälfte davon nutzt. Der Vergleich nennt sie zusammen mit den Gliederungen.',
    'Compared with {compared} results, {count} words are missing that at least half of them use. The comparison names them together with the outlines.',
  ],
  results: ['Treffer', 'Results'],
  checked: ['Geprüfte Treffer', 'Checked results'],
  noResults: ['Zu dieser Suche ist kein Treffer gespeichert.', 'No result of this search is saved.'],
  measured: ['Gemessen', 'Measured'],
  also: ['Außerdem auf der Seite', 'Also on the page'],
  questions: ['Häufige Fragen', 'Common questions'],
  related: ['Ähnliche Suchen', 'Related searches'],
  all: ['Alle {count} zeigen', 'Show all {count}'],
  changes: ['Was sich geändert hat', 'What changed'],
  between: ['{from} gegen {to}', '{from} against {to}'],
  noChanges: [
    'Dafür braucht es zwei gespeicherte Messungen, die sich unterscheiden.',
    'This needs two saved measurements that differ.',
  ],
  before: ['Vorher', 'Before'],
  now: ['Jetzt', 'Now'],
  entered: ['neu', 'new'],
  left: ['nicht mehr dabei', 'gone'],
  history: ['Verlauf', 'History'],
  stability: ['Beständigkeit, 0 bis 100', 'Stability, 0 to 100'],
  steady: [
    'Die ersten zehn bleiben fast immer gleich. Ein neuer Platz braucht hier eine deutlich bessere Seite.',
    'The first ten hardly ever change. A new position needs a clearly better page here.',
  ],
  mixed: [
    'Ein Teil der ersten zehn wechselt. Mit einer guten Seite ist ein Platz erreichbar.',
    'Some of the first ten change. A good page can get a position.',
  ],
  moving: [
    'Die ersten zehn wechseln oft. Eine passende Seite kommt hier schnell hinein und auch wieder heraus.',
    'The first ten change often. A fitting page gets in quickly here and out again too.',
  ],
  ownCourse: ['Eigene Position', 'Your position'],
  notFound: [
    'Die eigene Website stand in diesem Zeitraum nie unter den Treffern.',
    'Your website was never among the results in this period.',
  ],
  hosts: ['Am häufigsten unter den ersten zehn', 'Most often among the first ten'],
  domain: ['Domain', 'Domain'],
  seen: ['Dabei', 'Seen'],
  best: ['Bester Platz', 'Best position'],
  strongest: ['Stärkste Domains', 'Strongest domains'],
  strongestText: [
    'Aus {count, plural, one {# Keyword} other {# Keywords}} mit gespeicherter Ergebnisseite.',
    'From {count, plural, one {# keyword} other {# keywords}} with a saved result page.',
  ],
  keywords: ['Keywords', 'Keywords'],
  average: ['Mittlere Position', 'Average position'],
  clicks: ['Besuche im Monat, geschätzt', 'Visits per month, estimated'],
  saved: ['Gespeicherte Ergebnisseiten', 'Saved result pages'],
  search: ['Suche', 'Search'],
  volume: ['Volumen', 'Volume'],
  nothing: ['Dazu ist noch nichts gespeichert.', 'Nothing is saved for this yet.'],
  runs: ['läuft', 'running'],
  desktop: ['Computer', 'Desktop'],
  mobile: ['Mobil', 'Mobile'],
} as const satisfies Words
// What a result page holds besides its results, in the words of the app. Rare parts without a
// name there show the name of the provider. tests/fast/displays.test.ts compares both.
const typeNames = {
  ai_overview: 'rkSerpAi',
  featured_snippet: 'rkSerpSnippet',
  local_pack: 'rkSerpLocal',
  map: 'rkSerpMap',
  people_also_ask: 'rkSerpQuestions',
  images: 'rkSerpImages',
  video: 'rkSerpVideo',
  short_videos: 'rkSerpShortVideo',
  paid: 'rkSerpAds',
  sitelinks: 'rkSerpSitelinks',
  faq: 'rkSerpFaq',
  shopping: 'rkSerpShopping',
  popular_products: 'rkSerpProducts',
  top_stories: 'rkSerpNews',
  knowledge_graph: 'rkSerpKnowledge',
  twitter: 'rkSerpX',
  related_searches: 'rkSerpRelated',
  discussions_and_forums: 'rkSerpForums',
  carousel: 'rkSerpCarousel',
  answer_box: 'rkSerpAnswer',
  google_reviews: 'rkSerpReviews',
  perspectives: 'rkSerpPerspectives',
} as const satisfies Partial<Record<SerpType, Label>>
type TypeName = (typeof typeNames)[keyof typeof typeNames]
type V = View<keyof typeof words | TypeName>

// The parts of the answers this display reads (contracts agent/serp-benchmarks, serp-lookups
// and research).
type Place = { market: string; device: string; location: string | null }
type Row = Place & {
  benchmarkId: string
  state: 'running' | 'complete' | 'stopped'
  phrase: string
  lookupId: string | null
  keywordId: string | null
  url: string | null
  position: number | null
  done: number
  total: number
}
type Measure = 'words' | 'headings' | 'internalLinks' | 'externalLinks' | 'authority'
type Page = Record<Measure, number | null> & {
  position: number | null
  url: string | null
  host: string
  state: 'waiting' | 'read' | 'unreachable'
  reason: string | null
  title: string | null
  outline?: { level: number; text: string }[]
}
type Benchmark = Row & {
  own: Page | null
  pages: Page[]
  compared: number
  measures: ({ measure: Measure } & Record<
    'own' | 'median' | 'lowest' | 'highest' | 'gap',
    number | null
  >)[]
  topics: { word: string; pages: number }[]
  basis?: 'same_kind' | 'all'
  basisReason?: 'kind_unknown' | 'too_few' | null
}
type Results = Partial<Place> & {
  lookupId?: string
  keywordId: string | null
  phrase: string
  measuredAt: string | null
  position: number | null
  url: string | null
  depth: number | null
  types: string[]
  results: { position: number; url: string | null; host: string; title: string | null; own: boolean }[]
  questions: string[]
  related: string[]
  days?: string[]
}
type Changes = {
  keywordId: string
  phrase: string
  measuredAt: string | null
  previousAt: string | null
  items: {
    url: string | null
    host: string
    own: boolean
    position: number | null
    previous: number | null
  }[]
}
type History = {
  phrase: string
  stability: number | null
  hosts: { host: string; own: boolean; pages: number; best: number; position: number | null }[]
  items: {
    measuredAt: string
    position: number | null
    depth: number
    entered: string[]
    left: string[]
  }[]
}
type Rivals = {
  withPage: number
  items: {
    host: string
    own: boolean
    keywords: number
    top3: number
    averagePosition: number
    estimatedVisits: number | null
  }[]
}
type Saved = Partial<Place> & {
  lookupId?: string
  keywordId: string | null
  phrase: string
  volume?: number | null
  measuredAt: string
  position: number | null
  url: string | null
  depth: number
  types: string[]
}

const read = 'serp_get'
const start = 'serp_benchmark'
const placeOf = (view: V, { market, device, location }: Partial<Place>) =>
  market === undefined
    ? []
    : [
        location?.replaceAll(',', ', ') ?? displayName(view.locale, 'region', market.toUpperCase()),
        view.t(device === 'mobile' ? 'mobile' : 'desktop'),
      ]
const typesOf = ({ t }: V, types: string[]) =>
  types.map((type) => {
    const name = Object.entries(typeNames).find(([known]) => known === type)?.[1]
    return name ? t(name) : plainName(type)
  })
// Unknown and not among the checked results are two things.
const own = (view: V, { position, depth }: { position: number | null; depth: number | null }) =>
  placeText(view, position ?? (depth ? `>${depth}` : null))
const whyUnread = ({ t }: V, reason: string | null) =>
  t(
    reason === 'robots'
      ? 'whyRobots'
      : reason === 'denied' || reason === 'status'
        ? 'whyDenied'
        : 'whyOther',
  )
const named = (
  view: V,
  { host, url, own }: Pick<Results['results'][number], 'host' | 'url' | 'own'>,
) => [own ? toned('good', view.t('ownPage')) : host, url && h('span', { class: 'sub' }, pathOf(url))]

// ------------------------------------------------- the own page against the first ten

function running(view: V, answer: Answer<Row>, go: Go): Paint {
  const { t, f, can } = view
  const { benchmarkId, state, phrase, url, done, total } = answer.data
  const look = () => go(read, { view: 'benchmark', benchmarkId }, 'swap')
  return () =>
    card(
      view,
      {
        ...{ title: phrase, about: [t('compared'), url && pathOf(url)] },
        actions: [
          can(read) &&
            button(t(state === 'running' ? 'look' : 'showIt'), look, { kind: 'primary', key: 'look' }),
        ],
      },
      state === 'running' && notice(t('reading', { done, total })),
      meter(
        t('readPages'),
        t('topicPages', { pages: f.number(done), all: f.number(total) }),
        total && done / total,
      ),
    )
}
// Links to others are no aim of their own. Everything else is short of the results or not.
const toneOf = ({ measure, median, gap }: Benchmark['measures'][number]): Tone =>
  measure === 'externalLinks' || gap === null || median === null
    ? 'plain'
    : gap === 0
      ? 'good'
      : gap * 2 >= median
        ? 'bad'
        : 'warn'
// Without an own page the middle of the results is the value.
function ranges(view: V, list: Benchmark['measures'], alone: boolean) {
  const { t, f } = view
  return h(
    'dl',
    { class: 'bars ranges' },
    list
      .filter(({ median, own }) => median !== null || own !== null)
      .map((entry) => {
        const { measure, own: mine, median, lowest, highest } = entry
        const whole = Math.max(highest ?? 0, mine ?? 0) || 1
        const at = (value: number) => `${(value / whole) * 100}%`
        return h(
          'div',
          null,
          h('dt', null, t(measure)),
          h(
            'dd',
            null,
            h(
              'span',
              { class: 'track' },
              lowest !== null &&
                highest !== null &&
                h('i', { style: { left: at(lowest), width: at(highest - lowest) } }),
              median !== null && h('i', { class: 'middle', style: { left: at(median) } }),
              mine !== null && h('i', { class: 'own', style: { left: at(mine) } }),
            ),
            h(
              'b',
              null,
              alone
                ? known(view, median, f.compact)
                : toned(toneOf(entry), known(view, mine, f.compact)),
            ),
          ),
          median !== null &&
            h(
              'dd',
              { class: 'more' },
              t('middle', {
                median: f.compact(median),
                ...{ lowest: f.compact(lowest ?? median), highest: f.compact(highest ?? median) },
              }),
            ),
        )
      }),
  )
}
// Which pages the middle comes from.
const countedOf = ({ basis, basisReason }: Benchmark) =>
  basis === 'same_kind'
    ? 'sameKind'
    : basisReason && (basisReason === 'too_few' ? 'fewOfKind' : 'kindUnknown')
function benchmark(view: V, answer: Answer<Benchmark>, go: Go): Paint {
  const { t, f, can, draw } = view
  const { data } = answer
  const { benchmarkId, state, phrase, lookupId, keywordId, url, own: mine, pages, topics } = data
  const { compared, done, total } = data
  const counted = countedOf(data)
  const tasks = taskMaker(view)
  const all = [...(mine ? [mine] : []), ...pages]
  const open = new Set<Page>()
  const readable = all.filter(({ state }) => state === 'read')
  const outlines = all.some(({ outline }) => outline)
  const source = lookupId ? { lookupId } : { keywordId }
  const has = (measure: Measure) => all.some((page) => page[measure] !== null)
  const amount = (measure: Measure, title: Child, from?: 'medium' | 'wide'): Column<Page> => ({
    ...{ key: measure, title, number: true, ...(from && { from }) },
    cell: (page) => known(view, page[measure], f.compact),
  })
  const columns: Column<Page>[] = [
    {
      ...{ key: 'page', title: t('page') },
      cell: (page) => [
        page === mine ? toned('good', t('ownPage')) : page.host,
        h(
          'span',
          { class: 'sub' },
          page.state === 'unreachable'
            ? whyUnread(view, page.reason)
            : (page.title ?? (page.url && pathOf(page.url))),
        ),
      ],
    },
    {
      ...{ key: 'position', title: t('position'), number: true },
      cell: ({ position }) => known(view, position, f.number),
    },
    amount('words', t('words')),
    amount('headings', t('headings'), 'medium'),
    amount('internalLinks', t('internalLinks'), 'wide'),
    amount('externalLinks', t('externalLinks'), 'wide'),
    ...(has('authority') ? [amount('authority', t('authorityShort'), 'medium')] : []),
  ]
  const outlined = (page: Page) => {
    const { outline = [], host } = page
    const press = () => {
      if (!open.delete(page)) open.add(page)
      draw()
    }
    return fold(
      {
        ...{ key: page === mine ? 'own' : `${page.position}-${host}`, open: open.has(page) },
        title: page === mine ? t('ownPage') : host,
        note: t('headingCount', { count: page.headings ?? 0 }),
        ...(outline.length > 0 && { press }),
      },
      () =>
        h(
          'ul',
          { class: 'outline' },
          outline.map(({ level, text }) =>
            h('li', { style: { '--level': String(Math.max(0, level - 1)) } }, text),
          ),
        ),
    )
  }
  return () =>
    card(
      view,
      {
        ...{ title: phrase, answer },
        about: [t('compared'), url && pathOf(url), ...placeOf(view, data)],
        actions: [
          url &&
            topics.length > 0 &&
            tasks.offer(
              'pages',
              {
                goal: t('taskGoal', { page: pathOf(url), phrase }),
                rationale: t('taskWhy', {
                  compared: f.number(compared),
                  count: f.number(topics.length),
                }),
                ...{ subject: `benchmark:${benchmarkId}`, pages: [url] },
              },
              'primary',
            ),
          (lookupId ?? keywordId) &&
            can(start) &&
            button(
              t('again'),
              () => go(start, { ...source, ...(url && { url }), fresh: true }, 'swap'),
              {
                key: 'again',
              },
            ),
        ],
      },
      state === 'stopped' && notice(t('stopped', { done, total }), 'warn'),
      mine?.state === 'unreachable' &&
        notice(t('ownUnread', { reason: whyUnread(view, mine.reason) }), 'bad'),
      compared === 0
        ? notice(t('noneRead'), 'warn')
        : [
            section(
              t(mine ? 'distance' : 'distanceAlone'),
              ranges(view, data.measures, !mine),
              h('p', { class: 'sub' }, t(mine ? 'how' : 'howAlone'), counted && ' ' + t(counted)),
            ),
            mine?.state !== 'unreachable' &&
              section(
                t(mine ? 'topics' : 'topicsAlone'),
                h(
                  'p',
                  { class: 'sub' },
                  mine
                    ? t(topics.length ? 'topicsText' : 'noTopics')
                    : t(topics.length ? 'topicsAll' : 'noTopicsAlone'),
                ),
                topics.length > 0 &&
                  h(
                    'ul',
                    { class: 'sums boxes' },
                    topics.map(({ word, pages }) =>
                      h(
                        'li',
                        null,
                        h('b', null, word),
                        h('span', { class: 'faint' }, t('topicPages', { pages, all: compared })),
                      ),
                    ),
                  ),
              ),
          ],
      section(
        t('pages'),
        table(columns, all, { label: t('pages') }),
        !outlines &&
          readable.length > 0 &&
          can(read) &&
          button(
            t('outlines'),
            () => go(read, { view: 'benchmark', benchmarkId, outline: true }, 'swap'),
            { kind: 'link', key: 'outlines' },
          ),
      ),
      outlines && section(t('outline'), h('div', { class: 'folds' }, readable.map(outlined))),
    )
}

// ----------------------------------------------------------------- one result page

const shownResults = 10
function results(view: V, answer: Answer<Results>, go: Go): Paint {
  const { t, f, can, draw, input } = view
  const { data } = answer
  const { phrase, measuredAt, lookupId, keywordId, depth, types, questions, related, days = [] } = data
  let every = false
  const list = data.results
  const place = [...placeOf(view, data), measuredAt && f.day(measuredAt)]
  const comparable = list.length > 0 && can(start)
  const points = (texts: string[]) =>
    h(
      'ul',
      { class: 'points' },
      texts.map((text) => h('li', null, text)),
    )
  return () =>
    card(
      view,
      {
        ...{ title: phrase, about: place, answer },
        actions: [
          comparable &&
            data.url !== null &&
            button(t('compare'), () => go(start, lookupId ? { lookupId } : { keywordId }), {
              ...{ kind: 'primary', key: 'compare' },
            }),
          keywordId &&
            can(read) &&
            button(t('changes'), () => go(read, { view: 'changes', keywordId }), { key: 'changes' }),
        ],
      },
      days.length > 1 &&
        choice(
          t('measured'),
          days.slice(0, 5).map((day) => ({ value: day, text: f.dayMonth(day) })),
          typeof input.day === 'string' ? input.day : days[0],
          (day) => go(read, { ...input, view: 'page', day }, 'swap'),
        ),
      list.length === 0
        ? notice(t('noResults'))
        : [
            figures([
              { label: t('position'), value: own(view, data) },
              { label: t('checked'), value: known(view, depth, f.number) },
            ]),
            section(
              t('results'),
              h(
                'ol',
                { class: 'results' },
                list
                  .slice(0, every ? undefined : shownResults)
                  .map(({ position, title, ...rest }) =>
                    h(
                      'li',
                      null,
                      h('span', { class: 'faint' }, `${position}.`),
                      h(
                        'div',
                        null,
                        h('b', null, title ?? rest.host),
                        h(
                          'span',
                          { class: 'sub' },
                          rest.own && [toned('good', t('ownPage')), ' · '],
                          rest.host,
                          rest.url && pathOf(rest.url),
                        ),
                      ),
                    ),
                  ),
              ),
              list.length > shownResults &&
                !every &&
                button(
                  t('all', { count: list.length }),
                  () => {
                    every = true
                    draw()
                  },
                  { kind: 'link', key: 'every' },
                ),
            ),
            comparable && data.url === null && notice(t('compareHow')),
          ],
      types.length > 0 && section(t('also'), h('p', null, typesOf(view, types).join(' · '))),
      questions.length > 0 && section(t('questions'), points(questions)),
      related.length > 0 && section(t('related'), points(related)),
    )
}
function changes(view: V, answer: Answer<Changes>, go: Go): Paint {
  const { t, f, can } = view
  const { phrase, keywordId, measuredAt, previousAt } = answer.data
  const list = listing<Changes['items'][number]>(view, answer)
  const columns: Column<Changes['items'][number]>[] = [
    { key: 'page', title: t('page'), cell: (row) => named(view, row) },
    {
      ...{ key: 'before', title: t('before'), number: true },
      cell: ({ previous }) =>
        previous === null ? h('span', { class: 'sub' }, t('entered')) : f.number(previous),
    },
    {
      ...{ key: 'now', title: t('now'), number: true },
      cell: ({ position, previous }) =>
        position === null ? h('span', { class: 'sub' }, t('left')) : placeText(view, position, previous),
    },
  ]
  return () =>
    card(
      view,
      {
        ...{ title: t('changes'), answer: list.answer },
        about: [
          phrase,
          measuredAt && previousAt && t('between', { from: f.day(previousAt), to: f.day(measuredAt) }),
        ],
        actions: [
          can(read) &&
            button(t('history'), () => go(read, { view: 'history', keywordId }), { key: 'history' }),
        ],
      },
      list.failure,
      list.rows.length === 0
        ? notice(t('noChanges'))
        : table(columns, list.rows, { label: t('changes') }),
      list.more(),
    )
}
function history(view: V, answer: Answer<History>, go: Go): Paint {
  const { t, f } = view
  const { phrase, stability, hosts, items } = answer.data
  const course = [...items].reverse()
  const columns: Column<History['hosts'][number]>[] = [
    { key: 'host', title: t('domain'), cell: ({ host, own }) => (own ? toned('good', host) : host) },
    {
      ...{ key: 'seen', title: t('seen'), number: true },
      cell: ({ pages }) => t('topicPages', { pages, all: items.length }),
    },
    { key: 'best', title: t('best'), number: true, from: 'medium', cell: ({ best }) => f.number(best) },
    {
      ...{ key: 'now', title: t('now'), number: true },
      cell: ({ position }) => placeText(view, position),
    },
  ]
  return () =>
    card(
      view,
      { title: t('history'), about: [phrase, answer.period && f.span(answer.period)], answer },
      periodChoice(view, go),
      items.length === 0
        ? notice(t('nothing'))
        : [
            stability !== null && [
              figures([{ label: t('stability'), value: f.number(stability) }]),
              h('p', null, t(stability >= 70 ? 'steady' : stability >= 40 ? 'mixed' : 'moving')),
            ],
            section(
              t('ownCourse'),
              course.some(({ position }) => position !== null)
                ? lines(view, {
                    label: t('ownCourse'),
                    points: course.map(({ measuredAt }) => f.day(measuredAt)),
                    series: [
                      {
                        ...{ name: t('position'), color: 'var(--viz-self)' },
                        values: course.map(({ position }) => position),
                      },
                    ],
                    ...{ format: f.number, reversed: true, from: 1, to: 10 },
                  })
                : h('p', { class: 'sub' }, t('notFound')),
            ),
            hosts.length > 0 && section(t('hosts'), table(columns, hosts, { label: t('hosts') })),
          ],
    )
}
function rivals(view: V, answer: Answer<Rivals>): Paint {
  const { t, f } = view
  const list = listing<Rivals['items'][number]>(view, answer)
  const columns: Column<Rivals['items'][number]>[] = [
    { key: 'host', title: t('domain'), cell: ({ host, own }) => (own ? toned('good', host) : host) },
    {
      ...{ key: 'keywords', title: t('keywords'), number: true },
      cell: ({ keywords }) => f.compact(keywords),
    },
    {
      key: 'top3',
      title: t('bandTop3'),
      number: true,
      from: 'medium',
      cell: ({ top3 }) => f.compact(top3),
    },
    {
      ...{ key: 'average', title: t('average'), number: true },
      cell: ({ averagePosition }) => f.number(averagePosition),
    },
    {
      ...{ key: 'clicks', title: t('clicks'), number: true, from: 'wide' },
      cell: ({ estimatedVisits }) => known(view, estimatedVisits, f.compact),
    },
  ]
  return () =>
    card(
      view,
      {
        ...{ title: t('strongest'), answer: list.answer },
        about: t('strongestText', { count: answer.data.withPage }),
      },
      list.failure,
      list.rows.length === 0
        ? notice(t('nothing'))
        : table(columns, list.rows, { label: t('strongest') }),
      list.more(),
    )
}

// ----------------------------------------------------------------------------- lists

// Rows of saved result pages and comparisons. Pressing one shows it.
function saved<T extends Saved | Row>(
  view: V,
  answer: Answer<{ items: T[] }>,
  title: string,
  open: (row: T) => () => unknown,
  more: Column<T>[],
): Paint {
  const { t, can } = view
  const list = listing<T>(view, answer)
  const columns: Column<T>[] = [
    {
      ...{ key: 'phrase', title: t('search') },
      cell: (row) => {
        const about = [...placeOf(view, row), row.url && pathOf(row.url)].filter(Boolean)
        return [
          can(read)
            ? button(row.phrase, open(row), { kind: 'link', key: 'open-' + idOf(row) })
            : row.phrase,
          about.length > 0 && h('span', { class: 'sub' }, about.join(' · ')),
        ]
      },
    },
    ...more,
  ]
  return () =>
    card(
      view,
      { title, about: answer.site?.domain, answer: list.answer },
      list.failure,
      list.rows.length === 0 ? notice(t('nothing')) : table(columns, list.rows, { label: title }),
      list.more(),
    )
}
const idOf = (row: Saved | Row) =>
  'benchmarkId' in row ? row.benchmarkId : (row.lookupId ?? row.keywordId ?? row.phrase)
function pagesView(view: V, answer: Answer<{ items: Saved[] }>, go: Go) {
  const { t, f } = view
  const volumes = answer.data.items.some(({ volume }) => volume !== undefined)
  return saved(
    ...([view, answer, t('saved')] as const),
    ({ lookupId, keywordId }) =>
      () =>
        go(read, lookupId ? { view: 'lookup', lookupId } : { view: 'page', keywordId }),
    [
      { key: 'position', title: t('position'), number: true, cell: (row) => own(view, row) },
      ...(volumes
        ? [
            {
              ...({ key: 'volume', title: t('volume'), number: true, from: 'medium' } as const),
              cell: ({ volume }: Saved) => known(view, volume, f.compact),
            },
          ]
        : []),
      {
        ...{ key: 'measured', title: t('measured'), number: true, from: 'medium' },
        cell: ({ measuredAt }) => f.day(measuredAt),
      },
    ],
  )
}
const comparisons = (view: V, answer: Answer<{ items: Row[] }>, go: Go) =>
  saved(
    ...([view, answer, view.t('comparisons')] as const),
    ({ benchmarkId }) =>
      () =>
        go(read, { view: 'benchmark', benchmarkId }),
    [
      {
        ...{ key: 'position', title: view.t('position'), number: true },
        cell: ({ position }) => known(view, position, view.f.number),
      },
      {
        ...{ key: 'read', title: view.t('readPages'), number: true },
        cell: ({ state, done, total }) =>
          state === 'running' ? view.t('runs') : view.t('topicPages', { pages: done, all: total }),
      },
    ],
  )

export default /* @__PURE__ */ display({
  shows: [read, start],
  calls: [read, start, taskTool],
  words,
  catalog: Object.values(typeNames),
  show: (first, base) =>
    walk(first, base, (answer, view, go) => {
      const { data } = answer
      if ('benchmarkId' in data) {
        // An older comparison answers at once, and its figures follow.
        const whole = 'measures' in data && data.state !== 'running'
        return whole ? benchmark(view, typed(answer), go) : running(view, typed(answer), go)
      }
      if ('results' in data) return results(view, typed(answer), go)
      const { view: name } = view.input
      if (name === 'changes') return changes(view, typed(answer), go)
      if (name === 'history') return history(view, typed(answer), go)
      if (name === 'competitors') return rivals(view, typed(answer))
      if (name === 'benchmarks') return comparisons(view, typed(answer), go)
      if (name === 'pages' || name === 'lookups') return pagesView(view, typed(answer), go)
      return () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t }) => {
  const data = typed<Benchmark | Results | History>(answer).data
  const title = t('serp')
  const label = t('domain')
  if ('pages' in data)
    return {
      title,
      label,
      metric: t('words'),
      rows: data.pages.map((row) => [row.host, row.words]),
    }
  return {
    title,
    label,
    metric: t('position'),
    rank: true,
    rows: ('hosts' in data ? data.hosts : (data.results ?? [])).map((row) => [row.host, row.position]),
  }
}
