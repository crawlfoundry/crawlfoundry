import { columns, lines } from './charts.ts'
import { h, put, svg } from './dom.ts'
import { change, none, notice } from './parts.ts'
import type { Answer, View } from './spec.ts'
import { start } from './start.ts'
import { commonWords, type Words } from './words.ts'

const words = {
  table: ['In der Tabelle zeigen', 'Show in table'],
  empty: [
    'Keine Daten für diese Auswahl. Prüfe den Zeitraum und die Filter.',
    'No data for this selection. Check the date range and filters.',
  ],
  broken: [
    'Die Antwort ist unvollständig. Lade die Seite neu.',
    'The answer is incomplete. Reload the page.',
  ],
  noDate: ['Datum unbekannt', 'Date unknown'],
  noSource: ['Quelle unbekannt', 'Source unknown'],
  ai: ['KI-Sichtbarkeit', 'AI visibility'],
  audit: ['Site Audit', 'Site audit'],
  domain: ['Domain', 'Domain'],
  keywords: ['Keywords', 'Keywords'],
  local: ['Lokale Rankings', 'Local rankings'],
  page: ['Seite', 'Page'],
  project: ['Projekt', 'Project'],
  purchase: ['Kaufübersicht', 'Purchase overview'],
  rankings: ['Rankings', 'Rankings'],
  report: ['Bericht', 'Report'],
  serp: ['Suchergebnisse', 'Search results'],
  task: ['Aufgabe', 'Task'],
  keyword: ['Keyword', 'Keyword'],
  position: ['Position', 'Position'],
  visibility: ['Sichtbarkeit', 'Visibility'],
  group: ['Gruppe', 'Group'],
  count: ['Anzahl', 'Count'],
  day: ['Datum', 'Date'],
  month: ['Monat', 'Month'],
  visits: ['Geschätzte Besuche', 'Estimated visits'],
  volume: ['Suchvolumen', 'Search volume'],
  model: ['Modell', 'Model'],
  mentions: ['Erwähnungen', 'Mentions'],
  question: ['Frage', 'Question'],
  finding: ['Befund', 'Finding'],
  pages: ['Seiten', 'Pages'],
  errors: ['Fehler', 'Errors'],
  warnings: ['Warnungen', 'Warnings'],
  notices: ['Hinweise', 'Notices'],
  point: ['Messpunkt', 'Location'],
  location: ['Ort', 'Place'],
  found: ['Gefunden', 'Found'],
  query: ['Suchanfrage', 'Query'],
  clicks: ['Klicks', 'Clicks'],
  linksIn: ['Eingehende Links', 'Incoming links'],
  goals: ['Ziele', 'Goals'],
  decisions: ['Entscheidungen', 'Decisions'],
  facts: ['Fakten', 'Facts'],
  rules: ['Regeln', 'Rules'],
  area: ['Bereich', 'Area'],
  metrics: ['Kennzahlen', 'Metrics'],
  ordered: ['Neue Werte', 'New values'],
  reused: ['Wiederverwendet', 'Reused'],
  runs: ['Läufe', 'Runs'],
  up: ['Gestiegen', 'Up'],
  down: ['Gefallen', 'Down'],
  new: ['Neu', 'New'],
  lost: ['Verloren', 'Lost'],
  chapter: ['Abschnitt', 'Section'],
  noValues: ['Keine Messwerte. Prüfe den Zeitraum.', 'No measurements. Check the date range.'],
  words: ['Wörter', 'Words'],
  changes: ['Änderungen', 'Changes'],
  step: ['Schritt', 'Step'],
  questions: ['Offene Fragen', 'Open questions'],
  instructions: ['Anweisungen', 'Instructions'],
  evidence: ['Belege', 'Evidence'],
} as const satisfies Words

type V = View<keyof typeof words>
type Row = readonly [
  name: string,
  value: number | string | null | undefined,
  previous?: number | string | null | undefined,
]
type Card = {
  title: string
  label: string
  metric: string
  rows: Row[]
  percent?: boolean
  rank?: boolean
  trend?: Row[]
  headline?: string
}
export type Compact = (answer: Answer, view: Pick<V, 't' | 'f' | 'locale'>) => Card

function chart(view: V, card: Card, rows: Row[]) {
  const data = card.trend?.length ? card.trend : rows
  const values = data.map(([, value]) => (typeof value === 'number' ? value : null))
  const points = data.map(([name]) => name)
  const format = card.percent ? view.f.percent : view.f.compact
  const options = { points, label: card.metric, format }
  if (!values.some((value) => value !== null)) return h('figure', null, view.t('noValues'))
  if (card.trend?.length && data.length > 1)
    return lines(view, {
      ...options,
      series: [{ name: card.metric, color: 'var(--viz-self)', values }],
      reversed: !!card.rank,
      from: card.rank ? 1 : 0,
    })
  return columns(view, { ...options, values })
}

function draw(view: V, answer: Answer, card: Card) {
  const { t, f } = view
  const { title, label, metric, headline } = card
  const rows = card.rows.slice(0, 5)
  if (!rows.length) return h('p', { role: 'status' }, t('empty'))
  const format = card.percent ? f.percent : f.compact
  const date = answer.asOf ? t('asOf', { date: f.day(answer.asOf) }) : t('noDate')
  const source = answer.source ? t(`source_${answer.source}`) : t('noSource')
  return h(
    'article',
    null,
    h(
      'header',
      null,
      h('div', null, h('h1', null, title), answer.period && h('small', null, f.span(answer.period))),
      headline && h('strong', null, headline),
      view.input.table === true &&
        h(
          'button',
          {
            type: 'button',
            'aria-label': t('table'),
            'data-key': 'table',
            on: {
              click: () =>
                window.parent.postMessage(
                  {
                    jsonrpc: '2.0',
                    method: 'crawl-foundry/show-table',
                  },
                  '*',
                ),
            },
          },
          svg(
            'svg',
            { viewBox: '0 0 24 24', 'aria-hidden': 'true' },
            svg('path', {
              d: 'M3 4H21L14 12V21L10 19V12Z',
              fill: 'none',
              stroke: 'currentColor',
              'stroke-width': 1.6,
              'stroke-linejoin': 'round',
            }),
          ),
          h('span', null, t('table')),
        ),
    ),
    chart(view, card, rows),
    h(
      'table',
      null,
      h(
        'thead',
        null,
        h('tr', null, h('th', { scope: 'col' }, label), h('th', { scope: 'col' }, metric)),
      ),
      h(
        'tbody',
        null,
        rows.map(([name, value, previous]) =>
          h(
            'tr',
            null,
            h('th', { scope: 'row', dir: 'auto' }, name),
            h(
              'td',
              null,
              typeof value === 'number' ? format(value) : (value ?? none(view)),
              typeof value === 'number' &&
                typeof previous === 'number' &&
                change(view, value, previous, card.rank ? 'rank' : 'more'),
            ),
          ),
        ),
      ),
    ),
    h('footer', null, date, ' · ', source),
  )
}

export function startCompact(compact: Compact) {
  start(
    {
      shows: [],
      calls: [],
      words,
      show: (answer, view) => () => {
        try {
          return draw(view, answer, compact(answer, view))
        } catch {
          return h('p', { role: 'alert' }, view.t('broken'))
        }
      },
    },
    [],
    'compact',
  ).catch(() => {
    const text = commonWords.noAnswer[navigator.language.toLowerCase().startsWith('de') ? 0 : 1]
    put(document.querySelector('main') ?? document.body, notice(text, 'bad'))
  })
}
