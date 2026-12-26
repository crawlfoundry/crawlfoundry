import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = '2026-12-22T05:10:00.000Z'
const earlier = (month: string) => `2026-${month}-22T05:10:00.000Z`
const run = {
  ...{ id: id(1), number: 24, at, pages: 1840, pageLimit: 5000, complete: true },
  details: 'full',
}
const period = { from: '2026-11-22', to: '2026-12-21' }
const links = (total: number, paths: [string, string | null, string][]) => ({
  total,
  items: paths.map(([path, anchor, placement]) => ({ path, anchor, placement })),
})
const finding = (rule: string, title: string, severity: string, fix: string, more = {}) => ({
  ...{ rule, title, severity, count: 1, from: null, requested: null, excerpt: null, fix },
  ...{ since: earlier('11'), excepted: false, ...more },
})
const keyword = (n: number, phrase: string, position: number | null, volume: number | null) => ({
  ...{ id: id(30 + n), phrase, position, volume, measuredAt: at },
})
const summary = {
  ...{ status: 200, title: 'Laufschuhe für breite Füße | Laufschuhe Profi', indexability: 'indexable' },
  ...{ errors: 1, warnings: 2, linksIn: 42, linksOut: 118, depth: 2, authority: 61 },
  discovery: 'link',
}
const sections = {
  summary,
  findings: {
    total: 3,
    items: [
      finding(
        'link_broken',
        'Broken internal link',
        'error',
        'Das Ziel des Links ändern oder den Link entfernen.',
        { count: 2, requested: '/ratgeber/schuhweite-messen', excerpt: 'Schuhweite richtig messen' },
      ),
      finding(
        'title_duplicate',
        'Duplicate title',
        'warning',
        'Einen eigenen Titel schreiben, der diese Seite von der anderen unterscheidet.',
      ),
      finding('image_unsized', 'Image without size', 'warning', 'Breite und Höhe angeben.', {
        ...{ count: 14, excepted: true, since: null },
      }),
    ],
  },
  links_in: links(42, [
    ['/', 'Breite Füße', 'navigation'],
    ['/laufschuhe', 'Laufschuhe für breite Füße', 'content'],
    ['/ratgeber/schuhweite', null, 'content'],
  ]),
  links_out: links(2, [
    ['/laufschuhe', 'Alle Laufschuhe', 'navigation'],
    ['/impressum', 'Impressum', 'footer'],
  ]),
  search: {
    ...{ period, clicks: 1240, clicksBefore: 1105, impressions: 38_400, impressionsBefore: 41_200 },
    ...{ ctr: 3.2, position: 6.4, queriesTotal: 87 },
    queries: [
      { query: 'laufschuhe breite füße', clicks: 412, impressions: 8800, position: 4.1 },
      { query: 'laufschuhe weit', clicks: 188, impressions: 5200, position: 7.8 },
      { query: 'joggingschuhe breite füße damen', clicks: 96, impressions: 3900, position: 9.2 },
    ],
  },
  index: {
    ...{ status: 'indexed', verdict: 'PASS', checkedAt: at, crawledAt: '2026-12-19T22:00:00.000Z' },
    ...{ googleCanonical: null, change: null },
  },
  visitors: {
    ...{ period, unit: 'visits', value: 2310, before: 2490, entries: 1620, exits: 1180 },
    ...{ bounceRate: 41.3, seconds: 74, conversions: 38, fromAi: 22 },
    channels: [
      { channel: 'organicsearch', visits: 1410 },
      { channel: 'direct', visits: 520 },
      { channel: 'Newsletter', visits: 380 },
    ],
  },
  behavior: {
    ...{ views: 2980, reached: { 25: 88, 50: 61, 75: 34, 100: 12 }, clicks: 1870, dead: 64, rage: 3 },
    targets: 12,
    ...{ hint: 'scroll', advice: null, clicked: [{ target: 'Größe wählen', count: 740 }] },
  },
  keywords: {
    ...{ total: 2, period },
    items: [
      {
        ...keyword(1, 'laufschuhe breite füße', 4, 2900),
        before: 7,
        beforeDay: '2026-11-21',
        tracked: true,
      },
      { ...keyword(2, 'laufschuhe weit', 8, 1300), before: 8, beforeDay: '2026-11-19', tracked: false },
    ],
  },
  rankings: {
    ...{ total: 1, period },
    items: [{ ...keyword(1, 'laufschuhe breite füße', 4, 2900), change: 3, flags: ['urlChanged'] }],
  },
}
const answered = (data: object, more?: object) => ({
  ...frame,
  data: { run, page: { id: id(2), path: '/laufschuhe/breite-fuesse' }, sections: data },
  ...{ asOf: at, source: 'mixed', ...more },
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/audits/24/pages/' + id(2),
})
const lab = (score: number, factor: number) => ({
  ...{ score, ttfb: 180 * factor, fcp: 900 * factor, lcp: 1700 * factor, cls: 0.04, tbt: 95 * factor },
  ...{ requests: 64, lcpElement: null, measuredAt: at, bytes: 1_480_000 },
  diagnostics: { renderBlocking: [], cache: [], images: [] },
})
const loaded: Record<string, unknown> = {
  performance: { mobile: lab(62, 2), desktop: lab(94, 1) },
  chrome_speed: { from: '2026-11-25', to: '2026-12-22', lcp: 2412, inp: 236, cls: 0.12 },
  meta: {
    ...{ title: 'Laufschuhe für breite Füße | Laufschuhe Profi', titles: 1, titleChars: 45 },
    ...{ description: null, descriptions: 0, descriptionChars: null },
    ...{ h1: 1, viewport: true, refresh: false, encoding: false },
  },
  route: ['/', '/laufschuhe', '/laufschuhe/breite-fuesse'].map((path, n) => ({
    urlId: id(40 + n),
    path,
  })),
  history: [
    { auditId: id(50), at: earlier('11'), differs: ['title'], status: 200, findings: 2 },
    { auditId: id(51), at: earlier('10'), differs: null, status: null, findings: null },
  ],
  findings: sections.findings,
}

const tool = 'page_details'
const url = 'https://laufschuhe-profi.example/laufschuhe/breite-fuesse'
export const cases: Record<string, Sample> = {
  seite: { tool, input: { url, language: 'de' }, answered: answered(sections) },
  luecken: {
    tool,
    input: { url },
    answered: answered(
      {
        ...sections,
        summary: {
          ...summary,
          status: 404,
          indexability: 'error',
          depth: null,
          warnings: 0,
          linksIn: 0,
        },
        findings: {
          total: 1,
          items: [finding('http_error', 'Page returned an error', 'error', 'Restore it.')],
        },
        ...{ search: null, visitors: null, behavior: null, index: null },
        ...{ keywords: { total: 0, period, items: [] }, rankings: null, links_in: links(0, []) },
      },
      {
        missing: [
          { fields: ['sections.search', 'sections.index'], reason: 'not_connected' },
          { fields: ['sections.visitors', 'sections.behavior'], reason: 'not_connected' },
          { fields: ['sections.rankings'], reason: 'no_right' },
        ],
      },
    ),
  },
  teil: {
    tool,
    input: { url, sections: ['performance', 'chrome_speed'], language: 'de' },
    answered: answered({ performance: loaded.performance, chrome_speed: loaded.chrome_speed }),
  },
}
export const answers = (input: Record<string, unknown>) => {
  if (input.action === 'recheck') return { ...frame, data: { runId: id(60), pageLimit: 1 } }
  if (input.action === 'create')
    return { ...frame, data: { task: id(61), number: 57, status: 'created' } }
  if (input.view === 'progress')
    return {
      ...frame,
      data: {
        ...{ runId: id(60), state: 'completed', reason: null, auditId: id(62), pageLimit: 1 },
        ...{ checked: 1, queued: 0, errors: 0, failed: 0, pagesPerMinute: null },
        ...{ startedAt: at, lastPageAt: at },
      },
    }
  if (input.view === 'rule') {
    const fix = 'Die Seite wiederherstellen oder auf eine passende Seite weiterleiten.'
    return { ...frame, data: { rule: { fix }, items: [] } }
  }
  const [name = ''] = Array.isArray(input.sections) ? (input.sections as string[]) : []
  return answered(name in loaded ? { [name]: loaded[name] } : sections)
}
