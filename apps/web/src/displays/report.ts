import type { Compact } from '../display/compact.ts'
import { contrastOnWhite, textContrast } from '@crawlfoundry/contracts/contrast'
import { bars, lines } from '../display/charts.ts'
import { h, type Child } from '../display/dom.ts'
import {
  across,
  button,
  card,
  choice,
  fold,
  notice,
  plainCard,
  prose,
  refused,
  section,
  table,
  type Column,
} from '../display/parts.ts'
import { display, typed, type Answer, type Input, type Paint, type View } from '../display/spec.ts'
import { walk, without, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'

const words = {
  preview: ['Vorschau des Berichts', 'Preview of the report'],
  report: ['Bericht', 'Report'],
  draft: ['Entwurf', 'Draft'],
  finished: ['Fertig', 'Finished'],
  layout: ['Aussehen', 'Look'],
  chapters: ['Kapitel', 'Chapters'],
  of: ['{shown} von {total}', '{shown} of {total}'],
  noChapters: [
    'In diesem Zeitraum hat noch kein Kapitel Daten.',
    'No chapter has data in this period yet.',
  ],
  oneLeft: ['Ein Bericht braucht mindestens ein Kapitel.', 'A report needs at least one chapter.'],
  save: ['Als Entwurf speichern', 'Save as a draft'],
  change: ['Entwurf ändern', 'Change the draft'],
  saved: [
    'Der Entwurf „{title}“ ist gespeichert. Verschickt ist nichts.',
    'The draft “{title}” is saved. Nothing was sent.',
  ],
  told: [
    'The person saved the report in the display as a draft: {id}.',
    'The person saved the report in the display as a draft: {id}.',
  ],
  all: ['Mit Diagrammen und Tabellen', 'With charts and tables'],
  rows: [
    'Im Bericht {count, plural, one {steht # Zeile} other {stehen # Zeilen}}.',
    'The report has {count, plural, one {# row} other {# rows}}.',
  ],
  value: ['Kennzahl', 'Figure'],
  previous: ['Vorher', 'Before'],
  current: ['Aktuell', 'Now'],
  changed: ['Änderung', 'Change'],
  before: ['vorher {value}', '{value} before'],
  stays: [
    'Dieses Kapitel ist nur in Crawl Foundry zu sehen. Es enthält eingekaufte Daten.',
    'This chapter only shows in Crawl Foundry. It holds purchased data.',
  ],
  steps: ['Was noch fehlt', 'What is still missing'],
  look: ['Bericht ansehen', 'View the report'],
  hasData: ['Damit lässt sich der Bericht füllen', 'What can fill the report'],
  noData: ['Keine Daten im Zeitraum', 'No data in the period'],
  templates: ['Vorlagen', 'Templates'],
  googleSearch: ['Google-Suche', 'Google Search'],
  rankings: ['Rankings', 'Rankings'],
  audit: ['Website-Prüfung', 'Site audit'],
  domains: ['Wettbewerb und Links', 'Competitors and links'],
  visibility: ['KI-Sichtbarkeit', 'AI visibility'],
  work: ['Erledigte Arbeit', 'Finished work'],
  summary: ['Zusammenfassung', 'Summary'],
  rankShare: ['Sichtbarkeit', 'Visibility'],
  movers: ['Gewinner und Verlierer', 'Winners and losers'],
  newLost: ['Neue und verlorene Suchbegriffe', 'New and lost search terms'],
  nearFirst: ['Kurz vor der ersten Seite', 'Close to page one'],
  cannibal: ['Seiten, die sich gegenseitig bremsen', 'Pages competing with each other'],
  serpFeatures: ['Besondere Suchergebnisse', 'Special search results'],
  search: ['Klicks und Einblendungen', 'Clicks and impressions'],
  searchPages: ['Top-Seiten', 'Top pages'],
  visitors: ['Besucher', 'Visitors'],
  health: ['Zustand der Website', 'Website health'],
  vitals: ['Ladezeit', 'Loading'],
  rivals: ['Vergleich mit Wettbewerbern', 'Competitor comparison'],
  links: ['Backlinks', 'Backlinks'],
  ai: ['Nennungen in KI-Antworten', 'Mentions in AI answers'],
  local: ['Lokale Sichtbarkeit', 'Local visibility'],
} as const satisfies Words
const catalog = ['rpCards', 'rpLedger', 'rpLetter'] as const
type V = View<keyof typeof words | (typeof catalog)[number]>

// The parts of the answers this display reads (contracts agent/reports).
type Layout = 'cards' | 'ledger' | 'letter'
type Chapter =
  | ('summary' | 'rankShare' | 'movers' | 'newLost' | 'nearFirst' | 'cannibal' | 'serpFeatures')
  | ('search' | 'searchPages' | 'visitors' | 'health' | 'vitals' | 'rivals' | 'links' | 'ai')
  | ('local' | 'work')
type Section = {
  index: number
  chapter: Chapter | null
  heading: string
  date: string | null
  text?: string
  metrics?: { label: string; value: string; previous?: string; change?: string }[]
  table?: { columns: string[]; rows: string[][]; total: number }
  chart?: { labels: string[]; series: { name: string; values: (number | null)[] }[] }
  next?: string
  withheld?: true
}
// Checked again below, because the values become part of a style.
type Look = { primary: string | null; accent: string | null; font: string | null }
type Step = { text: string }
type Preview = {
  title: string
  sections: Section[]
  steps: Step[]
  brand: (Look & { agency: string }) | null
}
type Content = Look & {
  id: string
  title: string
  state: 'draft' | 'finished'
  version: number
  layout: Layout
  intro: string
  agency: string | null
  sections: Section[]
}
type Source =
  'googleSearch' | 'rankings' | 'visitors' | 'audit' | 'domains' | 'visibility' | 'local' | 'work'
type Options = {
  sources: { source: Source; measured: string | null; chapters: Chapter[] }[]
  steps: Step[]
  templates: { id: string; name: string }[]
}

const layouts = { cards: 'rpCards', ledger: 'rpLedger', letter: 'rpLetter' } as const
const rankColors = [
  ...['var(--viz-rank-1)', 'var(--viz-rank-2)', 'var(--viz-rank-3)', 'var(--viz-rank-4)'],
  'var(--viz-neutral)',
]
const isDay = (label: string) => /^\d{4}-\d\d-\d\d$/.test(label)
const isNumber = (cell: string) => /^[-–−+±]?[\d.,]*\s?%?$/.test(cell)

function metrics({ t }: V, layout: Layout, list: NonNullable<Section['metrics']>) {
  if (layout === 'ledger') {
    type Row = (typeof list)[number]
    const columns: Column<Row>[] = [
      { key: 'label', title: t('value'), cell: ({ label }) => label },
      { key: 'previous', title: t('previous'), number: true, cell: ({ previous }) => previous ?? '–' },
      { key: 'value', title: t('current'), number: true, cell: ({ value }) => h('b', null, value) },
      { key: 'change', title: t('changed'), number: true, cell: ({ change }) => change ?? '–' },
    ]
    return across(t('value'), table(columns, list, { label: t('value') }))
  }
  return h(
    'dl',
    { class: layout === 'cards' ? 'tiles' : 'aside' },
    list.map(({ label, value, previous, change }) =>
      h(
        'div',
        null,
        h('dt', null, label),
        h('dd', null, h('b', null, value)),
        (change ?? previous) !== undefined &&
          h(
            'dd',
            { class: 'sub' },
            [change, previous !== undefined && t('before', { value: previous })]
              .filter(Boolean)
              .join(' · '),
          ),
      ),
    ),
  )
}
function chart(view: V, heading: string, { labels, series }: NonNullable<Section['chart']>) {
  const { f } = view
  if (labels.every(isDay))
    return lines(view, {
      label: heading,
      points: labels.map(f.date),
      series: series.map((entry, index) => ({
        ...entry,
        color: series.length > 1 ? (rankColors[index] ?? 'var(--viz-neutral)') : 'var(--viz-self)',
      })),
      format: f.number,
      from: 0,
    })
  const [first] = series
  return (
    first &&
    bars(
      `${heading}, ${first.name}`,
      labels.map((name, index) => {
        const value = first.values[index] ?? null
        return { name, value: value ?? 0, text: value === null ? '–' : f.number(value) }
      }),
    )
  )
}
function rowsOf({ t }: V, heading: string, { columns, rows, total }: NonNullable<Section['table']>) {
  if (!rows.length) return h('p', { class: 'sub' }, t('rows', { count: total }))
  const list = columns.map((title, index): Column<string[]> => {
    const digits = index > 0 && rows.every((row) => isNumber(row[index] ?? ''))
    return { key: String(index), title, ...(digits && { number: true }), cell: (row) => row[index] }
  })
  return [
    across(heading, table(list, rows, { label: heading })),
    total > rows.length && h('p', { class: 'sub' }, t('rows', { count: total })),
  ]
}
// The colors of the agency, as far as text on white and white text on them can be read, and
// its font by name. Nothing else an answer holds can become part of a style.
const color = /^#[0-9a-f]{6}$/i
const readable = (value: string) => contrastOnWhite(value) >= textContrast
const fonts: Record<string, string> = { classic: 'font-classic', technical: 'font-technical' }
function lookOf({ primary, accent, font }: Look) {
  const own = primary !== null && color.test(primary) && readable(primary) ? primary : null
  const second = accent !== null && color.test(accent) ? accent : own
  return {
    font: font !== null && Object.hasOwn(fonts, font) ? fonts[font] : '',
    colors:
      own && second
        ? { '--own': own, '--own-line': second, '--own-text': readable(second) ? second : own }
        : null,
  }
}
type Sheet = {
  look: Look | null
  layout: Layout
  title: string
  intro: string | undefined
  agency: string | undefined
  period: string | undefined
  sections: Section[]
}
// The report the way the client gets it.
function sheet(view: V, { look, layout, title, intro, agency, period, sections }: Sheet) {
  const { t, f } = view
  const days = new Set(sections.flatMap(({ date }) => date ?? []))
  const [day] = days
  const { font = '', colors = null } = look ? lookOf(look) : {}
  return h(
    'article',
    {
      class: `sheet ${layout} ${colors ? 'branded' : ''} ${font}`,
      'aria-label': title,
      ...(colors && { style: colors }),
    },
    h(
      'div',
      { class: 'cover' },
      agency && h('p', { class: 'strong' }, agency),
      h('h2', null, title),
      period && h('p', null, period),
      intro && h('p', { class: 'said' }, prose(intro)),
    ),
    sections.map((entry, place) => {
      const { heading, date, text, next } = entry
      const figures = entry.metrics && metrics(view, layout, entry.metrics)
      const beside = layout === 'letter' && figures
      const body: Child = [
        !beside && figures,
        text && h('p', { class: 'said' }, prose(text)),
        entry.chart && chart(view, heading, entry.chart),
        entry.table && rowsOf(view, heading, entry.table),
        next && h('blockquote', null, prose(next)),
        entry.withheld && h('p', { class: 'sub' }, t('stays')),
        days.size > 1 && date && h('p', { class: 'sub' }, t('asOf', { date: f.date(date) })),
      ]
      return h(
        'section',
        { class: 'chapter' },
        h('h3', null, h('span', { class: 'place' }, String(place + 1).padStart(2, '0')), heading),
        beside ? h('div', { class: 'beside' }, h('div', null, body), figures) : body,
      )
    }),
    days.size === 1 && day && h('p', { class: 'sub base' }, t('asOf', { date: f.date(day) })),
  )
}

// Which sections stay and how the report looks. Nothing of it is saved before a press.
function editor(view: V, sections: Section[], layout: Layout) {
  const { t, draw } = view
  const left = new Set<number>()
  let open = false
  const state = {
    layout,
    // Whether the person chose something here.
    touched: false,
    kept: () => sections.filter(({ index }) => !left.has(index)),
    look: () =>
      choice(
        t('layout'),
        (['cards', 'ledger', 'letter'] as const).map((value) => ({ value, text: t(layouts[value]) })),
        state.layout,
        (value) => {
          state.layout = value
          state.touched = true
          draw()
        },
      ),
    pick: () =>
      h(
        'div',
        { class: 'folds' },
        fold(
          {
            ...{ key: 'chapters', title: t('chapters'), open },
            note: t('of', { shown: state.kept().length, total: sections.length }),
            press: () => {
              open = !open
              draw()
            },
          },
          () =>
            h(
              'div',
              { class: 'boxes' },
              sections.map(({ index, heading }) => {
                const input = h('input', {
                  ...{ type: 'checkbox', 'data-key': `chapter-${index}` },
                  on: {
                    change: () => {
                      if (!left.delete(index)) left.add(index)
                      state.touched = true
                      draw()
                    },
                  },
                })
                input.checked = !left.has(index)
                return h('label', null, input, heading)
              }),
            ),
        ),
      ),
  }
  return state
}
const thin = (sections: Section[]) =>
  sections.some(({ table: list }) => list && list.rows.length < Math.min(list.total, 10))

function preview(view: V, answer: Answer<Preview>): Paint {
  const { t, f, can, call, open, tell, draw, input } = view
  const { title, steps, brand } = answer.data
  let { sections } = answer.data
  const asked = without(input, 'view', 'rows', 'charts', 'only', 'period')
  // Exactly the days that are shown, whatever the question called them.
  const { from, to } = answer.period ?? {}
  const question = { ...asked, ...(from && to && { from, to }) }
  const chosen = typeof input.layout === 'string' && Object.hasOwn(layouts, input.layout)
  const edit = editor(view, sections, chosen ? (input.layout as Layout) : 'cards')
  let busy = false
  let full = input.charts === true || !can('reports_get')
  let outcome: Child
  async function load() {
    busy = true
    draw()
    const reply = await call<Preview>('reports_get', {
      ...{ ...without(input, 'cursor'), view: 'preview', charts: true, rows: 10 },
    })
    busy = false
    if (reply.refusal) outcome = refused(view, reply.refusal)
    else {
      ;({ sections } = reply.answer.data)
      full = true
    }
    draw()
  }
  async function save() {
    const kept = edit.kept()
    const chapters = kept.flatMap(({ chapter }) => chapter ?? [])
    const others = chapters.filter((chapter) => chapter !== 'summary')
    busy = true
    draw()
    const reply = await call<{ id: string; title: string }>('reports_save', {
      ...{ action: 'create', ...question, draft: true },
      ...(edit.touched && {
        layout: edit.layout,
        // A summary needs two chapters to sum up.
        chapters: others.length < 2 ? others : chapters,
      }),
    })
    busy = false
    if (reply.refusal) outcome = refused(view, reply.refusal)
    else {
      const { data, link } = reply.answer
      outcome = [
        notice(t('saved', { title: data.title }), 'good'),
        open &&
          link &&
          button(t('openInApp'), () => {
            open(link)
          }),
      ]
      tell(t('told', { id: data.id }))
    }
    draw()
  }
  return () => {
    // The answer with charts holds the same chapters in the same order.
    const kept = new Set(edit.kept().map(({ index }) => index))
    const shown = sections.filter(({ index }) => kept.has(index))
    const saves = can('reports_save') && !outcome
    return card(
      view,
      {
        title: t('preview'),
        about: answer.site?.domain,
        answer,
        actions: [
          saves &&
            shown.length > 0 &&
            button(t(busy ? 'loading' : 'save'), save, { kind: 'primary', disabled: busy, key: 'save' }),
          !full && sections.length > 0 && button(t('all'), load, { disabled: busy, key: 'all' }),
        ],
      },
      !sections.length
        ? notice(t('noChapters'))
        : [
            edit.look(),
            edit.pick(),
            shown.length
              ? sheet(view, {
                  ...{ layout: edit.layout, look: brand, title, agency: brand?.agency, sections: shown },
                  intro: typeof input.intro === 'string' ? input.intro : undefined,
                  period: answer.period ? f.span(answer.period) : undefined,
                })
              : notice(t('oneLeft')),
          ],
      steps.length > 0 && missing(view, steps),
      outcome,
    )
  }
}
const missing = ({ t }: V, steps: Step[]) =>
  section(
    t('steps'),
    h(
      'ul',
      { class: 'points' },
      steps.map(({ text }) => h('li', null, text)),
    ),
  )

function content(view: V, answer: Answer<Content>): Paint {
  const { t, f, can, call, draw, input, tell } = view
  const { id, title, state, intro, agency } = answer.data
  let { sections, version } = answer.data
  const edit = editor(view, sections, answer.data.layout)
  let busy = false
  let full = input.charts === true || !can('reports_get')
  let outcome: Child
  async function load() {
    busy = true
    draw()
    const reply = await call<Content>('reports_get', {
      ...{ ...without(input, 'cursor'), view: 'content', reportId: id, charts: true, rows: 10 },
    })
    busy = false
    if (reply.refusal) outcome = refused(view, reply.refusal)
    else {
      ;({ sections } = reply.answer.data)
      full = true
    }
    draw()
  }
  async function save() {
    busy = true
    draw()
    const reply = await call<{ title: string; version: number }>('reports_save', {
      ...{ action: 'update', reportId: id, version, layout: edit.layout },
      sections: edit.kept().map(({ index }) => ({ from: index })),
    })
    busy = false
    if (reply.refusal) outcome = refused(view, reply.refusal)
    else {
      ;({ version } = reply.answer.data)
      edit.touched = false
      outcome = notice(t('saved', { title: reply.answer.data.title }), 'good')
      tell(t('told', { id }))
    }
    draw()
  }
  return () => {
    const kept = new Set(edit.kept().map(({ index }) => index))
    const shown = sections.filter(({ index }) => kept.has(index))
    // Only some chapters were asked for, so the report itself has more of them.
    const edits = state === 'draft' && can('reports_save') && !input.only && !outcome
    return card(
      view,
      {
        title: t('report'),
        about: [answer.site?.domain, t(state)],
        answer,
        actions: [
          edits &&
            edit.touched &&
            shown.length > 0 &&
            button(t(busy ? 'loading' : 'change'), save, {
              ...{ kind: 'primary', disabled: busy, key: 'save' },
            }),
          !full &&
            (thin(sections) || !sections.some((entry) => entry.chart)) &&
            button(t('all'), load, { disabled: busy, key: 'all' }),
        ],
      },
      edits && [edit.look(), edit.pick()],
      shown.length
        ? sheet(view, {
            ...{ layout: edit.layout, look: answer.data, title, intro, agency: agency ?? undefined },
            sections: shown,
            period: answer.period ? f.span(answer.period) : undefined,
          })
        : notice(t('oneLeft')),
      outcome,
    )
  }
}

// What a report about this period could show.
const options = (view: V, answer: Answer<Options>, go: Go): Paint => {
  const { t, f, can, input } = view
  const { sources, steps, templates } = answer.data
  const filled = sources.filter(({ chapters }) => chapters.length > 0)
  const see = (more?: Input) =>
    go('reports_get', { ...input, ...more, view: 'preview', charts: true, rows: 10 })
  return () =>
    card(
      view,
      {
        ...{ title: t('report'), about: answer.site?.domain, answer },
        actions: [
          filled.length > 0 && can('reports_get') && button(t('look'), see, { kind: 'primary' }),
        ],
      },
      filled.length
        ? section(
            t('hasData'),
            h(
              'dl',
              { class: 'named' },
              filled.map(({ source, measured, chapters }) => [
                h('dt', null, t(source)),
                h(
                  'dd',
                  null,
                  chapters.map((chapter) => t(chapter)).join(', '),
                  measured && h('p', { class: 'sub' }, t('asOf', { date: f.date(measured) })),
                ),
              ]),
            ),
          )
        : notice(t('noChapters')),
      steps.length > 0 && missing(view, steps),
      templates.length > 0 &&
        can('reports_get') &&
        section(
          t('templates'),
          h(
            'div',
            { class: 'actions' },
            templates.map(({ id, name }) => button(name, () => see({ templateId: id }), { key: id })),
          ),
        ),
    )
}

// A report as the client will see it. It is saved as a draft at most and never sent from here.
export default /* @__PURE__ */ display({
  shows: ['reports_get'],
  calls: ['reports_get', 'reports_save'],
  words,
  catalog,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      if ('sources' in data) return options(view, typed(answer), go)
      if ('sections' in data && 'state' in data) return content(view, typed(answer))
      if ('sections' in data && 'steps' in data) return preview(view, typed(answer))
      return () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t }) => {
  const { sections, title } = typed<Preview | Content>(answer).data
  const visible = (sections ?? []).filter((section) => !section.withheld)
  const chart = visible.find((section) => section.chart?.series.length)?.chart
  const series = chart?.series[0]
  if (chart && series) {
    const trend = chart.labels.map((label, index) => [label, series.values[index]] as const)
    return { title, label: t('day'), metric: series.name, trend, rows: trend.slice(-5).reverse() }
  }
  return {
    title: title ?? t('report'),
    label: t('chapter'),
    metric: t('metrics'),
    rows: visible.map((section) => [section.heading, section.metrics?.length ?? 0]),
  }
}
