import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AnyLinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import { MarketLinks, type MarketLink } from '@crawlfoundry/contracts/documents'
import type { product } from './product.ts'

export async function backlinkWorkspace({ site, page }: Awaited<ReturnType<typeof product>>) {
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  const headers = {
    origin: site.origin,
    'X-Crawl-Session': data.identity.session,
    'X-Crawl-Access': own.accessRevision,
  }
  async function confirmRivals(rivals: string[]) {
    for (const domain of rivals) {
      const result = await page.request.put(
        site.origin + '/api/v1/workspaces/' + ws + '/competitors/pool',
        { headers, data: { domain, state: 'confirmed' } },
      )
      assert.equal(result.status(), 200)
    }
  }
  return { ws, own, headers, confirmRivals }
}

// Saved backlink observations of a website for the situation page: two dated
// fetches of the own domain with every module and the history of rivals. The
// values are synthetic and fixed by a seed, never supplier answers.
const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const market = {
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

const words = [
  'garten',
  'rosen',
  'pflanzen',
  'blumen',
  'natur',
  'balkon',
  'beet',
  'saat',
  'kraut',
  'hof',
  'gruen',
  'stadt',
  'bio',
  'wald',
  'erde',
]
const tlds = ['de', 'de', 'de', 'com', 'org', 'at', 'ch', 'net', 'eu', 'info']
const countries = ['DE', 'DE', 'DE', 'AT', 'CH', 'US', 'NL', 'FR']
const paths = [
  '/',
  '/magazin/rosen-pflegen/',
  '/shop/saatgut/',
  '/ratgeber/hochbeet/',
  '/ueber-uns/',
  '/magazin/winterschutz/',
  '/kontakt/',
  '/alt/aktion-2023/',
]

// only keeps the documents whose title it accepts. opened marks the backlinks page
// as fetched on purpose, otherwise it shows the parts as a hint on its entry.
export async function seedBacklinks(
  url: string,
  workspaceId: string,
  domain: string,
  rivals: string[],
  {
    only = () => true,
    opened = true,
    gaps = false,
    long = false,
    large = false,
  }: {
    only?: (title: string) => boolean
    opened?: boolean
    // Adds the domains that link to each rival and not to the own website.
    gaps?: boolean
    // Adds single links in more deliveries than a view reads, and those of nachgeholt.example
    // fetched on their own.
    long?: boolean
    large?: boolean
  } = {},
) {
  const rnd = random(7)
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!
  const now = Date.now()
  const today = iso(now)
  const earlier = iso(now - 45 * dayMs)
  const brand = domain.split('.')[0]!
  const docs: { kind: string; title: string; body: unknown; page?: number }[] = []

  // Referring domains: a stable core, some gained inside the period, some lost.
  type Ref = {
    domain: string
    rank: number
    links: number
    nofollow: number
    first: string
    spam: number
    country: string
  }
  const refs: Ref[] = []
  for (let i = 0; i < 190; i++) {
    const strong = rnd() < 0.25
    const rank = Math.round(strong ? 600 + rnd() * 380 : rnd() < 0.5 ? 300 + rnd() * 300 : rnd() * 300)
    const links = Math.max(1, Math.round(rnd() ** 3 * 40))
    const age = i < 22 ? rnd() * 28 : 40 + rnd() * 1100
    refs.push({
      domain: pick(words) + '-' + pick(words) + i + '.' + pick(tlds),
      rank,
      links,
      nofollow: Math.round(links * (rnd() < 0.3 ? rnd() : 0)),
      first: iso(now - age * dayMs - dayMs),
      spam: rank < 120 && rnd() < 0.35 ? 60 + Math.round(rnd() * 35) : Math.round(rnd() * 30),
      country: pick(countries),
    })
  }
  if (large) Object.assign(refs[0]!, { domain: 'many.example', links: 105, rank: 990 })
  const lostRefs = refs.slice(150, large ? 175 : 164)
  const current = refs.filter((r) => !lostRefs.includes(r))
  const before = refs.filter((r) => r.first <= earlier)
  const referrers = (list: Ref[], date: string) => ({
    kind: 'linkReport',
    domain,
    date,
    market,
    partial: false,
    source: 'Synthetischer Testbestand',
    total: list.length,
    delivery: 'purchase',
    report: {
      type: 'referrers',
      rows: list
        .filter((r) => r.first <= date)
        .map((r) => ({
          domain: r.domain,
          links: r.links,
          rank: r.rank,
          nofollow: r.nofollow,
          first: r.first,
          spam: r.spam,
        })),
    },
  })
  const sumLinks = (list: Ref[]) => list.reduce((n, r) => n + r.links, 0)
  const totals = (list: Ref[], date: string) => {
    const links = sumLinks(list)
    const nofollow = list.reduce((n, r) => n + r.nofollow, 0)
    return {
      kind: 'linkReport',
      domain,
      date,
      market,
      partial: false,
      source: 'Synthetischer Testbestand',
      delivery: 'purchase',
      report: {
        type: 'linkTotals',
        rows: [
          {
            links,
            rank: 412,
            domains: list.length,
            nofollow,
            pages: 64,
            broken: 17,
            brokenPages: 3,
            first: '2019-04-02',
            tlds: [
              { name: 'de', count: Math.round(links * 0.52) },
              { name: 'com', count: Math.round(links * 0.2) },
              { name: 'org', count: Math.round(links * 0.09) },
              { name: 'at', count: Math.round(links * 0.08) },
              { name: 'ch', count: Math.round(links * 0.06) },
              { name: 'net', count: Math.round(links * 0.03) },
              { name: 'eu', count: Math.round(links * 0.01) },
            ],
            platforms: [
              { name: 'blogs', count: Math.round(links * 0.41) },
              { name: 'cms', count: Math.round(links * 0.22) },
              { name: 'news', count: Math.round(links * 0.12) },
              { name: 'ecommerce', count: Math.round(links * 0.09) },
              { name: 'message-boards', count: Math.round(links * 0.05) },
            ],
            attributes: [
              { name: 'nofollow', count: nofollow },
              { name: 'ugc', count: Math.round(links * 0.05) },
              { name: 'sponsored', count: Math.round(links * 0.02) },
            ],
            types: [
              { name: 'anchor', count: Math.round(links * 0.86) },
              { name: 'image', count: Math.round(links * 0.1) },
              { name: 'redirect', count: Math.round(links * 0.04) },
            ],
            locations: [
              { name: 'article', count: Math.round(links * 0.64) },
              { name: 'footer', count: Math.round(links * 0.15) },
              { name: 'aside', count: Math.round(links * 0.13) },
              { name: 'nav', count: Math.round(links * 0.08) },
            ],
            countries: [
              { name: 'DE', count: Math.round(links * 0.55) },
              { name: 'US', count: Math.round(links * 0.17) },
              { name: 'AT', count: Math.round(links * 0.09) },
              { name: 'CH', count: Math.round(links * 0.07) },
              { name: 'NL', count: Math.round(links * 0.04) },
              { name: 'FR', count: Math.round(links * 0.03) },
              { name: 'GB', count: Math.round(links * 0.02) },
            ],
            ips: Math.round(list.length * 0.93),
            subnets: Math.round(list.length * 0.84),
            spam: 18,
          },
        ],
      },
    }
  }
  const anchorRows = (date: string) => [
    { anchor: brand, links: 380, domains: 92, nofollow: 40, first: '2019-05-01' },
    { anchor: 'rosen pflegen', links: 210, domains: 41, nofollow: 12, first: '2020-03-11' },
    { anchor: 'https://' + domain, links: 150, domains: 37, nofollow: 18, first: '2019-06-12' },
    { anchor: 'hier', links: 96, domains: 30, nofollow: 9, first: '2021-02-01' },
    { anchor: 'hochbeet anleitung', links: 88, domains: 20, nofollow: 4, first: '2022-07-19' },
    { anchor: domain, links: 74, domains: 22, nofollow: 6, first: '2020-01-09' },
    { anchor: 'mehr erfahren', links: 41, domains: 15, nofollow: 3, first: '2023-04-30' },
    { anchor: null, links: 120, domains: 28, nofollow: 20, first: '2019-08-01' },
    { anchor: 'saatgut kaufen', links: 33, domains: 9, nofollow: 1, first: date },
  ]
  const anchors = (date: string) => ({
    kind: 'linkReport',
    domain,
    date,
    market,
    partial: false,
    source: 'Synthetischer Testbestand',
    delivery: 'purchase',
    report: { type: 'anchors', rows: anchorRows(date) },
  })
  const linkPages = {
    kind: 'linkReport',
    domain,
    date: today,
    market,
    partial: false,
    source: 'Synthetischer Testbestand',
    delivery: 'purchase',
    report: {
      type: 'linkPages',
      rows: paths.map((path, i) => ({
        url: 'https://' + domain + path,
        links: Math.round(600 / (i + 1)),
        domains: Math.round(120 / (i + 1)),
        nofollow: Math.round(40 / (i + 1)),
        first: '2019-0' + ((i % 8) + 1) + '-15',
        status: path === '/alt/aktion-2023/' ? 404 : path === '/kontakt/' ? 301 : 200,
      })),
    },
  }
  if (large) {
    for (let i = 1; i <= 100; i++)
      linkPages.report.rows.push({
        url: 'https://' + domain + '/missing-' + i,
        status: 404,
        links: 102 - i,
        domains: 1,
        nofollow: 0,
        first: '2019-01-15',
      })
  }
  // Daily totals and gains and losses for the last 960 completed days.
  const days = 960
  const dayRows: { date: string; links: number; domains: number; rank: number }[] = []
  const changeRows: {
    date: string
    newLinks: number
    lostLinks: number
    newDomains: number
    lostDomains: number
  }[] = []
  let domains = current.length - 70
  let links = sumLinks(current) - 600
  for (let i = days; i >= 1; i--) {
    const date = iso(now - i * dayMs)
    const newDomains = rnd() < 0.18 ? 1 + Math.floor(rnd() * 3) : 0
    const lostDomains = rnd() < 0.1 ? 1 + Math.floor(rnd() * 2) : 0
    const newLinks = newDomains * 3 + (rnd() < 0.3 ? Math.floor(rnd() * 5) : 0)
    const lostLinks = lostDomains * 2 + (rnd() < 0.15 ? Math.floor(rnd() * 3) : 0)
    domains = Math.max(10, domains + (i > 1 ? 0.075 : 0) + (newDomains - lostDomains) * 0.02)
    links = Math.max(50, links + 0.62 + (newLinks - lostLinks) * 0.05)
    dayRows.push({
      date,
      links: Math.round(links),
      domains: Math.round(domains),
      rank: Math.round(380 + (days - i) * 0.035),
    })
    changeRows.push({ date, newLinks, lostLinks, newDomains, lostDomains })
  }
  const series = (type: 'linkDays' | 'linkChanges') => ({
    kind: 'linkReport',
    domain,
    date: today,
    market,
    partial: false,
    source: 'Synthetischer Testbestand',
    delivery: 'purchase',
    report: { type, rows: type === 'linkDays' ? dayRows : changeRows },
  })
  const monthEnds = (count: number) => {
    const now0 = new Date(now)
    const list: string[] = []
    for (let m = count; m >= 1; m--)
      list.push(iso(Date.UTC(now0.getUTCFullYear(), now0.getUTCMonth() - m + 1, 0)))
    return list
  }
  const history = (target: string, start: number, growth: number) => ({
    kind: 'linkReport',
    domain: target,
    date: today,
    market,
    partial: false,
    source: 'Synthetischer Testbestand',
    delivery: 'purchase',
    report: {
      type: 'linkHistory',
      rows: monthEnds(24).map((date, i) => {
        const d = Math.round(start * (1 + growth) ** i)
        return { date, domains: d, links: d * 7, rank: 400 }
      }),
    },
  })
  // Single links of the current snapshot with every optional supplier field.
  const linkList: MarketLink[] = []
  const anchorsList = anchorRows(today)
  for (const ref of current.slice(0, 150)) {
    for (let k = 0; k < Math.min(ref.links, ref.domain === 'many.example' ? 105 : 3); k++) {
      const to = 'https://' + domain + pick(paths)
      const anchor = pick(anchorsList).anchor
      const position = pick([
        'content',
        'content',
        'content',
        'footer',
        'sidebar',
        'navigation',
      ] as const)
      const nofollow = ref.nofollow > 0 && k === 0
      linkList.push({
        from: 'https://' + ref.domain + '/beitrag/' + pick(words) + '-' + k + '/',
        to,
        anchor,
        follow: !nofollow,
        first: ref.first,
        lost: null,
        status: to.endsWith('/alt/aktion-2023/') ? 404 : to.endsWith('/kontakt/') ? 301 : 200,
        authority: {
          name: 'Seitenrang',
          value: Math.max(0, Math.round(ref.rank / 10 - rnd() * 8)),
          max: 100,
        },
        ...(nofollow && { attributes: ['nofollow' as const] }),
        type: anchor === null ? 'image' : 'text',
        position,
        title: 'Beitrag über ' + pick(words) + ' und ' + pick(words),
        before: 'Mehr dazu im Beitrag',
        after: 'auf der Website.',
        domainRank: ref.rank,
        country: ref.country,
        outbound: 5 + Math.floor(rnd() * 60),
        seen: iso(now - Math.floor(rnd() * 9) * dayMs - dayMs),
        spam: ref.spam,
      })
    }
  }
  const marketLinks = {
    kind: 'marketLinks',
    domain,
    source: 'Synthetischer Testbestand',
    origin: 'snapshot',
    delivery: 'purchase',
    date: today,
    partial: false,
    market,
    total: linkList.length,
    links: linkList,
  }
  docs.push(
    { kind: 'linkReport', title: 'Verweisende Domains früher', body: referrers(before, earlier) },
    { kind: 'linkReport', title: 'Linkprofil früher', body: totals(before, earlier) },
    { kind: 'linkReport', title: 'Ankertexte früher', body: anchors(earlier) },
    { kind: 'linkReport', title: 'Verweisende Domains', body: referrers(current, today) },
    { kind: 'linkReport', title: 'Linkprofil', body: totals(current, today) },
    { kind: 'linkReport', title: 'Ankertexte', body: anchors(today) },
    { kind: 'linkReport', title: 'Linkziele', body: linkPages },
    { kind: 'linkReport', title: 'Tagesverlauf', body: series('linkDays') },
    { kind: 'linkReport', title: 'Neu und verloren', body: series('linkChanges') },
    { kind: 'linkReport', title: 'Linkverlauf', body: history(domain, 96, 0.018) },
    { kind: 'marketLinks', title: 'Einzelne Links', body: marketLinks },
    ...rivals.map((rival, i) => ({
      kind: 'linkReport',
      title: 'Linkverlauf ' + rival,
      body: history(rival, [260, 180, 75][i] ?? 120, [0.012, 0.006, 0.026][i] ?? 0.01),
    })),
  )
  if (gaps)
    for (const [i, rival] of rivals.entries())
      docs.push({
        kind: 'linkReport',
        title: 'Fehlende Domains ' + rival,
        body: {
          ...{ kind: 'linkReport', domain, date: today, market, partial: false },
          ...{ source: 'Synthetischer Testbestand', delivery: 'purchase' },
          report: {
            type: 'linkGap',
            rival,
            // Every rival shares its strongest domains with the ones before it.
            rows: Array.from({ length: 24 - i * 6 }, (_, k) => ({
              domain: 'luecke-' + String(k + 1) + '.example',
              ...{ links: 40 - k, rank: 900 - k * 30, spam: k % 9 === 8 ? 70 : k, first: earlier },
            })),
          },
        },
      })
  if (long) {
    const link = (from: string) => ({
      ...{ from: 'https://' + from, to: 'https://' + domain + '/', anchor: 'Rosen' },
      ...{ follow: true, first: earlier, lost: null },
    })
    const part = (page: number) =>
      Array.from({ length: 100 }, (_, i) => link(`liste-${page}.example/${i}`))
    for (let page = 1; page <= 11; page++)
      docs.push({
        ...{ kind: 'marketLinks', title: 'Lange Liste ' + page, page },
        body: { ...marketLinks, partial: true, total: 3000, links: part(page) },
      })
    const single = { total: 1, links: [link('nachgeholt.example/n')], linkScope: 'nachgeholt.example' }
    docs.push({
      ...{ kind: 'marketLinks', title: 'Links einer Domain' },
      body: { ...marketLinks, ...single },
    })
  }
  const delivery = randomUUID()
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    // Only purchases may write paid reports. This disposable database takes the
    // synthetic rows directly, without the order trigger.
    await client.query('BEGIN')
    await client.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
    await client.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
    for (const doc of docs.filter((d) => only(d.title))) {
      const body =
        doc.kind === 'marketLinks' ? MarketLinks.parse(doc.body) : AnyLinkReportDocument.parse(doc.body)
      const time = now
      const id = randomUUID()
      await client.query(
        'INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$6,$7)',
        [
          workspaceId,
          id,
          doc.kind,
          doc.title,
          JSON.stringify(body),
          time,
          createHash('sha256').update(JSON.stringify(body)).digest('hex'),
        ],
      )
      if (doc.page)
        await client.query(
          'UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1',
          [id, delivery, doc.page],
        )
    }
    if (opened)
      await client.query(
        `INSERT INTO data.domain_surface(organization_id,customer_id,domain,surface,first_at,last_at)
         SELECT organization_id,customer_id,lower($2),'backlinks',$3,$3 FROM app.workspace WHERE id=$1
         ON CONFLICT ON CONSTRAINT domain_surface_pk DO NOTHING`,
        [workspaceId, domain, now],
      )
    await client.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
    await client.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
    await client.query('COMMIT')
  } finally {
    await client.end()
  }
}
