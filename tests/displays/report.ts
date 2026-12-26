import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = '9e907000-0000-4000-8000-000000000002'
const at = '2026-12-01T08:10:00.000Z'
const day = '2026-11-30'
const period = { from: '2026-11-01', to: day, compare: null, interval: null }
const link = 'https://app.example/o/nordlicht/w/laufschuhe-profi/reports'
const answered = (data: object, more?: object) => ({
  ...{ ...frame, data, source: 'mixed', link },
  ...more,
})
const weeks = ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']
const months = ['2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', day]
const rows = [
  ['laufschuhe breite füße', '4', '11', '+7'],
  ['trailrunning schuhe herren', '8', '14', '+6'],
  ['laufschuhe damen wasserdicht', '6', '9', '+3'],
  ['laufschuhe überpronation', '17', '12', '−5'],
]
const entry = (index: number, chapter: string | null, heading: string, more: object) => ({
  ...{ index, chapter, heading, date: day },
  ...more,
})
const sections = (size: number, charts: boolean) => [
  entry(0, 'summary', 'Zusammenfassung', {
    text: 'Im November kamen 18 % mehr Besucher über Google als im Oktober. Den größten Anteil haben die Seiten für breite Füße.',
  }),
  entry(1, 'rankShare', 'Sichtbarkeit und Rankings', {
    metrics: [
      { label: 'Durchschnittsposition', value: '14,2', previous: '16,8', change: '+2,6' },
      { label: 'In den Top 10', value: '61', previous: '52', change: '+9' },
      { label: 'Beobachtete Suchbegriffe', value: '184' },
    ],
    ...(charts && {
      chart: {
        labels: months,
        series: [
          { name: 'Platz 1 bis 3', values: [9, 10, 12, 14, 15, 19] },
          { name: 'Platz 4 bis 10', values: [28, 30, 33, 35, 37, 42] },
          { name: 'Platz 11 bis 20', values: [48, 47, 45, 46, 44, 41] },
          { name: 'Platz 21 bis 100', values: [70, 69, 68, 64, 63, 60] },
          { name: 'Nicht gefunden', values: [29, 28, 26, 25, 25, 22] },
        ],
      },
    }),
  }),
  entry(2, 'movers', 'Gewinner und Verlierer', {
    text: 'Diese Suchbegriffe haben sich am stärksten bewegt.',
    table: {
      columns: ['Suchbegriff', 'Platz', 'Vorher', 'Änderung'],
      ...{ rows: rows.slice(0, size), total: 20 },
    },
  }),
  entry(3, 'search', 'Google-Suche', {
    metrics: [
      { label: 'Klicks', value: '12.480', previous: '10.570', change: '+18 %' },
      { label: 'Einblendungen', value: '486.200', previous: '451.900', change: '+8 %' },
    ],
    text: 'Die Klicks steigen seit der zweiten Woche.',
    ...(charts && {
      chart: { labels: weeks, series: [{ name: 'Klicks', values: [2610, 2700, 3010, 3240, 920] }] },
    }),
    next: 'Die Seite für breite Füße um eine Größentabelle ergänzen.',
  }),
  entry(4, 'ai', 'KI-Sichtbarkeit', {
    metrics: [{ label: 'Nennungen', value: '34 %', previous: '29 %', change: '+5' }],
    ...(charts && {
      chart: {
        labels: ['ChatGPT', 'Gemini', 'Perplexity'],
        series: [{ name: 'Genannt', values: [41, 22, 38] }],
      },
    }),
  }),
]
const steps = [
  {
    source: 'visitors',
    code: 'connect_visitors',
    text: 'Besucherzahlen messen, damit der Bericht Besucher und Ladezeit zeigt.',
  },
]
const look = { primary: '#1d3a8a', accent: '#f59e0b', font: 'classic' }
const around = { brand: { agency: 'Nordlicht Agentur', logo: true, ...look }, usualRecipients: [] }
const title = 'SEO-Bericht November 2026'
const content = {
  ...{ id, title, state: 'draft', version: 3, theme: 'seo', depth: 'full', layout: 'ledger' },
  ...{
    language: 'de',
    intro: 'Hallo Frau Petersen, das war Ihr November.',
    agency: 'Nordlicht Agentur',
  },
  ...{ logo: true, ...look, updatedAt: at, sections: sections(0, false) },
}
// The preview in another look than the one of the agency.
export const branded = (more: object): Sample => ({
  ...{ tool: 'reports_get', input: { view: 'preview', period: '1m' } },
  answered: answered({
    ...{ title, sections: sections(3, false), steps, ...around },
    brand: { ...around.brand, ...more },
  }),
})
export const cases: Record<string, Sample> = {
  vorschau: {
    tool: 'reports_get',
    input: { view: 'preview', period: '1m' },
    answered: answered({ title, sections: sections(3, false), steps, ...around }, { period }),
  },
  diagramme: {
    tool: 'reports_get',
    input: { view: 'preview', period: '1m', charts: true, rows: 10, layout: 'cards' },
    answered: answered({ title, sections: sections(4, true), steps: [], ...around }, { period }),
  },
  leer: {
    tool: 'reports_get',
    input: { view: 'preview' },
    answered: answered({ title, sections: [], steps, brand: null, usualRecipients: [] }, { period }),
  },
  auswahl: {
    tool: 'reports_get',
    input: { view: 'options', period: '1m' },
    answered: answered(
      {
        sources: [
          { source: 'googleSearch', measured: day, chapters: ['search', 'searchPages'], empty: [] },
          {
            ...{ source: 'rankings', measured: day },
            ...{ chapters: ['rankShare', 'movers', 'nearFirst'], empty: ['newLost'] },
          },
          { source: 'visitors', measured: null, chapters: [], empty: ['visitors', 'vitals'] },
          { source: 'work', measured: null, chapters: ['work'], empty: [] },
        ],
        steps,
        usual: { theme: 'seo', depth: 'full', layout: 'cards', language: 'de', compare: 'previous' },
        templates: [{ id: '9e907000-0000-4000-8000-000000000011', name: 'Monatlich, kurz' }],
        ...around,
      },
      { period },
    ),
  },
  entwurf: {
    tool: 'reports_get',
    input: { view: 'content', reportId: id },
    answered: answered(content, { period }),
  },
  fertig: {
    tool: 'reports_get',
    input: { view: 'content', reportId: id, charts: true, rows: 10 },
    answered: answered(
      {
        ...{ ...content, state: 'finished', layout: 'letter', accent: '#0f766e', font: 'technical' },
        sections: [
          ...sections(4, true).slice(0, 4),
          { index: 4, chapter: 'links', heading: 'Backlinks', date: null, withheld: true },
        ],
      },
      { period, missing: [{ fields: ['sections.4'], reason: 'not_shared' }] },
    ),
  },
  text: {
    tool: 'reports_get',
    input: { view: 'links', reportId: id },
    answered: answered({ items: [] }),
  },
}
export const answers = ({ view, action, charts }: Record<string, unknown>) => {
  if (action)
    return {
      ...{ ...frame, link: `${link}/12` },
      data: { id, title, state: 'draft', version: 4, sections: [], steps: [], unusedTexts: [] },
    }
  const { diagramme, vorschau, fertig, entwurf } = cases
  const shown = view === 'preview' ? (charts ? diagramme : vorschau) : charts ? fertig : entwurf
  return shown?.answered ?? {}
}
