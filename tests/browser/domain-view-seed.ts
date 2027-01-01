import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { DomainReportDocument, LinkReportDocument } from '@crawlfoundry/contracts/market-reports'

// Saved market modules of the domain profile for the domain overview: ranked
// keywords, key figures, a monthly history, top pages, competitors, keyword
// gaps and a link summary. The values are synthetic and fixed by a seed, never
// supplier answers.
const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
export const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const

function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const topics = [
  'rosen',
  'hochbeet',
  'saatgut',
  'tomaten',
  'balkon',
  'kompost',
  'kräuter',
  'rasen',
  'obstbaum',
  'teich',
]
const words = [
  'pflanzen',
  'kaufen',
  'anleitung',
  'winterfest',
  'düngen',
  'schneiden',
  'set',
  'bio',
  'tipps',
  'test',
]
const intents = ['informational', 'commercial', 'transactional', 'navigational'] as const
const serp = [
  'ai_overview',
  'people_also_ask',
  'featured_snippet',
  'images',
  'video',
  'shopping',
  'local_pack',
] as const

function month(offset: number, today: string) {
  const [y, m] = today.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1 - offset, 1)).toISOString().slice(0, 10)
}
function monthEnd(offset: number, today: string) {
  const [y, m] = today.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - offset, 0)).toISOString().slice(0, 10)
}

export type Profile = {
  domain: string
  // Areas that fetched the domain themselves. Without domainOverview the domain
  // overview shows its start view.
  opened?: ('domainOverview' | 'backlinks' | 'competitors' | 'keywordResearch')[]
  scale: number
  seed: number
  // Days before today of each module. Missing modules are left out.
  ages: Partial<
    Record<
      | 'ranked'
      | 'totals'
      | 'history'
      | 'pages'
      | 'rivals'
      | 'gap'
      | 'linkTotals'
      | 'anchors'
      | 'referrers'
      | 'linkPages'
      | 'linkHistory'
      | 'linkDays'
      | 'linkChanges',
      number
    >
  >
  rivals?: string[]
  emptyPages?: boolean
  noVolume?: boolean
  brand?: string
}

export function profileDocs(p: Profile, now = Date.now()) {
  const r = random(p.seed)
  const day = (age: number) => iso(now - age * dayMs)
  const docs: {
    kind: 'domainSnapshot' | 'domainReport' | 'linkReport'
    title: string
    body: unknown
  }[] = []
  const base = { domain: p.domain, market, partial: false, delivery: 'purchase' as const }
  const url = (path: string) => 'https://' + p.domain + path
  const paths = [
    '/',
    '/shop/',
    '/ratgeber/rosen-schneiden/',
    '/ratgeber/hochbeet-anlegen/',
    '/shop/saatgut/',
    '/magazin/',
    '/magazin/kompost/',
    '/shop/tomaten/',
    '/ratgeber/',
    '/kontakt/',
    '/magazin/rasen-pflege/',
    '/shop/obstbaeume/',
  ]
  const phrases = [...new Set(topics.flatMap((t) => words.map((w) => t + ' ' + w)))]
  const rows = phrases.slice(0, Math.round(60 + 60 * p.scale)).map((phrase, i) => {
    const position = Math.max(1, Math.min(60, Math.round(1 + r() ** 1.6 * 59)))
    const volume = Math.round(10 ** (1 + r() * 3.2))
    const branded = !!p.brand && i % 17 === 0
    const ctr = position <= 3 ? 0.2 : position <= 10 ? 0.05 : 0.005
    const state = (['new', 'up', 'down', 'same', 'same'] as const)[Math.floor(r() * 5)]!
    const types = serp.filter(() => r() < 0.28)
    const pageRank = Math.round(80 + r() * 260)
    return {
      phrase: branded ? p.brand + ' ' + phrase : phrase,
      organic: [
        {
          position,
          absolute: position + Math.floor(r() * 3),
          url: url(paths[Math.floor(r() * paths.length)]!),
          authority: { name: 'Page rank', value: pageRank, max: 1000 },
          change:
            state === 'new'
              ? { state }
              : {
                  state,
                  previous: Math.max(
                    1,
                    Math.min(250, position + (state === 'up' ? 3 : state === 'down' ? -2 : 0) + 2),
                  ),
                },
          links: { links: Math.round(r() * 80), domains: Math.round(r() * 20), rank: pageRank },
        },
      ],
      stats: {
        volume: p.noVolume ? 0 : volume,
        difficulty: Math.round(r() * 90),
        competition: Math.round(r() * 100),
        cpc: { minor: Math.round(20 + r() * 300), currency: 'EUR' as const },
        intent: intents[Math.floor(r() * intents.length)]!,
        trend: [],
      },
      traffic: p.noVolume ? 0 : Math.round(volume * ctr),
      branded,
      serpTypes: types,
      serpLinks: { links: 120, domains: 40, rank: Math.round(220 + r() * 220) },
    }
  })
  const traffic = rows.reduce((s, x) => s + x.traffic, 0)
  const bands = (scale: number) => ({
    pos1: Math.round(4 * scale),
    pos2_3: Math.round(9 * scale),
    pos4_10: Math.round(26 * scale),
    pos11_20: Math.round(31 * scale),
    pos21_30: Math.round(18 * scale),
    pos31_40: Math.round(14 * scale),
    pos41_50: Math.round(10 * scale),
    pos51_100: Math.round(22 * scale),
  })
  if (p.ages.ranked !== undefined)
    docs.push({
      kind: 'domainSnapshot',
      title: 'Rankende Keywords',
      body: DomainSnapshot.parse({
        ...base,
        kind: 'domainSnapshot',
        date: day(p.ages.ranked),
        source: 'Ranked keywords',
        origin: 'snapshot',
        depth: 100,
        total: rows.length,
        traffic,
        rows,
      }),
    })
  const segment = (scale: number) => ({
    keywords: Math.round(134 * scale),
    traffic: Math.round(traffic * scale),
    trafficValueUsd: Math.round(traffic * scale * 0.9),
    ...bands(scale),
    new: Math.round(12 * scale * (0.6 + r())),
    up: Math.round(18 * scale * (0.6 + r())),
    down: Math.round(14 * scale * (0.6 + r())),
    lost: Math.round(9 * scale * (0.6 + r())),
  })
  const report = (age: number, title: string, source: string, value: unknown, total?: number) =>
    docs.push({
      kind: 'domainReport',
      title,
      body: DomainReportDocument.parse({
        ...base,
        kind: 'domainReport',
        date: day(age),
        source,
        ...(total !== undefined && { total }),
        report: value,
      }),
    })
  if (p.ages.totals !== undefined)
    report(p.ages.totals, 'Kennzahlen', 'Domain overview', {
      type: 'totals',
      rows: [
        {
          organic: segment(p.scale),
          paid: {
            keywords: Math.round(14 * p.scale),
            traffic: Math.round(90 * p.scale),
            trafficValueUsd: Math.round(210 * p.scale),
          },
        },
      ],
    })
  if (p.ages.history !== undefined) {
    const months = 18
    report(p.ages.history, 'Verlauf', 'Domain history', {
      type: 'history',
      rows: Array.from({ length: months }, (_, i) => {
        const growth = 0.55 + (0.45 * i) / (months - 1) + Math.sin(i / 2) * 0.06
        return {
          month: month(months - i, iso(now - p.ages.history! * dayMs)),
          organic: segment(p.scale * growth),
          paid: {
            keywords: Math.round(10 * p.scale * growth),
            traffic: Math.round(70 * p.scale * growth),
          },
        }
      }),
    })
  }
  if (p.ages.pages !== undefined)
    report(p.ages.pages, 'Top-Seiten', 'Top pages', {
      type: 'pages',
      rows: (p.emptyPages ? [] : paths).map((path, i) => ({
        url: url(path),
        organic: {
          keywords: Math.round((40 / (i + 1)) * p.scale + 2),
          traffic: Math.round((traffic * 0.5) / (i + 1)),
          trafficValueUsd: Math.round((traffic * 0.4) / (i + 1)),
          pos1: i < 3 ? 2 : 0,
          pos4_10: 6 - Math.min(5, i),
          new: Math.round(r() * 4),
          up: Math.round(r() * 6),
          down: Math.round(r() * 5),
          lost: Math.round(r() * 2),
        },
      })),
    })
  const rivals = p.rivals ?? []
  if (p.ages.rivals !== undefined)
    report(p.ages.rivals, 'Wettbewerber', 'Competitors', {
      type: 'rivals',
      rows: rivals.map((domain, i) => {
        const s = (1.6 - i * 0.18) * p.scale
        return {
          domain,
          intersections: Math.round(70 - i * 7 + r() * 6),
          averagePosition: 6 + i * 2.3,
          ownShared: { organic: { keywords: 60 - i * 6, ...bands(0.5 - i * 0.03) } },
          shared: { organic: { keywords: 60 - i * 6, ...bands(0.42 + (i % 3) * 0.08) } },
          full: { organic: segment(Math.max(0.2, s)) },
        }
      }),
    })
  if (p.ages.gap !== undefined)
    for (const rival of rivals.slice(0, 3))
      report(p.ages.gap, 'Keyword-Lücke ' + rival, 'Keyword gap', {
        type: 'gap',
        rival,
        rows: topics.slice(0, 8).map((t, i) => ({
          phrase:
            t + ' ' + ['vergleich', 'preise', 'online', 'ideen'][i % 4] + ' ' + rival.split('.')[0],
          position: 1 + ((i * 3) % 18),
          url: 'https://' + rival + '/' + t + '/',
          traffic: Math.round(40 + r() * 300),
          stats: {
            volume: Math.round(200 + r() * 4000),
            difficulty: Math.round(r() * 80),
            competition: null,
            cpc: null,
            intent: intents[i % 4]!,
            trend: [],
          },
        })),
      })
  const links = (age: number, title: string, source: string, value: unknown) =>
    docs.push({
      kind: 'linkReport',
      title,
      body: LinkReportDocument.parse({
        ...base,
        kind: 'linkReport',
        date: day(age),
        source,
        report: value,
      }),
    })
  const distribution = (names: string[]) =>
    names.map((name, i) => ({ name, count: Math.round((names.length - i) * 18 * p.scale + r() * 9) }))
  if (p.ages.linkTotals !== undefined)
    links(p.ages.linkTotals, 'Linkprofil', 'Link overview', {
      type: 'linkTotals',
      rows: [
        {
          links: Math.round(2400 * p.scale),
          rank: Math.round(180 + 240 * p.scale),
          domains: Math.round(210 * p.scale),
          nofollowDomains: Math.round(60 * p.scale),
          pages: Math.round(1600 * p.scale),
          nofollow: Math.round(820 * p.scale),
          first: '2019-04-02',
          broken: Math.round(12 * p.scale),
          brokenPages: 3,
          tlds: distribution(['de', 'com', 'at', 'ch', 'org', 'net', 'eu']),
          platforms: distribution(['blogs', 'cms', 'news', 'forum']),
          attributes: distribution(['nofollow', 'ugc', 'sponsored', 'noopener']),
          types: distribution(['anchor', 'image', 'redirect', 'canonical']),
          countries: distribution(['DE', 'AT', 'CH', 'US', 'NL', 'FR']),
          ips: Math.round(190 * p.scale),
          subnets: Math.round(150 * p.scale),
          spam: 14,
        },
      ],
    })
  if (p.ages.anchors !== undefined)
    links(p.ages.anchors, 'Ankertexte', 'Anchors', {
      type: 'anchors',
      rows: [
        p.domain,
        p.brand ?? 'Gartenshop',
        'hier',
        'rosen schneiden',
        null,
        'hochbeet anleitung',
        'zum Shop',
        'mehr lesen',
        'saatgut kaufen',
      ].map((anchor, i) => ({
        anchor,
        links: Math.round(300 / (i + 1)),
        domains: Math.round(60 / (i + 1)) + 1,
      })),
    })
  if (p.ages.referrers !== undefined)
    links(p.ages.referrers, 'Verweisende Domains', 'Referring domains', {
      type: 'referrers',
      rows: Array.from({ length: 40 }, (_, i) => {
        const count = Math.round(1 + r() * 40)
        return {
          domain:
            ['blog', 'news', 'forum', 'shop', 'verein', 'magazin'][i % 6] +
            '-' +
            topics[i % topics.length] +
            i +
            '.example',
          links: count,
          rank: Math.round(r() ** 1.3 * 900),
          nofollow: Math.min(count, Math.round(r() * 5)),
          first: iso(now - Math.round(r() * 1200) * dayMs),
          spam: Math.round(r() ** 2 * 80),
        }
      }),
    })
  if (p.ages.linkPages !== undefined)
    links(p.ages.linkPages, 'Meistverlinkte Seiten', 'Linked pages', {
      type: 'linkPages',
      rows: paths.slice(0, 10).map((path, i) => ({
        url: url(path),
        links: Math.round(800 / (i + 1)),
        domains: Math.round(120 / (i + 1)) + 1,
        status: i === 7 ? 404 : i === 5 ? 301 : 200,
      })),
    })
  if (p.ages.linkHistory !== undefined)
    links(p.ages.linkHistory, 'Linkverlauf', 'Link history', {
      type: 'linkHistory',
      rows: Array.from({ length: 18 }, (_, i) => {
        const g = 0.6 + (0.4 * i) / 17
        return {
          date: monthEnd(18 - i, day(p.ages.linkHistory!)),
          links: Math.round(2400 * p.scale * g),
          domains: Math.round(210 * p.scale * g),
          rank: Math.round((180 + 240 * p.scale) * (0.8 + 0.2 * g)),
        }
      }),
    })
  // Daily series end with the last complete day before the stand.
  const dailyDates = (age: number) =>
    Array.from({ length: 120 }, (_, i) => iso(now - (age + 120 - i) * dayMs))
  if (p.ages.linkDays !== undefined)
    links(p.ages.linkDays, 'Links je Tag', 'Links per day', {
      type: 'linkDays',
      rows: dailyDates(p.ages.linkDays).map((date, i) => ({
        date,
        links: Math.round(2200 * p.scale + i * 2 + r() * 20),
        domains: Math.round(190 * p.scale + i / 6 + r() * 3),
      })),
    })
  if (p.ages.linkChanges !== undefined)
    links(p.ages.linkChanges, 'Neue und verlorene Links', 'New and lost links', {
      type: 'linkChanges',
      rows: dailyDates(p.ages.linkChanges).map((date) => ({
        date,
        newLinks: Math.round(r() * 14),
        lostLinks: Math.round(r() * 10),
        newDomains: Math.round(r() * 4),
        lostDomains: Math.round(r() * 3),
      })),
    })
  return docs
}

// Writes the documents straight into a disposable database, without the
// purchase guards. The profile trigger records an observation for each.
export async function seedProfiles(connection: string, workspaceId: string, profiles: Profile[]) {
  const client = new Client({ connectionString: connection })
  await client.connect()
  try {
    await client.query('BEGIN')
    await client.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
    await client.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
    const now = Date.now()
    for (const profile of profiles)
      for (const doc of profileDocs(profile, now))
        await client.query(
          'INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$6,$7)',
          [
            workspaceId,
            randomUUID(),
            doc.kind,
            doc.title,
            JSON.stringify(doc.body),
            now,
            createHash('sha256').update(JSON.stringify(doc.body)).digest('hex'),
          ],
        )
    for (const profile of profiles)
      for (const surface of profile.opened ?? [])
        await client.query(
          `INSERT INTO data.domain_surface(organization_id,customer_id,domain,surface,first_at,last_at)
           SELECT organization_id,customer_id,lower($2),$3,$4,$4 FROM app.workspace WHERE id=$1
           ON CONFLICT ON CONSTRAINT domain_surface_pk DO NOTHING`,
          [workspaceId, profile.domain, surface, now],
        )
    await client.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
    await client.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    await client.end()
  }
}
