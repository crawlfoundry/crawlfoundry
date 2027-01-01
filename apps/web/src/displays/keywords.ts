import type { Compact } from '../display/compact.ts'
import type {
  Chances,
  Compared,
  Groups,
  KeywordItem,
  KeywordSummary,
  ListRow,
  Matrix,
  Opportunities,
  Overlaps,
  Spread,
  Stage,
} from '@crawlfoundry/contracts/agent/keywords'
import type { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { z } from 'zod'
import { bars, columns, shade } from '../display/charts.ts'
import { h, run, type Child } from '../display/dom.ts'
import { plainName } from '../display/names.ts'
import {
  across,
  button,
  card,
  figures,
  known,
  none,
  notice,
  pathOf,
  plainCard,
  refused,
  section,
  table,
  toned,
  type Column,
  type Tone,
} from '../display/parts.ts'
import { purchaseCard, purchaseWords } from '../display/purchase.ts'
import { detailedListing, listing, sorter } from '../display/walk.ts'
import { placeText, rankWords, type Place } from '../display/ranks.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import type { Words } from '../display/words.ts'

const words = {
  ...purchaseWords,
  ...rankWords,
  found: [
    '{count, plural, =0 {Keine Keywords} one {# Keyword} other {# Keywords}}',
    '{count, plural, =0 {No keywords} one {# keyword} other {# keywords}}',
  ],
  shownOf: ['{shown, number} gezeigt', '{shown, number} shown'],
  nothing: ['Zu dieser Auswahl gibt es keine Keywords.', 'No keywords match this selection.'],
  keyword: ['Keyword', 'Keyword'],
  difficulty: ['Schwierigkeit', 'Difficulty'],
  price: ['Klickpreis', 'Click price'],
  status: ['Status', 'Status'],
  all: ['Alle gezeigten auswählen', 'Select all shown'],
  select: ['{phrase} auswählen', 'Select {phrase}'],
  chosen: [
    '{count, plural, one {# Keyword ausgewählt} other {# Keywords ausgewählt}}',
    '{count, plural, one {# keyword selected} other {# keywords selected}}',
  ],
  setStatus: ['Status setzen', 'Set status'],
  toList: ['In Liste legen', 'Add to list'],
  remove: ['Löschen', 'Delete'],
  clear: ['Auswahl aufheben', 'Clear selection'],
  listName: ['Name einer neuen Liste', 'Name of a new list'],
  create: ['Anlegen', 'Create'],
  statusSet: [
    '{count, plural, one {# Keyword steht} other {# Keywords stehen}} jetzt auf „{name}“.',
    '{count, plural, one {# keyword is} other {# keywords are}} now set to “{name}”.',
  ],
  listed: [
    '{count, plural, one {# Keyword liegt} other {# Keywords liegen}} jetzt in „{name}“.',
    '{count, plural, one {# keyword is} other {# keywords are}} now in “{name}”.',
  ],
  removeAsk: [
    '{count, plural, one {# Keyword mit seinem Verlauf} other {# Keywords mit ihrem Verlauf}} löschen?',
    'Delete {count, plural, one {# keyword with its history} other {# keywords with their history}}?',
  ],
  removeNow: ['Ja, löschen', 'Yes, delete'],
  keep: ['Behalten', 'Keep'],
  removed: [
    '{count, plural, one {# Keyword liegt} other {# Keywords liegen}} im Papierkorb und lassen sich dort wiederherstellen.',
    '{count, plural, one {# keyword is} other {# keywords are}} in the trash and can be restored there.',
  ],
  volumeSum: ['Suchvolumen im Monat', 'Searches per month'],
  difficultyMean: ['Mittlere Schwierigkeit', 'Average difficulty'],
  top3: ['Unter den ersten 3', 'In the top 3'],
  top10: ['Unter den ersten 10', 'In the top 10'],
  moves: ['Gestiegen und gefallen', 'Up and down'],
  tracked: ['Beobachtet', 'Tracked'],
  demand: ['Nachfrage je Monat', 'Demand per month'],
  demandChange: ['Zum Vormonat {change} %', '{change}% against the month before'],
  byStatus: ['Nach Status', 'By status'],
  byIntent: ['Nach Intention', 'By intent'],
  spreadOf: ['Verteilung: {field}', 'Distribution: {field}'],
  from: ['ab {value}', 'from {value}'],
  unknownCount: ['Ohne Wert: {count, number}', 'Without a value: {count, number}'],
  topics: ['Themen', 'Topics'],
  topic: ['Thema', 'Topic'],
  noTopic: ['Ohne Thema', 'No topic'],
  total: ['Gesamt', 'Total'],
  topicsShown: ['Die größten {count, number} Themen', 'The largest {count, number} topics'],
  potential: ['Potenzial', 'Potential'],
  quick: ['Schnell erreichbar', 'Quick wins'],
  quickText: ['viel gesucht, wenig schwierig', 'many searches, little difficulty'],
  big: ['Große Ziele', 'Big goals'],
  bigText: ['viel gesucht, schwierig', 'many searches, hard'],
  niche: ['Nischen', 'Niches'],
  nicheText: ['wenig gesucht, wenig schwierig', 'few searches, little difficulty'],
  hold: ['Zurückstellen', 'Hold back'],
  holdText: ['wenig gesucht, schwierig', 'few searches, hard'],
  borders: [
    'Getrennt bei {volume, number} Suchen im Monat und Schwierigkeit {difficulty, number}.',
    'Split at {volume, number} searches per month and difficulty {difficulty, number}.',
  ],
  compare: ['Vergleich der Positionen', 'Comparison of positions'],
  fieldCompetition: ['Wettbewerb', 'Competition'],
  fieldAiRequests: ['KI-Anfragen', 'AI requests'],
  fieldMomentum: ['Trend', 'Trend'],
  fieldLocal: ['Lokales Suchvolumen', 'Local searches'],
  worth: ['Lohnende Keywords', 'Keywords worth work'],
  score: ['Chance', 'Chance'],
  next: ['Nächster Schritt', 'Next step'],
  near_top: ['Knapp dahinter', 'Just behind'],
  easy: ['Leicht erreichbar', 'Easy to reach'],
  falling: ['Gefallen', 'Fallen'],
  rising_demand: ['Mehr gesucht', 'Searched more'],
  wrong_page: ['Falsche Seite', 'Wrong page'],
  no_page: ['Noch keine Seite', 'No page yet'],
  load_metrics: ['Kennzahlen holen', 'Get figures'],
  create_content: ['Seite anlegen', 'Create a page'],
  plan_content: ['Inhalt planen', 'Plan content'],
  optimize_page: ['Seite verbessern', 'Improve the page'],
  defend: ['Platz halten', 'Keep the place'],
  monitor: ['Beobachten', 'Keep an eye on it'],
  overlaps: ['Eigene Seiten im Wettbewerb', 'Own pages that compete'],
  noOverlap: ['Hier konkurrieren keine eigenen Seiten.', 'No own pages compete here.'],
  checked: [
    '{count, plural, one {# Keyword verglichen} other {# Keywords verglichen}}',
    '{count, plural, one {# keyword compared} other {# keywords compared}}',
  ],
  pages: ['Seiten und Plätze', 'Pages and places'],
  shared: [
    '{count, plural, one {# gleicher Treffer} other {# gleiche Treffer}} unter den ersten 10',
    '{count, plural, one {# shared result} other {# shared results}} in the top 10',
  ],
  groups: ['Gruppen im Vergleich', 'Groups compared'],
  group: ['Gruppe', 'Group'],
  noGroup: ['Ohne Zuordnung', 'Not assigned'],
  count: ['Keywords', 'Keywords'],
  best: ['Bestes Keyword', 'Best keyword'],
  byPlace: ['Nach Position', 'By position'],
  open: ['Noch offen', 'Still open'],
  withoutVolume: ['Ohne Suchvolumen', 'Without search volume'],
  outdated: ['Kennzahlen älter als ein halbes Jahr', 'Figures older than half a year'],
  withoutPosition: ['Ohne Position', 'Without a position'],
  withoutTopic: ['Ohne Thema', 'Without a topic'],
  withoutTargetPage: ['Ohne geplante Seite', 'Without a planned page'],
} as const satisfies Words
const catalog = [
  'klVolume',
  'klIntent',
  'klIntentUnknown',
  'kwIntentCommercial',
  'kwIntentInformational',
  'kwIntentNavigational',
  'kwIntentTransactional',
  'klStageBacklog',
  'klStageResearched',
  'klStageInProgress',
  'klStagePublished',
  'klStageArchived',
  // The only thing sold here.
  'vaItem_keyword_metrics',
] as const
type Word = keyof typeof words | (typeof catalog)[number]
type V = View<Word>
type Chance = z.infer<typeof Chances>['items'][number]
type Row = Partial<KeywordItem> & Partial<Pick<Chance, 'score' | 'next' | 'reasons'>> & { id: string }
type Rows = { items: Row[]; reasons?: z.infer<typeof Chances>['reasons'] }

const stageNames: Record<string, Word> = {
  backlog: 'klStageBacklog',
  researched: 'klStageResearched',
  in_progress: 'klStageInProgress',
  published: 'klStagePublished',
  archived: 'klStageArchived',
}
const columnNames: Record<string, Word> = {
  ...stageNames,
  commercial: 'kwIntentCommercial',
  informational: 'kwIntentInformational',
  navigational: 'kwIntentNavigational',
  transactional: 'kwIntentTransactional',
  unknown: 'klIntentUnknown',
  top3: 'bandTop3',
  pos4_10: 'bandTop10',
  pos11_20: 'bandTop20',
  pos21_plus: 'bandRest',
  unranked: 'withoutPosition',
}
const fieldNames: Record<z.infer<typeof Spread>['field'], Word> = {
  volume: 'klVolume',
  difficulty: 'difficulty',
  position: 'position',
  cpc: 'price',
  potential: 'potential',
  momentum: 'fieldMomentum',
  competition: 'fieldCompetition',
  aiRequests: 'fieldAiRequests',
  local: 'fieldLocal',
}
// The same steps as in the app: from 25 medium, from 50 hard.
const difficultyTone = (value: number): Tone => (value >= 50 ? 'bad' : value >= 25 ? 'warn' : 'good')

// Null with a depth: looked for and not found.
const placeOf = ({ position, depth }: Pick<Row, 'position' | 'depth'>): Place =>
  position ?? (position === null && depth ? `>${depth}` : null)
const difficultyText = (view: V, value: number | null | undefined) =>
  known(view, value, (value) => toned(difficultyTone(value), view.f.number(value)))
// What the columns below draw. The tool answers with fewer of them.
const rowFields = [
  ...(['phrase', 'volume', 'difficulty', 'position', 'previousPosition', 'depth', 'url'] as const),
  ...(['targetPage', 'lists', 'cpc', 'intent', 'status'] as const),
]
const chanceFields = [
  ...(['phrase', 'score', 'next', 'reasons', 'volume', 'difficulty', 'position'] as const),
  ...(['previousPosition', 'url', 'targetPage'] as const),
]
// The same steps as in the research: from 70 high, from 40 medium.
const scoreTone = (value: number): Tone => (value >= 70 ? 'good' : value >= 40 ? 'warn' : 'plain')
const box = (state: 'all' | 'some' | 'none', label: string, key: string, press: () => void) => {
  const input = h('input', {
    type: 'checkbox',
    'aria-label': label,
    'data-key': key,
    on: { change: press },
  })
  input.checked = state === 'all'
  input.indeterminate = state === 'some'
  return h('label', { class: 'box' }, input)
}
function rowsView(view: V, first: Answer<Rows>): Paint {
  const { t, f, can, call, draw, tell } = view
  const { reasons: worth } = first.data
  const list = worth
    ? detailedListing(view, first, '-score', chanceFields)
    : detailedListing(view, first, '-volume', rowFields)
  let busy = false
  let panel: 'status' | 'list' | 'delete' | 'buy' | undefined
  let message: Child
  let purchase: Paint | undefined
  let asked: symbol | undefined
  let stages: z.infer<typeof Stage>[] | undefined
  let lists: ListRow[] | undefined
  let entered = ''
  const chosen = new Set<string>()
  const stageText = (key: string) => {
    const word = stageNames[key]
    return stages?.find((stage) => stage.key === key)?.name ?? (word ? t(word) : plainName(key))
  }

  async function act(
    change: Record<string, unknown>,
    done: Word,
    name: string,
    local: (row: Row) => Row,
  ) {
    const keywordIds = [...chosen]
    busy = true
    draw()
    const reply = await call('keywords_save', { action: 'bulk', keywordIds, change })
    busy = false
    if (reply.refusal) message = refused(view, reply.refusal)
    else {
      list.rows = list.rows.map((row) => (chosen.has(row.id) ? local(row) : row))
      message = notice(t(done, { count: keywordIds.length, name }), 'good')
      tell(`The person changed ${keywordIds.length} keywords in the display: ${JSON.stringify(change)}.`)
      chosen.clear()
      panel = undefined
    }
    draw()
  }
  async function remove() {
    const ids = [...chosen]
    busy = true
    draw()
    const reply = await call<{ items: { id: string; result: string }[] }>('items_delete', {
      kind: 'keywords.keyword',
      ids,
    })
    busy = false
    if (reply.refusal) message = refused(view, reply.refusal)
    else {
      const gone = new Set(
        reply.answer.data.items.filter(({ result }) => result === 'deleted').map(({ id }) => id),
      )
      list.rows = list.rows.filter(({ id }) => !gone.has(id))
      message = notice(t('removed', { count: gone.size }), 'good')
      tell(`The person deleted ${gone.size} keywords in the display. They are in the trash.`)
      chosen.clear()
      panel = undefined
    }
    draw()
  }
  // A price belongs to one selection. Another one closes it.
  function reselected() {
    if (panel === 'buy' || !chosen.size) panel = undefined
    message = null
    draw()
  }
  async function price() {
    const keywordIds = [...chosen]
    const ask = Symbol('price')
    asked = ask
    panel = 'buy'
    purchase = undefined
    message = null
    draw()
    const reply = await call<PurchasePreview>('keyword_data_preview', { keywordIds, data: 'metrics' })
    if (asked !== ask) return
    if (reply.refusal) {
      message = refused(view, reply.refusal)
      panel = undefined
    } else
      purchase = purchaseCard(view, reply.answer, {
        ...{ named: () => t('vaItem_keyword_metrics'), renew: price },
        done: () => list.load(),
      })
    draw()
  }
  async function openPanel(kind: 'status' | 'list') {
    panel = panel === kind ? undefined : kind
    message = null
    draw()
    if (!panel || !can('keyword_groups_list')) return
    if (kind === 'status' && !stages) {
      const reply = await call<{ stages: z.infer<typeof Stage>[] }>('keyword_groups_list', {
        view: 'stages',
      })
      stages = reply.answer?.data.stages
    }
    if (kind === 'list' && !lists) {
      const reply = await call<{ items: ListRow[] }>('keyword_groups_list', { view: 'lists' })
      // A smart list chooses its keywords itself.
      lists = reply.answer?.data.items.filter(({ mode }) => mode === 'manual')
    }
    draw()
  }

  const addTo = (list: string) =>
    act({ type: 'add', list }, 'listed', list, (row) => ({
      ...row,
      ...(row.lists && { lists: [...new Set([...row.lists, list])] }),
    }))
  function statusPanel() {
    const keys = stages?.map(({ key }) => key) ?? Object.keys(stageNames)
    return h(
      'div',
      { class: 'choice', role: 'group', 'aria-label': t('setStatus') },
      keys.map((key) =>
        button(
          stageText(key),
          () =>
            act({ type: 'status', status: key }, 'statusSet', stageText(key), (row) => ({
              ...row,
              status: key,
            })),
          { disabled: busy, key: 'stage-' + key },
        ),
      ),
    )
  }
  function listPanel() {
    const field = h('input', {
      type: 'text',
      maxlength: '80',
      placeholder: t('listName'),
      'aria-label': t('listName'),
      'data-key': 'list-name',
      on: {
        input: () => {
          entered = field.value
        },
        keydown: ({ key }) => {
          if (key === 'Enter') run(add)
        },
      },
    })
    field.value = entered
    const add = () => {
      const name = entered.trim()
      return name && !busy && addTo(name)
    }
    return [
      lists &&
        lists.length > 0 &&
        h(
          'div',
          { class: 'choice', role: 'group', 'aria-label': t('toList') },
          lists
            .slice(0, 12)
            .map(({ id, name }) =>
              button(name, () => addTo(name), { disabled: busy, key: 'list-' + id }),
            ),
        ),
      h('div', { class: 'list-name' }, field, button(t('create'), add, { disabled: busy })),
    ]
  }
  const deletePanel = () => [
    h('p', null, t('removeAsk', { count: chosen.size })),
    h(
      'div',
      { class: 'actions' },
      button(t('removeNow'), () => remove(), { disabled: busy, kind: 'primary' }),
      button(t('keep'), () => {
        panel = undefined
        draw()
      }),
    ),
  ]
  function bar() {
    if (!chosen.size) return null
    const save = can('keywords_save')
    return h(
      'div',
      { class: 'panel' },
      h('strong', null, t('chosen', { count: chosen.size })),
      h(
        'div',
        { class: 'actions' },
        save && button(t('setStatus'), () => openPanel('status'), { pressed: panel === 'status' }),
        save && button(t('toList'), () => openPanel('list'), { pressed: panel === 'list' }),
        can('keyword_data_preview') &&
          button(t('load_metrics'), () => price(), { pressed: panel === 'buy' }),
        can('items_delete') &&
          button(
            t('remove'),
            () => {
              panel = panel === 'delete' ? undefined : 'delete'
              draw()
            },
            { pressed: panel === 'delete' },
          ),
        button(
          t('clear'),
          () => {
            chosen.clear()
            panel = undefined
            draw()
          },
          { kind: 'link' },
        ),
      ),
      panel === 'status' && statusPanel(),
      panel === 'list' && listPanel(),
      panel === 'delete' && deletePanel(),
      panel === 'buy' && (purchase?.() ?? h('p', { role: 'status' }, t('loading'))),
    )
  }
  const acting = () => ['keywords_save', 'keyword_data_preview', 'items_delete'].some(can)
  const has = (field: keyof Row) => list.rows.some((row) => row[field] !== undefined)
  const sorting = sorter(view, list)
  function tableColumns(): Column<Row>[] {
    const all: (Column<Row> | false)[] = [
      {
        key: 'phrase',
        title: t('keyword'),
        ...(!worth && sorting('phrase')),
        cell: ({ id, phrase, url, targetPage, lists, reasons, next }) => {
          const page = url ?? targetPage
          const notes = [page && pathOf(page), ...(lists ?? [])].filter(Boolean)
          return [
            h('b', null, phrase ?? id),
            reasons && h('span', { class: 'sub' }, reasons.map((reason) => t(reason)).join(' · ')),
            notes.length > 0 && h('span', { class: 'sub' }, notes.join(' · ')),
            // Its own column is gone there.
            next && h('span', { class: 'sub narrow' }, '→ ' + t(next)),
          ]
        },
      },
      has('score') && {
        key: 'score',
        title: t('score'),
        number: true,
        ...sorting('score', true),
        cell: ({ score }) => known(view, score, (score) => toned(scoreTone(score), f.number(score))),
      },
      has('volume') && {
        key: 'volume',
        title: t('klVolume'),
        number: true,
        ...(worth && { from: 'medium' as const }),
        ...sorting('volume', true),
        cell: ({ volume }) => known(view, volume, f.compact),
      },
      has('difficulty') && {
        key: 'difficulty',
        title: t('difficulty'),
        number: true,
        from: 'medium',
        ...sorting('difficulty'),
        cell: ({ difficulty }) => difficultyText(view, difficulty),
      },
      has('position') && {
        key: 'position',
        title: t('position'),
        number: true,
        ...sorting('position'),
        cell: (row) => placeText(view, placeOf(row), row.previousPosition),
      },
      has('cpc') && {
        key: 'cpc',
        title: t('price'),
        number: true,
        from: 'wide',
        ...sorting('cpc', true),
        cell: ({ cpc }) => known(view, cpc?.minor, (minor) => f.amount(minor, cpc?.currency ?? 'EUR')),
      },
      has('intent') && {
        key: 'intent',
        title: t('klIntent'),
        from: 'wide',
        cell: ({ intent }) => t(columnNames[intent ?? 'unknown'] ?? 'klIntentUnknown'),
      },
      has('next') && {
        key: 'next',
        title: t('next'),
        from: 'medium',
        cell: ({ next }) => next && t(next),
      },
      has('status') && {
        key: 'status',
        title: t('status'),
        from: 'medium',
        cell: ({ status }) => (status ? stageText(status) : null),
      },
    ]
    return all.filter((column) => column !== false)
  }

  return () => {
    const { answer, rows, failure } = list
    const total = answer.page?.total ?? null
    const state = !chosen.size ? 'none' : rows.every(({ id }) => chosen.has(id)) ? 'all' : 'some'
    return card(
      view,
      {
        title: worth ? t('worth') : t('found', { count: total ?? rows.length }),
        about: [
          answer.site?.domain,
          worth && t('found', { count: total ?? rows.length }),
          total !== null && total > rows.length && t('shownOf', { shown: rows.length }),
        ],
        answer,
        actions: [list.more()],
      },
      failure,
      worth &&
        figures(
          (Object.keys(worth) as (keyof typeof worth)[]).map((reason) => ({
            label: t(reason),
            value: f.number(worth[reason]),
          })),
        ),
      message,
      bar(),
      rows.length
        ? table(tableColumns(), rows, {
            label: t('found', { count: rows.length }),
            ...(acting() && {
              pick: {
                head: h(
                  'th',
                  { class: 'pick' },
                  box(state, t('all'), 'all', () => {
                    if (state === 'all') chosen.clear()
                    else for (const { id } of rows) chosen.add(id)
                    reselected()
                  }),
                ),
                selected: ({ id }) => chosen.has(id),
                cell: ({ id, phrase }) =>
                  h(
                    'td',
                    { class: 'pick' },
                    box(
                      chosen.has(id) ? 'all' : 'none',
                      t('select', { phrase: phrase ?? id }),
                      'row-' + id,
                      () => {
                        if (!chosen.delete(id)) chosen.add(id)
                        reselected()
                      },
                    ),
                  ),
              },
            }),
          })
        : notice(t('nothing')),
    )
  }
}

const nameOf = ({ t }: V, key: string) => {
  const word = columnNames[key]
  return word ? t(word) : plainName(key)
}
const openWork = [
  ...(['withoutVolume', 'outdated', 'withoutPosition', 'withoutTopic', 'withoutTargetPage'] as const),
]
function summaryView(view: V, answer: Answer<z.infer<typeof KeywordSummary>>): Paint {
  const { t, f } = view
  const { data } = answer
  const counts = (label: Word, values: Partial<Record<string, number>>, ordered = false) => {
    const list = Object.entries(values)
      .map(([key, value = 0]) => [key, value] as const)
      .filter(([, value]) => value > 0)
    if (!ordered) list.sort(([, a], [, b]) => b - a)
    return list.length > 0
      ? section(
          t(label),
          bars(
            t(label),
            list.map(([key, value]) => ({ name: nameOf(view, key), value, text: f.number(value) })),
            data.total,
          ),
        )
      : null
  }
  const todo = openWork.filter((key) => data.open[key] > 0)
  return () =>
    card(
      view,
      { title: t('found', { count: data.total }), about: answer.site?.domain, answer },
      figures([
        { label: t('volumeSum'), value: known(view, data.volume, f.compact) },
        { label: t('difficultyMean'), value: difficultyText(view, data.difficulty) },
        { label: t('tracked'), value: f.number(data.tracked) },
        { label: t('top3'), value: known(view, data.top3, f.number) },
        { label: t('top10'), value: known(view, data.top10, f.number) },
        {
          label: t('moves'),
          value: known(view, data.up, (up) => [
            toned('good', '▲ ', f.number(up)),
            ' ',
            toned('bad', '▼ ', f.number(data.down ?? 0)),
          ]),
        },
      ]),
      data.demand.length > 1 &&
        section(
          t('demand'),
          columns(view, {
            label: t('demand'),
            points: data.demand.map(({ month }) => f.month(month)),
            values: data.demand.map(({ volume, counted }) => (counted ? volume : null)),
            format: f.compact,
          }),
          // The season moves it too, so it is no rating.
          data.demandChange !== null &&
            h('p', { class: 'sub' }, t('demandChange', { change: f.signed(data.demandChange) })),
        ),
      counts('byPlace', data.positions, true),
      counts('byStatus', data.statuses),
      counts('byIntent', data.intents),
      todo.length > 0 &&
        section(
          t('open'),
          h(
            'dl',
            { class: 'named' },
            todo.map((key) => [h('dt', null, t(key)), h('dd', null, f.number(data.open[key]))]),
          ),
        ),
    )
}
function spreadView(view: V, answer: Answer<z.infer<typeof Spread>>): Paint {
  const { t, f } = view
  const { field, steps, unknown } = answer.data
  const title = t('spreadOf', { field: t(fieldNames[field]) })
  const value = (from: number) => (field === 'cpc' ? f.cents(from) : f.compact(from))
  // Whole numbers end one before the next step, prices reach up to it.
  const whole = ['volume', 'local', 'difficulty', 'position'].includes(field) ? 1 : 0
  return () =>
    card(
      view,
      { title, about: answer.site?.domain, answer },
      bars(
        title,
        steps.map(({ from, count }, index) => {
          const end = steps[index + 1]?.from
          return {
            name:
              end === undefined
                ? t('from', { value: value(from) })
                : `${value(from)} – ${value(end - whole)}`,
            value: count,
            text: f.number(count),
          }
        }),
      ),
      unknown > 0 && h('p', { class: 'sub' }, t('unknownCount', { count: unknown })),
    )
}
function matrixView(view: V, answer: Answer<z.infer<typeof Matrix>>): Paint {
  const { t, f } = view
  const { topics } = answer.data
  const keys = [...new Set(topics.flatMap(({ cells }) => cells.map(({ column }) => column)))]
  const shown = topics.slice(0, 20)
  const highest = Math.max(0, ...shown.flatMap(({ cells }) => cells.map(({ count }) => count)))
  type Topic = (typeof topics)[number]
  return () =>
    card(
      view,
      {
        title: t('topics'),
        about: [answer.site?.domain, topics.length > 20 && t('topicsShown', { count: 20 })],
        answer,
      },
      shown.length
        ? table<Topic>(
            [
              {
                key: 'topic',
                title: t('topic'),
                cell: ({ topic }) => h('b', null, topic ?? t('noTopic')),
              },
              ...keys.map((key): Column<Topic> => ({
                key,
                title: nameOf(view, key),
                number: true,
                from: 'medium',
                cell: ({ cells }) => {
                  const count = cells.find(({ column }) => column === key)?.count ?? 0
                  return h(
                    'span',
                    { class: `cell shade-${shade(count, highest)}` },
                    count ? f.number(count) : '',
                  )
                },
              })),
              { key: 'total', title: t('total'), number: true, cell: ({ total }) => f.number(total) },
              {
                key: 'volume',
                title: t('klVolume'),
                number: true,
                cell: ({ volume }) => known(view, volume, f.compact),
              },
            ],
            shown,
            { label: t('topics') },
          )
        : notice(t('nothing')),
    )
}
function potentialView(view: V, answer: Answer<z.infer<typeof Opportunities>>): Paint {
  const { t, f } = view
  const { data } = answer
  const missing = data.total - data.placed
  return () =>
    card(
      view,
      { title: t('potential'), about: answer.site?.domain, answer },
      bars(
        t('potential'),
        (['quick', 'big', 'niche', 'hold'] as const).map((group) => ({
          name: h('b', null, t(group)),
          value: data[group],
          text: f.number(data[group]),
          more: t(`${group}Text`),
        })),
        data.placed,
      ),
      data.median && h('p', { class: 'sub' }, t('borders', data.median)),
      missing > 0 && h('p', { class: 'sub' }, t('unknownCount', { count: missing })),
    )
}
function compareView(view: V, answer: Answer<z.infer<typeof Compared>>): Paint {
  const { t, f } = view
  const { items } = answer.data
  type Item = (typeof items)[number]
  const domains = [...new Set(items.flatMap(({ ranks }) => ranks.map(({ domain }) => domain)))]
  return () =>
    card(
      view,
      { title: t('compare'), about: t('found', { count: answer.page?.total ?? items.length }), answer },
      items.length
        ? across(
            t('compare'),
            table<Item>(
              [
                { key: 'phrase', title: t('keyword'), cell: ({ phrase }) => h('b', null, phrase) },
                {
                  key: 'volume',
                  title: t('klVolume'),
                  number: true,
                  from: 'medium',
                  cell: ({ volume }) => known(view, volume, f.compact),
                },
                ...domains.map((domain): Column<Item> => ({
                  key: domain,
                  title: h('span', { class: 'clip', title: domain }, domain),
                  number: true,
                  cell: ({ ranks, depth }) => {
                    const position = ranks.find((rank) => rank.domain === domain)?.position ?? null
                    return placeText(view, placeOf({ position, depth }))
                  },
                })),
              ],
              items,
              { label: t('compare') },
            ),
          )
        : notice(t('nothing')),
    )
}
// Where the website competes with itself.
function overlapsView(view: V, first: Answer<z.infer<typeof Overlaps>>): Paint {
  const { t, f } = view
  const list = listing(view, first)
  type Item = z.infer<typeof Overlaps>['items'][number]
  const term = ({ phrase, targetPage }: Item['keyword']) => [
    h('b', null, phrase),
    targetPage && h('span', { class: 'sub' }, pathOf(targetPage)),
  ]
  return () =>
    card(
      view,
      {
        title: t('overlaps'),
        about: [first.site?.domain, t('checked', { count: first.data.checked })],
        answer: list.answer,
        actions: [list.more()],
      },
      list.failure,
      list.rows.length
        ? table<Item>(
            [
              { key: 'phrase', title: t('keyword'), cell: ({ keyword }) => term(keyword) },
              {
                key: 'volume',
                title: t('klVolume'),
                number: true,
                from: 'medium',
                cell: ({ keyword }) => known(view, keyword.volume, f.compact),
              },
              {
                key: 'pages',
                title: t('pages'),
                cell: ({ pages, other, shared }) => [
                  other && term(other),
                  shared !== null && h('span', { class: 'sub' }, t('shared', { count: shared })),
                  pages.map(({ url, position }) =>
                    h('span', { class: 'sub any' }, placeText(view, position), ' ', pathOf(url)),
                  ),
                ],
              },
            ],
            list.rows,
            { label: t('overlaps') },
          )
        : notice(t('noOverlap'), 'good'),
    )
}
// Topics, tags, lists or planned pages beside each other.
function groupsView(view: V, first: Answer<z.infer<typeof Groups>>): Paint {
  const { t, f } = view
  const list = listing(view, first, '-count')
  const sorting = sorter(view, list)
  type Item = z.infer<typeof Groups>['items'][number]
  return () =>
    card(
      view,
      {
        title: t('groups'),
        about: first.site?.domain,
        answer: list.answer,
        actions: [list.more()],
      },
      list.failure,
      list.rows.length
        ? table<Item>(
            [
              {
                key: 'name',
                title: t('group'),
                ...sorting('name'),
                // A topic such as "Shoes: men" is no address.
                cell: ({ name }) =>
                  h(
                    'b',
                    null,
                    name === null ? t('noGroup') : view.input.by === 'target_page' ? pathOf(name) : name,
                  ),
              },
              {
                key: 'count',
                title: t('count'),
                number: true,
                ...sorting('count', true),
                cell: ({ count }) => f.number(count),
              },
              {
                key: 'volume',
                title: t('klVolume'),
                number: true,
                ...sorting('volume', true),
                cell: ({ volume }) => known(view, volume, f.compact),
              },
              {
                key: 'difficulty',
                title: t('difficulty'),
                number: true,
                from: 'medium',
                ...sorting('difficulty'),
                cell: ({ difficulty }) => difficultyText(view, difficulty),
              },
              {
                key: 'top_ten',
                title: t('top10'),
                number: true,
                from: 'medium',
                ...sorting('top_ten', true),
                cell: ({ top10, ranked }) => (ranked ? f.number(top10) : none(view)),
              },
              {
                key: 'best',
                title: t('best'),
                from: 'wide',
                cell: ({ best }) =>
                  best ? [best.phrase, ' ', placeText(view, best.position)] : none(view),
              },
            ],
            list.rows,
            { label: t('groups') },
          )
        : notice(t('nothing')),
    )
}

// The stored keywords: rows to choose from and work with, or a selection summed up.
export default /* @__PURE__ */ display({
  shows: ['keywords_list'],
  calls: [
    'keywords_list',
    'keywords_save',
    'keyword_groups_list',
    'items_delete',
    'keyword_data_preview',
    'purchases_confirm',
  ],
  words,
  catalog,
  show(answer, view) {
    const { data } = answer
    if ('statuses' in data) return summaryView(view, typed(answer))
    if ('steps' in data) return spreadView(view, typed(answer))
    if ('topics' in data) return matrixView(view, typed(answer))
    if ('quick' in data) return potentialView(view, typed(answer))
    if ('checked' in data) return overlapsView(view, typed(answer))
    // One keyword or which phrases are stored reads better as text.
    if (!Array.isArray(data.items)) return () => plainCard(view, answer)
    const [first] = data.items as object[]
    if (first && 'withVolume' in first) return groupsView(view, typed(answer))
    return first && 'ranks' in first ? compareView(view, typed(answer)) : rowsView(view, typed(answer))
  },
})

export const compact: Compact = (answer, { t }) => {
  const data = typed<Rows | z.infer<typeof KeywordSummary>>(answer).data
  const title = t('keywords')
  if ('statuses' in data)
    return {
      title,
      label: t('changes'),
      metric: t('keywords'),
      rows: [
        [t('up'), data.up],
        [t('down'), data.down],
        [t('new'), data.new],
      ],
    }
  return {
    title,
    label: t('keyword'),
    metric: t('volume'),
    rows: (data.items ?? []).map((row) => [row.phrase ?? t('unknown'), row.volume]),
  }
}
