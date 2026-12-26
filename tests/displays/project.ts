import type {
  AreaOverview,
  Figure,
  ProjectContext,
  PurchasedData,
  Purchases,
} from '@crawlfoundry/contracts/agent/sites'
import { frame } from './purchase.ts'

const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const updatedAt = '2026-12-18T09:00:00.000Z'
const entry = (n: number, title: string, text: string, confirmed = true) => ({
  id: id(n),
  title,
  text,
  shortened: false,
  confirmed,
  origin: null,
  validUntil: null,
  updatedAt,
})
export const context: ProjectContext = {
  website: {
    id: frame.site?.id ?? id(0),
    domain: 'laufschuhe-profi.example',
    name: 'Laufschuhe Profi',
    market: 'DE',
    language: 'de',
    archived: false,
    customer: 'Sporthaus Winter GmbH',
    organization: 'Agentur Nordlicht',
  },
  brand: {
    name: 'Laufschuhe Profi',
    offer: 'Laufschuhe mit Laufanalyse im Laden und Beratung am Telefon, Versand am selben Tag',
    audience: 'Menschen, die mit dem Laufen anfangen, und Vereine aus Norddeutschland',
    tone: 'Freundlich und fachlich, per Du, ohne Superlative',
    shortened: false,
    updatedAt,
  },
  goals: [
    entry(
      1,
      'Mehr Beratungstermine',
      'Bis Juni 2027 sollen 40 Termine im Monat über die Website kommen.',
    ),
    entry(2, 'Trailrunning als zweites Standbein', 'Eigene Ratgeber und eine Kategorie bis März.'),
  ],
  rules: [
    entry(
      3,
      'Keine Heilversprechen',
      'Schuhe lindern keine Krankheiten. Bei Schmerzen auf Ärzte verweisen.',
    ),
    entry(4, 'Preise nie im Text nennen', 'Preise ändern sich täglich und stehen nur am Produkt.'),
    entry(5, 'Marken richtig schreiben', 'Schreibweise der Hersteller übernehmen.', false),
    entry(
      6,
      'Kein Vergleich mit Versandhändlern',
      'Der Kunde möchte keine Namen von Wettbewerbern im Text.',
    ),
    entry(7, 'Bilder nur aus dem eigenen Laden', 'Keine Bilder aus Datenbanken.'),
  ],
  decisions: [
    entry(
      8,
      'Städteseiten werden nicht gebaut',
      'Beschlossen am 03.12.2026, weil es nur einen Laden gibt.',
    ),
  ],
  facts: [entry(9, 'Der Laden steht in Kiel', 'Seit 2009, mit eigener Laufbahn im Keller.')],
  purchased: { current: 3, partly: 1, outdated: 1, nextOutdatedAt: '2027-01-04T00:00:00.000Z' },
  data: [
    { kind: 'keyword_metrics', known: 1284, total: 1530, newest: '2026-12-19T08:00:00.000Z' },
    { kind: 'keyword_positions', known: 210, total: 1530, newest: '2026-12-24T05:00:00.000Z' },
  ],
  rights: {
    sites: ['read'],
    keywords: ['read', 'write', 'buy'],
    knowledge: ['read', 'write'],
    content: ['read'],
    rankings: ['read', 'buy'],
    audit: ['read', 'run'],
  },
}
const figure = (
  name: string,
  value: number | null,
  previous: number | null = null,
  unit: Figure['unit'] = 'count',
) => ({
  name,
  value,
  previous,
  unit,
})
const area = (
  name: AreaOverview['area'],
  figures: Figure[],
  missing?: AreaOverview['missing'],
  step: NonNullable<AreaOverview['next']>['step'] | null = null,
) => ({
  area: name,
  figures,
  asOf: figures.length ? '2026-12-24T05:00:00.000Z' : null,
  source: 'mixed' as const,
  ...(missing && { missing }),
  ...(step && { next: { step, link: `https://app.example/o/nordlicht/w/laufschuhe/${name}/1` } }),
  link: missing === 'no_right' ? null : `https://app.example/o/nordlicht/w/laufschuhe/${name}`,
})
export const overview: { areas: AreaOverview[] } = {
  areas: [
    area('search_console', [figure('clicks', 12840, 11210), figure('impressions', 482300, 511900)]),
    area('visitors', [figure('visits', 18420, 16900), figure('views', 51280, 50110)]),
    area('rankings', [
      figure('visibility', 23.4, 21.9, 'percent'),
      figure('average_position', 14.2, 15.8, 'position'),
      figure('watched_keywords', 210),
    ]),
    area('keywords', [
      figure('keywords', 1530),
      figure('search_volume', 1284000),
      figure('top3', 18, 21),
      figure('top10', 74, 66),
    ]),
    area(
      'audit',
      [figure('health_score', 82, 76, 'score'), figure('errors', 14, 31), figure('warnings', 122, 118)],
      undefined,
      'review',
    ),
    area('ai_visibility', [], 'not_measured', 'measure'),
    area('local', [], 'no_right'),
    area('backlinks', [
      figure('linking_domains', 412, 409),
      figure('links', 3180, null),
      figure('authority', null, null, 'score'),
    ]),
  ],
}
const bought = (
  area: PurchasedData['area'],
  kind: PurchasedData['kind'],
  more: Partial<PurchasedData>,
): PurchasedData => ({
  ...{ area, kind, domain: null, part: null, detail: null, market: 'DE', language: 'de' },
  ...{ device: null, count: 0, current: more.count ?? 0, state: 'current' },
  ...{ measuredAt: '2026-12-19T08:00:00.000Z', freshUntil: '2027-01-18T08:00:00.000Z' },
  ...more,
})
const purchases: Purchases = {
  hidden: [{ area: 'backlinks', reason: 'no_right' }],
  items: [
    bought('keywords', 'keyword_positions', { device: 'mobile', count: 210 }),
    bought('keywords', 'keyword_metrics', { count: 1284, current: 1190, state: 'partly' }),
    bought('domains', 'domain_data', {
      ...{ domain: 'schuhriese.example', part: 'keyword_gap', detail: 'laufschuhe-profi.example' },
      ...{ count: 1000, freshUntil: '2027-01-04T00:00:00.000Z' },
    }),
    bought('domains', 'domain_data', {
      ...{ domain: 'schuhriese.example', part: 'pages', count: 400, current: 0, state: 'outdated' },
      ...{ measuredAt: '2026-08-02T00:00:00.000Z', freshUntil: '2026-11-02T00:00:00.000Z' },
    }),
    bought('local', 'local_grid', { detail: 'Laden Kiel', count: 6 }),
    bought('ai_visibility', 'ai_answers', { detail: 'chatgpt_app', count: 12 }),
    bought('ai_visibility', 'ai_check', { detail: 'Wo kaufe ich Laufschuhe in Kiel?', count: 4 }),
    bought('audit', 'crawl', {
      ...{ domain: 'laufschuhe-profi.example', market: null, language: null, count: 480, current: 0 },
      ...{ freshUntil: null, state: 'measured_again' },
    }),
  ],
}
const link = 'https://app.example/o/nordlicht/w/laufschuhe/knowledge'
const period = { from: '2026-11-26', to: '2026-12-25', compare: null, interval: null }
const asOf = '2026-12-24T05:00:00.000Z'
export const cases = {
  kontext: {
    tool: 'project_context',
    answered: { ...frame, asOf, source: 'mixed', link, data: context },
  },
  leer: {
    tool: 'project_context',
    answered: {
      ...frame,
      source: 'mixed',
      link,
      missing: [{ fields: ['data'], reason: 'no_right' }],
      data: {
        ...context,
        website: { ...context.website, name: null, customer: null },
        brand: null,
        goals: [],
        rules: [],
        decisions: [],
        facts: [],
        data: [],
        purchased: null,
        rights: { sites: ['read'], knowledge: ['read'] },
      },
    },
  },
  gekauft: {
    tool: 'project_context',
    input: { view: 'purchases' },
    answered: {
      ...{ ...frame, source: 'purchased', asOf: '2026-12-19T08:00:00.000Z', data: purchases },
      ...{ page: { next: null, total: 8 }, link: null },
    },
  },
  zahlen: {
    tool: 'sites_overview',
    input: { period: '1m', compare: 'previous' },
    answered: { ...frame, asOf, period, source: 'mixed', link, data: overview },
  },
}
