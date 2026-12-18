import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditSummary } from '@crawlfoundry/contracts/audit'
import { UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { LinkList } from '@crawlfoundry/contracts/documents'
import {
  affectedTargets,
  auditCoverage,
  auditSource,
  linkAudit,
  targetState,
} from '../../apps/web/src/backlinks-audit.ts'
import {
  anchorType,
  compareLinks,
  evidence,
  linkQuality,
  profile,
} from '../../apps/web/src/backlinks-analysis.ts'
import { sampleLinks } from '../../apps/web/src/backlinks-example.ts'
import {
  linkTarget,
  linksFor,
  groupLinks,
  linkFilter,
  linkStart,
  linkTotals,
  targetName,
} from '../../apps/web/src/backlinks-data.ts'

const site = { host: 'garten.example', path: '' }
const reference = {
  from: 'https://rosen.example/post',
  to: 'https://garten.example/magazin/',
  first: '2025-03-02',
  lost: null,
  follow: true,
  anchor: 'Rosen',
}
const report = LinkList.parse({
  kind: 'links',
  domain: site.host,
  date: '2025-03-31',
  partial: true,
  links: [
    reference,
    {
      ...reference,
      to: 'https://garten.example/magazin/winter',
      first: '2025-03-01',
      follow: null,
      anchor: null,
    },
    {
      ...reference,
      from: 'https://alt.example/',
      to: 'https://garten.example/magazin-alt',
      lost: '2025-03-31',
      follow: false,
    },
    {
      ...reference,
      from: 'https://news.example/',
      to: 'https://shop.garten.example/magazin/',
      first: null,
    },
    { ...reference, from: 'https://intern.garten.example/' },
    { ...reference, to: 'https://fremdgarten.example/' },
  ],
})
await test('backlink scope keeps subdomains, exact URLs and directories separate and rejects private parameters', () => {
  assert.deepEqual(linkTarget(' HTTPS://GARTEN.EXAMPLE/ '), site)
  assert.deepEqual(linkTarget('garten.example/magazin/'), { ...site, path: '/magazin/' })
  for (const raw of [
    '',
    '//garten.example',
    'mailto:help@garten.example',
    'javascript:alert(1)',
    'https://name:secret@garten.example',
    'https://garten.example/p?q=secret',
    'garten.example/#top',
    'https://localhost/',
    'garten.example:3030',
  ]) {
    assert.equal(linkTarget(raw), undefined, raw)
  }
  assert.equal(linksFor(report, site).length, 4)
  assert.equal(linksFor(report, { host: 'fremdgarten.example', path: '' }).length, 0)
  assert.equal(linksFor(report, { host: 'shop.garten.example', path: '' }).length, 1)
  assert.equal(linksFor(report, { ...site, path: '/magazin/' }).length, 2)
  assert.equal(linksFor(report, { ...site, path: '/magazin' }).length, 0)
  assert.equal(linksFor(report, { ...site, path: '/magazin/winter' }).length, 1)
})
await test('the default month ends on the snapshot date, lost links and unknown attributes stay distinct', () => {
  const links = linksFor(report, site)
  assert.deepEqual(linkTotals(links), { domains: 3, active: 3, recent: 1, lost: 1 })
  assert.equal(profile(links, site.host, report.date).start, '2025-03-02')
  assert.deepEqual(
    links.map((row) => row.status),
    // First seen on 1 March: one day before the 30 days that end on 31 March.
    ['new', 'active', 'lost', 'active'],
  )
  assert.equal(linkFilter(links, 'active', 'unknown', 'WINTER').length, 1)
  assert.equal(linkFilter(links, 'new', 'follow', 'rosen').length, 1)
  assert.equal(linkFilter(links, 'lost', 'nofollow', 'alt').length, 1)
  assert.equal(linkFilter(links, 'lost', 'unknown', '').length, 0)
  assert.equal(linkFilter(links, 'active', 'any', '').length, 3)
  assert.equal(groupLinks(links, 'domain')[0]?.links.length, 2)
  assert.equal(groupLinks(links, 'anchor').find((g) => !g.key)?.links.length, 1)
  assert.equal(groupLinks(links, 'to').length, 4)
  assert.equal(groupLinks(links, 'anchor')[0]?.lost, 1)
})

await test('host, page and directory scopes keep exact roots and reject ambiguous path combinations', () => {
  const home = LinkList.parse({
    ...report,
    links: [...report.links, { ...reference, to: 'https://garten.example/' }],
  })
  const query = (input: string, scope: 'host' | 'page' | 'domain' | 'directory') => {
    const target = linkTarget(input, scope)
    assert.ok(target)
    return linksFor(home, target)
  }
  assert.equal(query('garten.example', 'domain').length, 5)
  assert.equal(query('garten.example', 'host').length, 4)
  assert.equal(query('garten.example/', 'page').length, 1)
  assert.equal(query('garten.example/magazin/', 'directory').length, 2)
  assert.equal(query('garten.example/magazin/', 'page').length, 1)
  assert.equal(targetName({ ...site, scope: 'page' }), 'garten.example/')
  assert.equal(linkTarget('garten.example/magazin/', 'domain'), undefined)
  assert.equal(linkTarget('garten.example/magazin', 'directory'), undefined)
})

await test('the sample reconciles every chart count to individual rows, including lost and undated records', () => {
  const list = LinkList.parse(sampleLinks)
  const target = { host: list.domain, path: '' }
  const monthly = linksFor(list, target, '30')
  assert.equal(monthly.length, 19)
  assert.equal(profile(monthly, list.domain, list.date).lost, 1)
  const items = linksFor(list, target, '180')
  assert.equal(items.length, 21)
  assert.equal(items.length, list.links.length)
  assert.deepEqual(
    groupLinks(items, 'domain').map((group) => group.links.length),
    [9, 7, 4, 1],
  )
  const stats = profile(items, list.domain, list.date, '180')
  assert.equal(stats.undated, 2)
  assert.equal(stats.months[0]?.month, '2026-07')
  assert.equal(stats.months.at(-1)?.month, '2026-12')
  assert.equal(stats.months.at(-1)?.first, 2)
  for (const point of stats.months) {
    for (const kind of ['first', 'lost'] as const) {
      const subset = evidence(items, list.domain, { kind, month: point.month })
      assert.equal(subset.length, point[kind])
      assert.ok(subset.every((row) => row[kind]?.startsWith(point.month)))
    }
  }
  assert.equal(
    Object.values(stats.anchors).reduce((sum, n) => sum + n, 0),
    items.length,
  )
  assert.equal(evidence(items, list.domain, { kind: 'anchor', type: 'empty' }).length, 2)
})

await test('anchor text grouping separates domain names, naked URLs and generic labels', () => {
  const name = 'shop.rosen-meer.co.uk'
  assert.equal(anchorType('Rosen Meer GmbH', name), 'brand')
  assert.equal(anchorType('https://rosen-meer.co.uk/', name), 'url')
  assert.equal(anchorType('rosen-meer.co.uk', name), 'url')
  assert.equal(anchorType('Mehr erfahren …', name), 'generic')
  assert.equal(anchorType('Click here!', name), 'generic')
  assert.equal(anchorType('Kletterrosen', name), 'topic')
  assert.equal(anchorType(null, name), 'empty')
})

await test('period filters retain active inventory, count both events and leave missing dates out of the timeline', () => {
  const list = LinkList.parse({
    ...report,
    links: [
      { ...reference, first: '2025-03-24' },
      { ...reference, first: '2025-03-25', lost: '2025-03-31' },
      { ...reference, first: '2025-03-31' },
      { ...reference, first: null },
      { ...reference, first: null, lost: '2025-03-25' },
      { ...reference, first: '2025-03-23', lost: '2025-03-24' },
      { ...reference, first: '2025-04-01' },
    ],
  })
  const rows = linksFor(list, site, '7')
  assert.deepEqual(
    rows.map((row) => row.status),
    ['active', 'lost', 'new', 'active', 'lost'],
  )
  const first = linkFilter(rows, 'new', 'any', '')
  const lost = linkFilter(rows, 'lost', 'any', '')
  assert.deepEqual(
    first.map((row) => row.id),
    ['1', '2'],
  )
  assert.deepEqual(
    lost.map((row) => row.id),
    ['1', '4'],
  )
  assert.equal(groupLinks(rows, 'domain')[0]?.firstSeen, first.length)
  const stats = profile(rows, site.host, list.date, '7')
  assert.equal(stats.first, first.length)
  assert.equal(stats.lost, lost.length)
  assert.equal(stats.undated, 2)
  assert.deepEqual(stats.months, [
    { month: '2025-03-25', first: 1, lost: 1 },
    { month: '2025-03-31', first: 1, lost: 1 },
  ])
  for (const point of stats.months) {
    for (const kind of ['first', 'lost'] as const) {
      const selected = evidence(rows, site.host, { kind, month: point.month, start: stats.start })
      assert.equal(selected.length, point[kind])
      assert.ok(selected.every((row) => row[kind] === point.month))
    }
  }
  const all = linksFor(list, site, 'all')
  assert.equal(all.length, 6)
  assert.equal(linkFilter(all, 'lost', 'any', '').length, 3)
  assert.ok(all.every((row) => row.status !== 'new'))
  assert.equal(profile(all, site.host, list.date, 'all').first, 4)
})

await test('UTC windows include the snapshot day and clip monthly drilldowns at the exact first day', () => {
  assert.equal(linkStart('2025-02-28', '30'), '2025-01-30')
  assert.equal(linkStart('2024-02-29', '30'), '2024-01-31')
  assert.equal(linkStart('2025-03-31', '30'), '2025-03-02')
  assert.equal(linkStart('2025-03-31', '60'), '2025-01-31')
  assert.equal(linkStart('2025-04-15', '60'), '2025-02-15')
  assert.equal(linkStart('2024-05-31', '90'), '2024-03-03')
  assert.equal(linkStart('2024-08-29', '180'), '2024-03-03')
  assert.equal(linkStart('2025-02-28', '365'), '2024-03-01')
  assert.equal(linkStart('2026-04-30', '480'), '2025-01-06')
  assert.equal(linkStart('2024-03-06', '7'), '2024-02-29')
  const date = '2025-03-31'
  const rows = linksFor(
    {
      ...report,
      date,
      links: [
        { ...reference, first: '2025-01-30' },
        { ...reference, first: '2025-01-31' },
        { ...reference, first: null },
      ],
    },
    site,
    '60',
  )
  const stats = profile(rows, site.host, date, '60')
  assert.equal(stats.start, '2025-01-31')
  assert.deepEqual(stats.months, [{ month: '2025-01', first: 1, lost: 0 }])
  assert.deepEqual(
    evidence(rows, site.host, { kind: 'first', month: '2025-01', start: stats.start }).map(
      (row) => row.first,
    ),
    ['2025-01-31'],
  )
  assert.deepEqual(profile(rows, site.host, date, '7').months, [])
})

await test('follow share excludes unknown attributes, concentration uses active exact matches only', () => {
  const rows = linksFor(
    {
      ...report,
      links: [
        reference,
        { ...reference, from: 'https://rosen.example/b', follow: false },
        {
          ...reference,
          from: 'https://blog.rosen.example/',
          to: 'https://garten.example/magazin/2',
          anchor: 'Hier',
          follow: null,
        },
        { ...reference, from: 'https://alt.example/', lost: report.date },
      ],
    },
    site,
    'all',
  )
  const quality = linkQuality(rows, site.host)
  assert.equal(quality.count, 3)
  assert.equal(quality.domains, 2)
  assert.equal(quality.pages, 2)
  assert.equal(quality.followShare, 0.5)
  assert.equal(quality.unknown, 1)
  for (const kind of ['domain', 'to', 'text'] as const) {
    const top = quality.top[kind]
    assert.ok(top)
    assert.equal(top.active, 2)
    const matches = evidence(rows, site.host, { kind, value: top.key })
    assert.deepEqual(linkFilter(matches, 'active', 'any', ''), top.links)
  }
  const unknown = linkQuality(
    rows.filter((row) => row.follow === null),
    site.host,
  )
  assert.equal(unknown.followShare, null)
  assert.equal(unknown.top.text, undefined)
  assert.equal(linkQuality(rows.slice(0, 1), site.host).top.text, undefined)
})

await test('an inventory comparison requires a strictly earlier in-period snapshot of the same domain and preserves partial coverage', () => {
  const current = { ...report, partial: false }
  const earlier = { ...current, date: '2025-03-25', links: [reference] }
  const comparison = compareLinks(current, earlier, site, '7')
  assert.deepEqual(comparison, {
    previous: { active: 1, domains: 1, pages: 1 },
    current: { active: 3, domains: 2, pages: 3 },
    partial: false,
    changes: {
      added: linksFor(current, site, '7').filter((row) => row.id === '1' || row.id === '3'),
      removed: [],
    },
  })
  assert.equal(
    compareLinks(current, earlier, { ...site, path: '/magazin/', scope: 'page' }, '7')?.current.active,
    1,
  )
  assert.equal(compareLinks(report, earlier, site, '7')?.partial, true)
  assert.equal(compareLinks(current, { ...earlier, partial: true }, site, '7')?.partial, true)
  assert.equal(compareLinks(current, { ...earlier, date: '2025-03-24' }, site, '7'), undefined)
  assert.equal(compareLinks(current, current, site, 'all'), undefined)
  assert.equal(compareLinks(earlier, current, site, 'all'), undefined)
  assert.equal(compareLinks(current, { ...earlier, domain: 'other.example' }, site, 'all'), undefined)
  assert.equal(compareLinks(current, earlier, { host: 'other.example', path: '' }, 'all'), undefined)
})

await test('only complete comparable snapshots expose changed source and target pairs', () => {
  const removed = { ...reference, from: 'https://other.example/old', first: null }
  const earlier = { ...report, date: '2025-03-14', partial: false, links: [reference, removed] }
  const replacement = { ...removed, to: 'https://garten.example/replacement' }
  const current = {
    ...report,
    partial: false,
    links: [
      { ...reference, follow: false, anchor: 'Neu' },
      reference,
      { ...removed, lost: report.date },
      replacement,
    ],
  }
  const results = compareLinks(current, earlier, site, '30')
  assert.deepEqual(
    results?.changes?.added.map((r) => r.to),
    [replacement.to],
  )
  assert.deepEqual(
    results?.changes?.removed.map((r) => r.from),
    [removed.from],
  )
  assert.equal(results?.changes?.removed[0]?.lost, null)
  assert.deepEqual(
    compareLinks(current, earlier, { ...site, path: '/magazin/' }, '30')?.changes?.added,
    [],
  )
  assert.equal(compareLinks(current, { ...earlier, partial: true }, site, '30')?.changes, undefined)
  assert.equal(compareLinks({ ...current, partial: true }, earlier, site, '30')?.changes, undefined)
  assert.equal(compareLinks(current, earlier, { ...site, scope: 'directory' }, '30'), undefined)
  assert.equal(
    compareLinks({ ...current, links: [{ ...reference, first: '2025-04-01' }] }, earlier, site, '30'),
    undefined,
  )
})

await test('source TLD and recognised platform hosts partition filtered links without guessing a CMS', () => {
  const rows = linksFor(
    {
      ...report,
      links: [
        'blog.wordpress.com',
        'abc.wordpress.com.example',
        'blog.co.uk',
        'www.linkedin.com',
        'other.co.uk',
      ].map((host) => ({ ...reference, from: 'https://' + host + '/' })),
    },
    site,
  )
  assert.deepEqual(
    groupLinks(rows, 'tld').map((group) => [group.key, group.domains]),
    [
      ['.com', 2],
      ['.uk', 2],
      ['.example', 1],
    ],
  )
  assert.deepEqual(
    groupLinks(rows, 'platform').map((group) => [group.key, group.links.length]),
    [
      ['', 3],
      ['linkedin.com', 1],
      ['wordpress.com', 1],
    ],
  )
  const filtered = linkFilter(rows, 'all', 'any', 'wordpress')
  assert.deepEqual(
    groupLinks(filtered, 'tld').map((g) => g.key),
    ['.com', '.example'],
  )
})

await test('HTTP audit evidence belongs to the same workspace and origin and covers exact active targets only', () => {
  const latest = AuditSummary.parse({
    auditId: randomUUID(),
    workspaceId: randomUUID(),
    source: 'http',
    domain: site.host,
    checkedAt: Date.parse('2025-03-20'),
    coverage: 'partial',
    pageLimit: 25,
    pagesChecked: 5,
    findingCount: 2,
    warningCount: 0,
    revision: 1,
    nextAction: 'review_findings',
  })
  const origin = 'https://' + site.host
  const website = { latest, domain: site.host, workspaceId: latest.workspaceId, origin }
  for (const source of ['export', 'sample'] as const) {
    assert.equal(auditSource({ ...website, latest: { ...latest, source } }), undefined)
  }
  assert.equal(auditSource({ ...website, workspaceId: WorkspaceId.parse(randomUUID()) }), undefined)
  assert.equal(auditSource({ ...website, latest: { ...latest, domain: 'other.example' } }), undefined)
  assert.equal(auditSource({ ...website, origin: 'https://other.example' }), undefined)
  assert.equal(auditSource({ ...website, origin: null }), undefined)
  const domain = 'garten.auditfixture'
  const published = {
    ...website,
    domain,
    origin: null,
    latest: { ...latest, domain, publicHttps: true as const },
  }
  assert.equal(auditSource(published)?.origin, 'https://' + domain)
  assert.equal(auditSource({ ...published, origin: 'http://' + domain }), undefined)
  assert.equal(auditSource({ ...published, domain: 'other.auditfixture' }), undefined)
  assert.equal(auditSource({ ...website, latest: { ...latest, publicHttps: true } }), undefined)
  assert.equal(auditSource({ ...website, latest: null }), undefined)
  const source = auditSource(website)
  assert.ok(source)
  const page = (path: string, status: number | null) => ({
    path,
    status,
    urlId: UrlId.parse(randomUUID()),
  })
  const broken = page('/magazin/', 404)
  const audit = linkAudit(source, [
    broken,
    page('/', 200),
    page('/gone', 410),
    page('/server', 503),
    page('/missing', null),
  ])
  assert.equal(audit.targets.get(reference.to)?.urlId, broken.urlId)
  for (const url of [
    'http://garten.example/magazin/',
    'https://shop.garten.example/magazin/',
    origin + '/magazin',
    origin + '/Magazin/',
    origin + '/missing',
  ]) {
    assert.equal(targetState(audit, url), 'unmeasured')
  }
  assert.equal(targetState(audit, origin + '/gone'), 'broken')
  const rows = linksFor(
    {
      ...report,
      links: [
        reference,
        { ...reference, from: 'https://other.example/post' },
        ...['/', '/missing', '/server'].map((path) => ({ ...reference, to: origin + path })),
        { ...reference, to: origin + '/gone', lost: report.date },
      ],
    },
    site,
  )
  assert.deepEqual(auditCoverage(rows, audit), {
    total: 4,
    measured: 3,
    counts: { broken: 1, error: 1, ok: 1, redirect: 0, unmeasured: 1 },
  })
  assert.deepEqual(affectedTargets(rows, audit), [
    { url: reference.to, affected: 2, total: 2, sources: 2, mixed: false },
  ])
  assert.deepEqual(affectedTargets(rows), [])
})
