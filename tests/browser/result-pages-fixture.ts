import { randomUUID } from 'node:crypto'
import type { Route } from 'playwright'
import { PageProfile, type PageSign } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { comparedPages } from '@crawlfoundry/core/result-comparison'
import {
  ComparisonTaskCreated,
  OwnPages,
  ResultComparison,
  ResultCourse,
  ResultOrder,
  ResultPage,
  ResultPages,
  ResultQuote,
  ResultsRemoved,
  ResultWish,
  type ResultSubject,
} from '@crawlfoundry/contracts/result-pages'

// Test double of the result pages of one website: phrases with a chosen number of results, a
// price preview, a purchase that arrives with the second look, and the trash.
const place = { market: 'DE', language: 'de', device: 'desktop', location: null } as const
type Subject = Omit<ResultSubject, 'phrase'> & { phrase: string }
type Kept = Subject & {
  hits: number
  position: number | null
  at: number
  keywordId: string | null
  course: (number | null)[]
}
const rivals = [
  ['pflanzenhof.example', 'Hochbeete kaufen: Holz, Metall und Kunststoff', '/hochbeete/'],
  ['mein-hochbeet.example', 'Hochbeet online bestellen, Lieferung in fünf Tagen', '/shop/'],
  ['holzbau-nord.example', 'Hochbeete aus Lärche vom Hersteller', '/produkte/hochbeete-laerche'],
  ['beetundbalkon.example', 'Hochbeet Shop: 140 Modelle im Vergleich', '/hochbeet'],
  ['gartenratgeber.example', 'Welches Hochbeet ist das richtige?', '/ratgeber/hochbeet-kaufen'],
  ['hortus24.example', 'Hochbeete für Garten, Terrasse und Balkon', '/garten/hochbeete'],
  ['testurteil.example', 'Hochbeet Test: zwölf Modelle geprüft', '/test/hochbeet'],
] as const
const day = 86400000

// The other results of every phrase with the figures of their pages, shop pages and guides.
const shared = 'hochbeet lärche holz deckel maße lieferung montage versand bauhöhe garantie preis'
const shop = 'kesseldruckimprägniert stecksystem liefertermin aufbauservice noppenfolie wühlmausgitter'
const guide = 'befüllung standort schichten erde kompost bewässerung pflanzplan'
type Figures = readonly [
  ...[host: string, words: number, headings: number, internal: number, external: number],
  ...[kind: 'offer' | 'guide', sign: PageSign, authority: number | null, terms: string],
]
const figures: Figures[] = [
  ['pflanzenhof.example', 1480, 14, 96, 2, 'offer', 'product_data', 41, shared + ' ' + shop],
  ['mein-hochbeet.example', 920, 9, 74, 0, 'offer', 'cart_button', 28, shared + ' ' + shop],
  ['holzbau-nord.example', 1210, 11, 58, 3, 'offer', 'path_words', 33, shared + ' ' + shop],
  ['beetundbalkon.example', 1650, 17, 141, 4, 'offer', 'price_list', 52, shared + ' ' + shop],
  ['gartenratgeber.example', 3900, 31, 47, 22, 'guide', 'article_data', 44, shared + ' ' + guide],
  ['hortus24.example', 1390, 12, 118, 1, 'offer', 'product_data', null, shared + ' ' + shop],
  ['testurteil.example', 4260, 28, 39, 35, 'guide', 'publish_date', 61, shared + ' ' + guide],
  ['selbermachen.example', 3350, 26, 52, 18, 'guide', 'path_words', 47, shared + ' ' + guide],
  ['gruenkraft.example', 1530, 13, 88, 2, 'offer', 'cart_button', 30, shared + ' ' + shop],
]
const unread: Figures = ['terrassenbau-sued.example', 0, 0, 0, 0, 'offer', 'none', null, 'x']
const headings = {
  offer: ['Hochbeete aus Holz', 'Größen und Bauhöhe', 'Lieferung und Montage', 'Welche Folie passt?'],
  guide: ['Welches Hochbeet passt?', 'Der richtige Standort', 'Schichten und Erde', 'Womit befüllen?'],
}
// The kind of the own page, how many pages are read so far, and which one is compared.
export type Compared = { kind: 'offer' | 'guide' | 'other'; url: string; at: number; read: number }
function compared(domain: string, entry: Compared, position: number | null) {
  const outline = (kind: 'offer' | 'guide', times: number) =>
    Array.from({ length: times * 4 }, (_, i) => ({
      level: i === 0 ? 1 : i % 4 === 3 ? 3 : 2,
      text: headings[kind][i % 4] + (i > 3 ? ` (${Math.floor(i / 4) + 1})` : ''),
    }))
  const own = PageProfile.parse({
    ...{ title: 'Hochbeete vom Fachmann', words: 640, headings: 6, internalLinks: 38 },
    ...{ externalLinks: 1, outline: outline('offer', 1), kind: entry.kind },
    terms: 'hochbeet holz garten preis versand'.split(' '),
    sign: entry.kind === 'other' ? 'mixed' : 'product_data',
  })
  // One page nobody could read stands among them. The own one leaves nine others.
  const others = figures.toSpliced(6, 0, unread).slice(0, position === null ? 10 : 9)
  const pages = [
    {
      ...{ place: 0, position, host: domain, url: entry.url, facts: own, reason: null },
      state: entry.read > 0 ? ('read' as const) : ('waiting' as const),
    },
    ...others.map((other, i) => {
      const [host, words, count, internalLinks, externalLinks, kind, sign, , terms] = other
      const reached = i + 1 < entry.read
      const facts = PageProfile.parse({
        ...{ title: host, words, headings: count, internalLinks, externalLinks, kind, sign },
        ...{ outline: outline(kind, i === 0 ? 6 : 2), terms: terms.split(' ') },
      })
      const read = reached && other !== unread
      return {
        ...{ place: i + 1, position: i + 1 + Number(position !== null && i + 1 >= position), host },
        url: `https://${host}/${kind === 'guide' ? 'ratgeber/hochbeet' : 'hochbeete'}/`,
        ...{ facts: read ? facts : null, reason: reached && !read ? ('robots' as const) : null },
        state: read ? ('read' as const) : reached ? ('unreachable' as const) : ('waiting' as const),
      }
    }),
  ]
  const authority = new Map<string, number>([[domain, 19]])
  for (const [host, , , , , , , score] of figures) if (score !== null) authority.set(host, score)
  return comparedPages(pages, authority)
}

export function resultPages(workspaceId: string, release: string, domain: string) {
  const start = Date.now()
  const kept: Kept[] = []
  const add = (phrase: string, hits: number, position: number | null, more: Partial<Kept> = {}) =>
    kept.push({
      ...place,
      ...{ phrase, hits, position, at: start - kept.length * 3 * 3600000 },
      ...{ keywordId: null, course: [14, 12, 12, 9, 9, null, 8, 7, 7, 5, 4, position] },
      ...more,
    })
  add('hochbeet kaufen', 10, 4, { keywordId: randomUUID() })
  add('hochbeet lärche mit deckel und bewässerung für den balkon', 11, 2)
  add('hochbeet bausatz', 9, null, { course: [64, 58, null, null, 41, 38, 33, 27, 21, 18, 15, 13] })
  add('gartencenter münchen', 20, 7, { location: 'Munich,Bavaria,Germany', device: 'mobile' })
  add('balkonkasten bepflanzen', 0, null, { course: [] })
  const more = ['pflanzkübel', 'rasenkante', 'gartenhaus', 'gewächshaus', 'komposter', 'pergola']
  for (const word of more)
    for (const kind of ['kaufen', 'holz', 'metall']) add(word + ' ' + kind, 10, (kept.length % 9) + 1)
  const fake = {
    kept,
    // What the server was asked, by path.
    asked: [] as { path: string; body: Record<string, unknown>; key: string | null }[],
    blocked: null as 'limit' | 'balance' | null,
    // Phrases a purchase brings, and whether they have arrived.
    ordered: [] as { id: string; kind: 'serps' | 'serp_history'; subjects: Subject[]; looks: number }[],
    // Looks of the browser until a purchase has arrived.
    patience: 1,
    quoted: new Map<string, { kind: 'serps' | 'serp_history'; subjects: Subject[] }>(),
    trash: new Map<string, Kept>(),
    // Phrases whose course is stored.
    courses: new Set<string>(),
    // The newest comparison by phrase. Each look of the browser reads that many pages.
    comparisons: new Map<string, Compared>(),
    pace: 11,
    // The answer to the next task.
    task: 'created' as 'created' | 'same' | 'dismissed',
    compare: (phrase: string, entry: Partial<Compared> = {}) =>
      fake.comparisons.set(keyOf({ ...place, phrase }), {
        ...{ kind: 'offer', url: `https://${domain}/hochbeete/`, at: start, read: 11 },
        ...entry,
      }),
    handle,
  }
  const keyOf = ({ phrase, market, language, device, location }: Subject) =>
    JSON.stringify([normalize(phrase), market, language, device, location])
  for (const row of kept.slice(0, 2)) fake.courses.add(keyOf(row))
  const find = (subject: Subject) => fake.kept.find((row) => keyOf(row) === keyOf(subject))
  const waiting = () =>
    fake.ordered.filter(({ kind, looks }) => kind === 'serps' && looks < fake.patience)
  const plain = ({ phrase, market, language, device, location }: Subject) => ({
    ...{ phrase, market, language, device, location },
  })
  const town = (subject: Subject) => ({ town: subject.location ? 'München' : null })
  function page(subject: Subject) {
    const row = find(subject)
    const running = waiting().some(({ subjects }) =>
      subjects.some((entry) => keyOf(entry) === keyOf(subject)),
    )
    const count = row?.hits ?? 0
    const results = Array.from({ length: count }, (_, i) => {
      const [host, title, path] = rivals[i % rivals.length] ?? rivals[0]
      return row?.position === i + 1
        ? {
            ...{ position: i + 1, host: domain, own: true, title: 'Hochbeete vom Fachmann' },
            url: `https://${domain}/hochbeete/`,
          }
        : {
            ...{ position: i + 1, host, own: false, title: i === 5 ? null : title },
            url: i === 7 ? null : `https://${host}${path}`,
          }
    })
    return ResultPage.parse({
      workspaceId,
      subject: plain(subject),
      ...town(subject),
      keywordId: row?.keywordId ?? null,
      lookupId: row ? randomUUID() : null,
      measuredAt: row?.at ?? null,
      position: row?.position ?? null,
      depth: row ? Math.max(10, count) : 0,
      expired: false,
      types: count
        ? ['ai_overview', 'people_also_ask', 'images', 'popular_products', 'related_searches']
        : [],
      results,
      questions: count
        ? [
            'Welches Holz ist am besten für ein Hochbeet?',
            'Wie teuer ist ein gutes Hochbeet?',
            'Was kommt unten in ein Hochbeet?',
            ...(count > 10
              ? ['Wie lange hält ein Hochbeet aus Lärche?', 'Braucht ein Hochbeet Folie?']
              : []),
          ]
        : [],
      related: count
        ? ['hochbeet holz', 'hochbeet mit deckel', 'hochbeet günstig', 'hochbeet terrasse']
        : [],
      course: (row?.course ?? []).map((position, i, all) => ({
        ...{
          at: Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - (all.length - 1 - i), 1),
        },
        position,
      })),
      running,
    })
  }
  // Months on which nobody looked, counted back from the newest one.
  const blank = new Set([9, 10])
  function course(subject: Subject) {
    const row = find(subject)
    const now = new Date()
    const months = Array.from({ length: 12 }, (_, i) => {
      const at = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (11 - i), 3)
      const stored = !!row && fake.courses.has(keyOf(subject)) && !blank.has(11 - i)
      return {
        ...{ month: new Date(at).toISOString().slice(0, 7), at: stored ? at : null },
        archive: stored && i < 8,
      }
    })
    const known = months.some(({ at }) => at !== null)
    const wave = (host: number, i: number) => {
      const place = 1 + ((host * 7 + Math.round(Math.sin((host + 1) * i * 0.6) * 2) + 24) % 12)
      return months[i]?.at === null || place > 10 ? null : place
    }
    const taken = months.map(() => new Set<number>())
    const once = (place: number | null, i: number) => {
      if (place === null || taken[i]?.has(place)) return null
      taken[i]?.add(place)
      return place
    }
    const own = months.map(({ at }, i) =>
      at === null ? null : once(row?.course.length ? (row.course[i] ?? null) : null, i),
    )
    const names = [
      ...rivals.map(([host]) => host),
      ...['baumarkt', 'gruenkraft', 'landlust-forum', 'gartenmagazin', 'terrassenbau-sued'],
      ...['selbermachen', 'holz-und-hof', 'stadtgarten', 'beetfreunde', 'das-lange-wort-gartencenter'],
    ].map((name) => (name.includes('.') ? name : name + '.example'))
    return ResultCourse.parse({
      workspaceId,
      subject: plain(subject),
      ...town(subject),
      keywordId: row?.keywordId ?? null,
      months,
      sites: known
        ? [
            { host: domain, own: true, positions: own },
            ...names.map((host, n) => ({
              ...{ host, own: false },
              positions: months.map((_, i) => once(wave(n, i), i)),
            })),
          ]
        : [],
      running: fake.ordered.some(
        ({ kind, looks, subjects }) =>
          kind === 'serp_history' &&
          looks < fake.patience &&
          subjects.some((entry) => keyOf(entry) === keyOf(subject)),
      ),
    })
  }
  function comparison(subject: Subject) {
    const row = find(subject)
    const entry = fake.comparisons.get(keyOf(subject))
    const results = page(subject).results
    const position = row?.position ?? null
    const total = position === null ? 11 : 10
    const done = Math.min(total, entry?.read ?? 0)
    return ResultComparison.parse({
      ...{ workspaceId, subject: plain(subject), ...town(subject) },
      source:
        row && results.length
          ? { measuredAt: row.at, url: results.find(({ own }) => own)?.url ?? null, position }
          : null,
      comparison: entry
        ? {
            ...{ id: randomUUID(), state: done < total ? 'running' : 'complete', url: entry.url },
            ...{ position, measuredAt: row?.at ?? entry.at, startedAt: entry.at },
            ...{ finishedAt: done < total ? null : entry.at + 40000, done, total },
            ...compared(domain, entry, position),
          }
        : null,
    })
  }
  const audited = ['/hochbeete/', '/hochbeete/laerche/', '/ratgeber/hochbeet-befuellen/', '/']
  async function handle(route: Route) {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/result-pages\//, '')
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
    fake.asked.push({ path, body, key: request.headers()['idempotency-key'] ?? null })
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, headers: { 'X-Crawl-Release': release }, json: data })
    const subjects = (body.subjects ?? []) as Subject[]
    if (path === 'list') {
      const search = normalize(String(body.search))
      const found = fake.kept
        .filter(({ phrase }) => normalize(phrase).includes(search))
        .sort((a, b) => b.at - a.at)
      return json(
        ResultPages.parse({
          workspaceId,
          total: found.length,
          rows: found.map((row) => ({
            ...plain(row),
            ...town(row),
            ...{ measuredAt: row.at, position: row.position, depth: Math.max(10, row.hits) },
          })),
          running: waiting()
            .flatMap(({ subjects }) => subjects)
            .filter((subject) => !find(subject))
            .map((subject) => ({ ...plain(subject), ...town(subject) })),
        }),
      )
    }
    if (path === 'page') return json(page(body as Subject))
    if (path === 'course') return json(course(body as Subject))
    if (path === 'comparison') {
      const entry = fake.comparisons.get(keyOf(body as Subject))
      if (entry) entry.read = Math.min(11, entry.read + fake.pace)
      return json(comparison(body as Subject))
    }
    if (path === 'comparison/start') {
      const subject = body.subject as Subject
      const url = typeof body.url === 'string' ? body.url : page(subject).results.find((r) => r.own)?.url
      if (!url) throw new Error('No own page')
      const kind = url.includes('ratgeber') ? 'guide' : url.endsWith('example/') ? 'other' : 'offer'
      fake.compare(subject.phrase, { ...{ url, kind }, at: Date.now(), read: 0 })
      return json(comparison(subject), 202)
    }
    if (path === 'comparison/task')
      return json(
        ComparisonTaskCreated.parse({ workspaceId, status: fake.task, packageId: randomUUID() }),
      )
    if (path === 'own-pages') {
      const search = String(body.search)
      return json(
        OwnPages.parse({
          workspaceId,
          pages: audited
            .filter((path) => path.includes(search))
            .map((path) => ({
              ...{ url: `https://${domain}${path}`, path },
              title: path === '/' ? null : 'Seite ' + path.split('/').at(-2),
            })),
        }),
      )
    }
    if (path === 'export' || path === 'course/export')
      return route.fulfill({
        headers: { 'X-Crawl-Release': release, 'Content-Type': 'text/csv; charset=utf-8' },
        body: 'phrase\r\n',
      })
    if (path === 'remove') {
      const entries = subjects.flatMap((subject) => {
        const row = find(subject)
        if (!row) return []
        const id = randomUUID()
        fake.trash.set(id, row)
        fake.kept.splice(fake.kept.indexOf(row), 1)
        return [id]
      })
      return json(ResultsRemoved.parse({ workspaceId, entries }))
    }
    if (path === 'restore') {
      for (const id of body.entries as string[]) {
        const row = fake.trash.get(id)
        if (row) fake.kept.push(row)
        fake.trash.delete(id)
      }
      return json(ResultsRemoved.parse({ workspaceId, entries: [] }))
    }
    if (path === 'quotes') {
      const wish = ResultWish.parse(body)
      const { kind, fresh } = wish
      const all = wish.phrases.map((phrase) => ({ ...place, ...plain({ ...place, ...wish, phrase }) }))
      const current = fresh
        ? []
        : all.filter((s) => (kind === 'serps' ? find(s) : fake.courses.has(keyOf(s))))
      const missing = all.filter((subject) => !current.includes(subject))
      const id = randomUUID()
      fake.quoted.set(id, { kind, subjects: missing })
      return json(
        ResultQuote.parse({
          workspaceId,
          payer: 'wallet',
          availableCents: fake.blocked ? 0 : 1840,
          current: {
            count: current.length,
            oldestAt: current.length ? start - day / 2 : null,
          },
          running: 0,
          offer: missing.length
            ? {
                ...{ id, priceVersion: 1, maximumCents: missing.length, expiresAt: Date.now() + 600000 },
                lines: [
                  {
                    item: kind === 'serps' ? 'result_page' : 'result_history',
                    ...{ quantity: missing.length, unitPrice: '0.0042', cents: missing.length },
                  },
                ],
                ...{ supplier: null, blocked: fake.blocked },
              }
            : null,
        }),
      )
    }
    const order = (id: string) => {
      const entry = fake.ordered.find((row) => row.id === id)
      if (!entry) throw new Error('Unknown order')
      const { kind, subjects, looks } = entry
      const done = looks >= fake.patience
      return ResultOrder.parse({
        ...{ workspaceId, id, kind, state: done ? 'completed' : 'running' },
        ...{ requested: subjects.length, delivered: done ? subjects.length : 0 },
        ...{ chargedCents: done ? subjects.length : null, issue: null },
      })
    }
    if (path === 'orders') {
      const id = String(body.id)
      const quoted = fake.quoted.get(id)
      if (!quoted) throw new Error('Unknown offer')
      fake.ordered.push({ id, ...quoted, looks: 0 })
      return json(order(id), 202)
    }
    const id = path.replace('orders/', '')
    const entry = fake.ordered.find((row) => row.id === id)
    if (entry && ++entry.looks === fake.patience)
      for (const subject of entry.subjects) {
        if (entry.kind === 'serp_history') {
          fake.courses.add(keyOf(subject))
          continue
        }
        const old = find(subject)
        if (old) old.at = Date.now()
        else
          fake.kept.push({
            ...subject,
            ...{ hits: 10, position: 3, at: Date.now(), keywordId: null, course: [3] },
          })
      }
    return json(order(id))
  }
  return fake
}
