import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy, startAudit, getOperation } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { local } from '../../tools/local.ts'
import { login, expectProblem, readHeaders } from '../client.ts'

await test('session-bound audit projections retain evidence, template edges and scoped subsets', async (suite) => {
  await using t = await local({ worker: false })
  const { a, b, owner, apiKey } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(t, admin, worker)
  const menu =
    '<nav><a href="/news/">News</a><a href="/news/" rel="sponsored nofollow">Related</a></nav>'
  const base = '<html lang="de"><meta name="description" content="Description"><h1>Test</h1>'
  const html = new Map([
    [
      '/',
      base +
        '<meta name="viewport" content="width=device-width"><link rel="canonical" href="/"><img alt="" width="2" height="3">' +
        '<title>Start</title><script type="application/ld+json">{"@graph":[{"@type":"WebSite","name":"private-value"},{"@type":"Organization"}]}</script>' +
        menu +
        '<main><p>Unveröffentlichter Prüfbericht für morgen.</p></main><footer><a href="/old/">Archive</a></footer>',
    ],
    [
      '/news/',
      base +
        '<link rel="canonical" href="/archive/"><title>News</title><script type="application/ld+json">{bad}</script>' +
        menu +
        '<a href="/missing/">Broken</a>'.repeat(2),
    ],
    ['/old/', base + '<a href="/news/">private@example.test</a>'],
  ])
  const adapter = samples(undefined, ({ path }) =>
    Promise.resolve(
      path === '/skipped/'
        ? { ok: false, reason: 'robots' }
        : {
            ok: true,
            path: path === '/old/' ? '/archive/' : path,
            html: html.get(path) ?? '',
            status: html.has(path) ? 200 : 404,
            redirects: path === '/old/' ? 1 : 0,
          },
    ),
  )
  const run = async () => {
    const { operationId } = await startAudit(t.db, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, adapter, operationId)
    const result = await getOperation(t.db, owner, a, operationId)
    assert.ok(result.auditId)
    return result.auditId
  }
  const auditId = await run()
  const root = t.origin + '/api/v1'
  const headersFor = async (profile: string, id: string) => {
    const cookie = await login(t, profile)
    const dashboard = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const site = dashboard.sites.find((s) => s.workspaceId === id)
    assert.ok(site)
    return {
      cookie,
      'X-Crawl-Session': dashboard.identity.session,
      'X-Crawl-Access': site.accessRevision,
    }
  }
  const path = (site: string, id: string) =>
    root + '/workspaces/' + site + '/audits/' + id + '/insights?'
  const url = path(a, auditId)
  const headers = await headersFor('owner', a)
  const body = async (query: string, baseUrl = url) => {
    const response = await fetch(baseUrl + query, { headers })
    const raw = await response.text()
    assert.equal(response.status, 200, raw.slice(0, 200))
    assert.doesNotMatch(
      raw,
      /private-value|private@example|@graph|internal_trace|ordinal|sessionId|hiddenColumn|Unveröffentlicht|Prüfbericht/,
    )
    return AuditInsights.parse(JSON.parse(raw))
  }
  await suite.test('aggregate pages are distinct from rule and anchor counts', async () => {
    const result = await body('part=overview')
    assert.ok(result.part === 'overview')
    assert.deepEqual(result.totals, {
      checked: 4,
      // title_missing, http_error and, since rule set 9, link_broken on its source page.
      errors: 3,
      affected: 4,
      links: 8,
      broken: 2,
      measured: 3,
      withMarkup: 2,
      attention: 1,
      fieldNotices: 0,
      fieldCoverage: 0,
      fieldLimited: 0,
      // /old/ is only a redirect hop. Its target /archive/ counts once as 200.
      http: { ok: 3, redirect: 0, clientError: 1, serverError: 0, unknown: 0 },
      // /news/ points its canonical link to /archive/ and is not compared.
      rules: {
        title_missing: 1,
        http_error: 1,
        jsonld_malformed: 1,
        description_duplicate: 2,
        heading_duplicate: 2,
        content_thin: 1,
        // Rule set 9
        canonical_missing: 1,
        content_short: 1,
        description_short: 3,
        link_broken: 1,
        link_canonical: 2,
        link_nofollow: 1,
        link_redirect: 1,
        links_weak: 1,
        title_short: 2,
        viewport_missing: 2,
        // Rule set 10: /archive/ is linked only from the footer of the start page.
        links_navigation_only: 1,
      },
    })
    assert.deepEqual(result.prior, [])
    const newer = await run()
    const trend = await body('part=overview', path(a, newer))
    const snapshots = await body('part=runs&ids=' + newer + ',' + auditId, path(a, newer))
    assert.ok(snapshots.part === 'runs')
    assert.equal(snapshots.runs.length, 2)
    assert.ok(
      snapshots.runs.every(
        (r) =>
          r.available &&
          r.source === 'http' &&
          r.pagesChecked === 4 &&
          // Rule set 10: three errors and twenty-one warnings, as in the rule totals above.
          r.warningCount === 21 &&
          r.findingCount === 24,
      ),
    )
    assert.doesNotMatch(
      JSON.stringify(snapshots),
      /private-value|News|meta|trace|origin|domain|workspace_secret/i,
    )
    await expectProblem(
      await fetch(path(b, newer) + 'part=runs&ids=' + newer + ',' + auditId, {
        headers: await headersFor('owner', b),
      }),
      404,
    )
    assert.ok(trend.part === 'overview')
    assert.deepEqual(
      trend.prior.map((s) => s.auditId),
      [auditId],
    )
  })
  const inventory = await body('part=inventory&order=path&graph=yes')
  assert.ok(inventory.part === 'inventory' && inventory.stats)
  const legacy = AuditInsights.parse({ ...inventory, stats: undefined })
  assert.ok(legacy.part === 'inventory' && legacy.stats === null)
  const home = inventory.rows.find((p) => p.path === '/')
  const news = inventory.rows.find((p) => p.path === '/news/')
  const missing = inventory.rows.find((p) => p.path === '/missing/')
  assert.ok(home && news && missing)
  await suite.test(
    'click depth counts the entry and each reachable URL once and opens a distance group',
    async () => {
      const result = await body('part=depth')
      assert.ok(result.part === 'depth' && result.distribution)
      const { rows, ...totals } = result.distribution
      assert.deepEqual(totals, {
        checked: 4,
        total: 4,
        noSources: 1,
        orphanCandidates: null,
        median: 1,
        p90: 2,
        max: 2,
        buckets: { zero: 1, one: 2, two: 1, three: 0, fourFive: 0, sixPlus: 0, unreachable: 0 },
        // The 404 target is not rated. The other three pages are indexable.
        authorityPages: 3,
      })
      assert.deepEqual(
        rows.map((row) => row.depth),
        [0, 1, 1, 2],
      )
      assert.equal(rows[0]?.destinations, 2)
      assert.equal(rows.find((row) => row.urlId === missing.urlId)?.authority, null)
      // The start page receives no rated link. /news/ is linked by both other rated pages.
      const high = await body('part=depth&filter=authorityHigh')
      const low = await body('part=depth&filter=authorityLow')
      assert.ok(high.part === 'depth' && high.distribution)
      assert.ok(low.part === 'depth' && low.distribution)
      assert.deepEqual(
        high.distribution.rows.map((row) => row.path),
        ['/news/', '/archive/', '/'],
      )
      assert.deepEqual(high.distribution.rows, [...low.distribution.rows].reverse())
      assert.deepEqual([high.distribution.total, low.distribution.total], [3, 3])
      const [first = NaN, second = NaN, third = NaN] = high.distribution.rows.map(
        (row) => row.authority ?? NaN,
      )
      assert.ok(first > second && second > third && third >= 0 && first <= 100)
      assert.ok([first, second, third].every((value) => Math.round(value * 10) / 10 === value))
      // Authority filters keep depth, sources and the same values as the default view.
      for (const row of high.distribution.rows)
        assert.deepEqual(
          row,
          rows.find((r) => r.urlId === row.urlId),
        )
      // Depth view, page detail and inventory agree on one page.
      assert.deepEqual(
        rows.find((r) => r.urlId === news.urlId),
        { path: news.path, urlId: news.urlId, ...news.graph },
      )
      assert.equal(news.graph?.authority, first)
      assert.equal(home.graph?.authority, third)
      assert.equal(missing.graph?.authority, null)
      const detail = await body('part=page&focus=' + news.urlId)
      assert.ok(detail.part === 'page')
      assert.deepEqual(detail.page.graph, news.graph)
      await expectProblem(
        await fetch(path(b, auditId) + 'part=depth&filter=authorityHigh', {
          headers: await headersFor('owner', b),
        }),
        404,
      )
      const broken = await body('part=depth&bucket=two')
      assert.ok(broken.part === 'depth' && broken.distribution)
      assert.equal(broken.distribution.total, 1)
      assert.equal(broken.distribution.rows[0]?.urlId, missing.urlId)
      assert.equal(broken.distribution.checked, 4)
      const unreachable = await body('part=depth&bucket=unreachable')
      assert.ok(unreachable.part === 'depth' && unreachable.distribution)
      assert.equal(unreachable.distribution.total, 0)
      assert.deepEqual(unreachable.distribution.rows, [])
      await expectProblem(
        await fetch(path(b, auditId) + 'part=depth', { headers: await headersFor('owner', b) }),
        404,
      )
    },
  )
  await suite.test(
    'single URL analysis, reachable depth, redirections and page filters use the same run',
    async () => {
      assert.deepEqual(home.facts?.structured?.types, ['Organization', 'WebSite'])
      assert.deepEqual(home.facts?.content, {
        words: 4,
        sentences: 1,
        paragraphs: 1,
        paragraphWords: 4,
        longestParagraph: 4,
        subheadings: 0,
        lists: 0,
        main: true,
      })
      assert.deepEqual(home.facts?.relations?.peers, [
        { path: '/archive/', fields: ['description', 'h1'] },
      ])
      assert.equal(home.facts?.technical?.canonical, 'self')
      assert.equal(home.facts?.technical?.lang, 'de')
      assert.equal(home.facts?.technical?.images, 1)
      assert.equal(news.facts?.technical?.canonicalPath, '/archive/')
      assert.equal(home.graph?.depth, 0)
      const titles = await body('part=titles&ids=' + news.urlId + ',' + home.urlId + ',' + missing.urlId)
      assert.ok(titles.part === 'titles')
      assert.deepEqual(titles.rows, [
        { urlId: news.urlId, title: 'News' },
        { urlId: home.urlId, title: 'Start' },
        { urlId: missing.urlId, title: null },
      ])
      assert.equal(news.facts?.structured?.malformed, 1)
      assert.ok(news.issues.includes('jsonld_malformed'))
      assert.equal(news.graph?.sources, 2)
      assert.equal(missing.graph?.depth, 2)
      assert.equal(missing.facts, null)
      const page = await body('part=page&focus=' + news.urlId)
      assert.ok(page.part === 'page')
      // The page view adds the link counts of the page (facts.links), the list leaves them out.
      const { links: pageLinks, ...pageFacts } = page.page.facts ?? {}
      assert.ok(pageLinks)
      assert.deepEqual({ ...page.page, facts: pageFacts }, news)
      const legacyPage = AuditInsights.parse({ ...page, route: undefined, prior: undefined })
      assert.ok(legacyPage.part === 'page' && legacyPage.route === null && !legacyPage.prior.length)
      assert.deepEqual(
        page.route?.map((p) => p.path),
        ['/', '/news/'],
      )
      const target = await body('part=page&focus=' + missing.urlId)
      assert.ok(target.part === 'page')
      assert.deepEqual(
        target.route?.map((p) => p.path),
        ['/', '/news/', '/missing/'],
      )
      assert.deepEqual(target.prior, [])
      for (const [filter, wanted] of [
        ['structure=attention', '/news/'],
        ['structure=without', '/archive/'],
        ['structure=unmeasured', '/missing/'],
        ['kind=errors', '/missing/'],
        ['folder=' + encodeURIComponent('/'), '/'],
        ['folder=' + encodeURIComponent('/news/'), '/news/'],
        ['criterion=http_4xx', '/missing/'],
        ['criterion=no_title', '/archive/'],
        ['criterion=no_canonical', '/archive/'],
        ['criterion=different_canonical', '/news/'],
        ['criterion=no_sources', '/'],
        ['criterion=no_markup', '/archive/'],
        ['criterion=bad_markup', '/news/'],
        ['term=NEW', '/news/'],
      ] as const) {
        const result = await body('part=inventory&' + filter)
        assert.ok(result.part === 'inventory')
        assert.deepEqual(
          result.rows.map((p) => p.path),
          [wanted],
        )
        assert.equal(result.rows[0]?.graph, null)
      }
    },
  )
  await suite.test(
    'directory totals, empty filters and URL lenses agree on the measured population',
    async () => {
      const folders = await body('part=directories')
      assert.ok(folders.part === 'directories')
      assert.equal(folders.total, 4)
      assert.deepEqual(
        folders.rows.map((row) => row.folder),
        ['/', '/archive/', '/missing/', '/news/'],
      )
      assert.deepEqual(folders.stats, inventory.stats)
      assert.equal(folders.stats.analyzed, 3)
      assert.equal(folders.stats.technical, 3)
      assert.equal(folders.stats.noViewport, 2)
      assert.equal(folders.stats.differentCanonical, 1)
      assert.equal(folders.stats.images, 1)
      assert.equal(folders.stats.badMarkup, 1)
      assert.equal(folders.rows[0]?.stats.words, 4)
      const errors = await body('part=directories&criterion=http_4xx')
      assert.ok(errors.part === 'directories')
      assert.equal(errors.rows[0]?.folder, '/missing/')
      assert.equal(errors.stats.technical, 0)
      assert.equal(errors.stats.httpErrors, 1)
      const noRows = await body('part=inventory&criterion=no_targets')
      assert.ok(noRows.part === 'inventory' && noRows.stats)
      assert.deepEqual(noRows.rows, [])
      assert.equal(noRows.stats.checked, 0)
    },
  )
  await suite.test(
    'all rel attributes, duplicate anchors and template sources survive expansion',
    async () => {
      const links = await body('part=links')
      assert.ok(links.part === 'links')
      assert.equal(links.occurrences, 8)
      assert.equal(links.total, 7)
      assert.equal(links.nofollow, 2)
      assert.equal(links.redirects, 1)
      assert.equal(links.broken, 2)
      assert.deepEqual(links.distribution, {
        all: 8,
        broken: 2,
        redirect: 1,
        nofollow: 2,
        noindex: 0,
        canonical: 5,
        weak: 1,
        empty: 0,
      })
      const indirect = await body('part=links&rel=canonical&area=navigation')
      assert.ok(indirect.part === 'links')
      assert.equal(indirect.occurrences, 4)
      assert.equal(indirect.distribution?.weak, 0)
      assert.ok(
        indirect.rows.every(
          (row) =>
            row.canonical === 'internal' && row.canonicalPath === '/archive/' && row.sourcePages === 2,
        ),
      )
      const only = await body('part=links&rel=weak')
      assert.ok(only.part === 'links')
      assert.equal(only.occurrences, 1)
      assert.equal(only.rows[0]?.target.path, '/archive/')
      assert.equal(only.rows[0]?.requested, '/old/')
      assert.equal(only.distribution?.all, 8)
      assert.equal(links.rows.find((r) => r.source.path === '/archive/')?.emptyAnchor, false)
      assert.equal(links.rows.find((r) => r.source.path === '/archive/')?.anchor, null)
      const nav = await body('part=links&area=navigation&rel=nofollow&focus=' + news.urlId + '&side=in')
      assert.ok(nav.part === 'links')
      assert.equal(nav.focus?.path, '/news/')
      assert.deepEqual(
        nav.rows.map((r) => [r.source.path, r.anchor, r.flags]),
        [
          ['/', 'Related', 3],
          ['/news/', 'Related', 3],
        ],
      )
      const broken = await body('part=links&rel=broken&term=brokEN')
      assert.ok(broken.part === 'links')
      assert.equal(broken.rows[0]?.count, 2)
      assert.equal(broken.rows[0]?.status, 404)
      const redirect = await body('part=links&rel=redirect&side=out&focus=' + home.urlId)
      assert.ok(redirect.part === 'links')
      assert.equal(redirect.rows[0]?.target.path, '/archive/')
      assert.equal(redirect.rows[0]?.requested, '/old/')
    },
  )
  await suite.test(
    'strict URLs reject invalid parameters, foreign subjects, foreign runs and stale access',
    async () => {
      for (const q of [
        'part=links&side=in',
        'part=links&focus=' + home.urlId,
        'part=links&area=other',
        'part=titles&ids=' + home.urlId + ',' + home.urlId,
        'part=titles&ids=invalid',
        'part=titles&ids=' + Array.from({ length: 21 }, () => randomUUID()).join(','),
        'part=overview&part=links',
        'part=page&focus=bad',
        'part=overview&extra=1',
        'part=inventory&page=0',
        'part=inventory&criterion=unknown',
        'part=inventory&folder=/login/',
        'part=inventory&folder=/missing',
        'part=inventory&folder=/news/private/',
        'part=directories&folder=/',
        'part=depth&bucket=other',
        'part=depth&page=0',
        'part=depth&focus=' + home.urlId,
        'part=depth&filter=authority',
        'part=depth&filter=authorityHigh&filter=authorityLow',
        'part=runs&ids=' + auditId + ',' + auditId,
        'part=runs&ids=invalid',
        'part=runs&ids=' + randomUUID(),
        'part=runs&ids=' + Array.from({ length: 21 }, () => randomUUID()).join(','),
        'part=linkChanges&before=bad',
        'part=linkChanges&before=' + auditId,
        'part=overview&__proto__=x',
      ]) {
        await expectProblem(await fetch(url + q, { headers }), 400)
      }
      for (const q of [
        'part=links&side=in&focus=' + randomUUID(),
        'part=page&focus=' + randomUUID(),
        'part=titles&ids=' + news.urlId + ',' + randomUUID(),
        'part=inventory&page=2',
        'part=links&page=2',
        'part=directories&page=2',
        'part=depth&bucket=one&page=2',
        'part=depth&filter=authorityLow&page=2',
        'part=linkChanges&before=' + randomUUID(),
        'part=runs&ids=' + auditId + ',' + randomUUID(),
      ])
        await expectProblem(await fetch(url + q, { headers }), 404)
      await expectProblem(
        await fetch(url + 'part=overview', { headers: { cookie: headers.cookie } }),
        403,
      )
      await expectProblem(
        await fetch(url + 'part=overview', {
          headers: { ...headers, 'X-Crawl-Access': '0'.repeat(64) },
        }),
        403,
      )
      await expectProblem(
        await fetch(url + 'part=overview', { headers: { ...headers, ...readHeaders(apiKey) } }),
        403,
      )
      await expectProblem(
        await fetch(path(b, auditId) + 'part=links', { headers: await headersFor('owner', b) }),
        404,
      )
      await expectProblem(
        await fetch(path(b, auditId) + 'part=titles&ids=' + news.urlId, {
          headers: await headersFor('owner', b),
        }),
        404,
      )
      await expectProblem(
        await fetch(url + 'part=titles&ids=' + news.urlId, {
          headers: { ...headers, ...readHeaders(apiKey) },
        }),
        403,
      )
      const read = await fetch(url + 'part=overview', { headers: await headersFor('reader', a) })
      assert.equal(read.status, 200)
    },
  )
  const source = html.get('/')
  assert.ok(source)
  const updated = source
    .replace('Related', 'Reading')
    .replace('WebSite', 'Product')
    .replace('{"@graph":', '{"@context":"https://schema.org","@graph":')
    .replace(
      '<footer><a href="/old/">Archive</a></footer>',
      '<a href="/old/">Archive</a><a href="/">Start</a>',
    )
  html.set('/', updated)
  html.set(
    '/old/',
    html.get('/old/') +
      '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Sale","offers":{"@id":"#absent"}}</script>',
  )
  const changed = await run()
  const changedUrl = path(a, changed)
  const comparison = 'part=linkChanges&before=' + auditId
  await suite.test(
    'field notices stay local to the measured page and project only allowlisted counters',
    async () => {
      await admin.query(
        `UPDATE data.audit_page SET facts=jsonb_set(jsonb_set(facts,
      '{structured,profiles,hiddenColumn}','"private-value"'),'{structured,profiles,hints,hiddenColumn}','17')
      WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0`,
        [a, changed],
      )
      const summary = await body('part=overview', changedUrl)
      assert.ok(summary.part === 'overview')
      assert.equal(summary.totals.fieldNotices, 1)
      assert.equal(summary.totals.fieldCoverage, 2)
      assert.equal(summary.totals.fieldLimited, 1)
      assert.equal(summary.totals.attention, 3)
      const result = await body('part=inventory&structure=fields', changedUrl)
      assert.ok(result.part === 'inventory')
      assert.equal(result.total, 1)
      assert.equal(result.rows[0]?.urlId, home.urlId)
      assert.deepEqual(result.rows[0]?.facts?.structured?.profiles, {
        version: 1,
        checked: 1,
        limited: 0,
        affected: 1,
        hints: { 'Product.offers': 1 },
      })
      const noRows = await body('part=inventory&structure=fields')
      assert.ok(noRows.part === 'inventory')
      assert.equal(noRows.total, 0)
      const earlier = await body('part=page&focus=' + home.urlId, changedUrl)
      assert.ok(earlier.part === 'page')
      assert.equal(earlier.prior[0]?.page?.facts?.structured?.profiles, undefined)
      await expectProblem(
        await fetch(path(b, changed) + 'part=inventory&structure=fields', {
          headers: await headersFor('owner', b),
        }),
        404,
      )
    },
  )
  await suite.test(
    'link comparison distinguishes changes to repeated anchors, moves, new links and unknown coverage',
    async () => {
      const links = await body(comparison, changedUrl)
      assert.ok(links.part === 'linkChanges')
      assert.deepEqual(links.counts, { added: 2, removed: 1, changed: 1, uncertain: 0 })
      assert.equal(links.total, 4)
      const link = links.rows.find((r) => r.state === 'changed')
      assert.equal(link?.target.path, '/news/')
      assert.equal(link?.before?.count, 2)
      assert.equal(link?.after?.count, 2)
      const removed = await body(comparison + '&state=removed&term=ARCHIVE', changedUrl)
      assert.ok(removed.part === 'linkChanges')
      assert.equal(removed.total, 1)
      assert.equal(removed.rows[0]?.placement, 'footer')
      assert.equal(removed.rows[0]?.before?.requested, '/old/')
      assert.equal(removed.rows[0]?.after, null)
      const page = await body('part=page&focus=' + home.urlId, changedUrl)
      assert.ok(page.part === 'page')
      assert.deepEqual(page.page.facts?.structured?.types, ['Organization', 'Product'])
      assert.deepEqual(
        page.prior.map((p) => p.page?.facts?.structured?.types),
        [
          ['Organization', 'WebSite'],
          ['Organization', 'WebSite'],
        ],
      )
      html.set('/', updated + '<a href="/skipped/">Unavailable</a>')
      const partial = await run()
      // The first run is now the fourth newest: it keeps pages, findings and link
      // metrics, but no single links to compare (audit_retention_tiers.sql).
      // The newest three runs still compare.
      await expectProblem(await fetch(path(a, partial) + comparison, { headers }), 410)
      const uncertain = await body('part=linkChanges&before=' + changed, path(a, partial))
      assert.ok(uncertain.part === 'linkChanges')
      // A robots-blocked page is never rated. The partial run keeps the same ranking.
      const sampled = await body('part=depth&filter=authorityHigh', path(a, partial))
      assert.ok(sampled.part === 'depth' && sampled.distribution)
      assert.equal(sampled.distribution.authorityPages, 3)
      assert.deepEqual(
        sampled.distribution.rows.map((row) => row.path),
        ['/news/', '/archive/', '/'],
      )
      await expectProblem(await fetch(url + 'part=linkChanges&before=' + changed, { headers }), 400)
      await expectProblem(
        await fetch(path(b, changed) + comparison, { headers: await headersFor('owner', b) }),
        404,
      )
    },
  )
  await suite.test(
    '10,000 URLs remain paginated with bounded projections, full group counts and literal directory filters',
    async () => {
      await admin.query(
        `WITH inserted AS (
     INSERT INTO data.url_ref(workspace_id,normalization,path)
     SELECT $1,1,'/articles/'||lpad(i::text,5,'0')||'/' FROM generate_series(1,9996)i
     RETURNING workspace_id,id,path
   ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
     SELECT workspace_id,$2,id,split_part(path,'/',3)::int+3,200,
       (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0),'{}'::text[],0,0 FROM inserted`,
        [a, changed],
      )
      await admin.query('UPDATE data.audit SET pages_checked=10000 WHERE id=$1', [changed])
      // The pages above bypass publication. Like a run before stored link
      // metrics (audit_link_metrics.sql), readers analyze the network per request.
      await admin.query('DELETE FROM data.audit_link_page WHERE audit_id=$1', [changed])
      await admin.query('DELETE FROM data.audit_link_run WHERE audit_id=$1', [changed])
      const last = await body('part=inventory&graph=yes&page=500', changedUrl)
      assert.ok(last.part === 'inventory' && last.stats)
      assert.equal(last.total, 10000)
      assert.equal(last.stats.checked, 10000)
      assert.equal(last.stats.technical, 9999)
      assert.equal(last.rows.length, 20)
      assert.ok(Buffer.byteLength(JSON.stringify(last)) < 32000)
      const folders = await body('part=directories', changedUrl)
      assert.ok(folders.part === 'directories')
      assert.equal(folders.total, 5)
      assert.equal(folders.rows[0]?.folder, '/articles/')
      assert.equal(folders.rows[0]?.stats.checked, 9996)
      const articles = await body(
        'part=inventory&folder=/articles/&criterion=no_sources&page=500',
        changedUrl,
      )
      assert.ok(articles.part === 'inventory' && articles.stats)
      assert.equal(articles.total, 9996)
      assert.equal(articles.rows.length, 16)
      assert.equal(articles.stats.words, 4 * 9996)
      const depth = await body('part=depth&bucket=unreachable&page=500', changedUrl)
      assert.ok(depth.part === 'depth' && depth.distribution)
      assert.equal(depth.distribution.total, 9996)
      assert.equal(depth.distribution.noSources, 9997)
      assert.equal(depth.distribution.p90, 2)
      assert.equal(depth.distribution.median, 1)
      assert.equal(depth.distribution.rows.length, 16)
      assert.equal(depth.distribution.rows[0]?.path, '/articles/09981/')
      assert.ok(depth.distribution.rows.every((row) => row.depth === null))
      // 9996 indexable articles and three rated pages, the 404 page stays unrated.
      assert.equal(depth.distribution.authorityPages, 9999)
      // Isolated articles are symmetric and share one rated value.
      const isolated = new Set(depth.distribution.rows.map((row) => row.authority))
      assert.equal(isolated.size, 1)
      assert.ok(!isolated.has(null) && !isolated.has(undefined))
      assert.ok(Buffer.byteLength(JSON.stringify(depth)) < 6400)
    },
  )
  await suite.test(
    'older captures stay unmeasured, private neighbors stay private and expired data stays inaccessible',
    async () => {
      await admin.query(
        "UPDATE data.audit_page SET facts=((facts-'structured'-'technical')#-'{content,paragraphWords}')||jsonb_build_object('hiddenColumn','private-value') WHERE audit_id=$1 AND ordinal=0",
        [auditId],
      )
      const old = await body('part=page&focus=' + home.urlId)
      assert.ok(old.part === 'page')
      assert.equal(old.page.facts?.structured, undefined)
      assert.equal(old.page.facts?.technical, undefined)
      assert.equal(old.page.facts?.content?.paragraphWords, undefined)
      await admin.query(
        "UPDATE data.audit_page SET facts=jsonb_set(jsonb_set(facts,'{technical,hiddenColumn}','true'),'{content,hiddenColumn}','true') WHERE audit_id=$1 AND ordinal=1",
        [auditId],
      )
      const protectedPage = await body('part=page&focus=' + news.urlId)
      assert.ok(protectedPage.part === 'page')
      assert.equal(protectedPage.page.facts?.technical?.canonical, 'internal')
      assert.equal(old.page.facts?.title, 'Start')
      await admin.query('UPDATE data.audit SET checked_at=1000000000 WHERE id=$1', [auditId])
      await expectProblem(await fetch(changedUrl + comparison, { headers }), 410)
      const summaries = await body('part=runs&ids=' + changed + ',' + auditId, changedUrl)
      assert.ok(summaries.part === 'runs')
      assert.equal(summaries.runs.find((run) => run.auditId === auditId)?.available, false)
      const historical = await body('part=overview', changedUrl)
      assert.ok(historical.part === 'overview')
      assert.equal(
        historical.prior.some((r) => r.auditId === auditId),
        false,
      )
      for (const query of [
        'part=overview',
        'part=runs&ids=' + auditId,
        'part=titles&ids=' + home.urlId,
        'part=inventory',
        'part=directories',
        'part=depth',
        'part=links',
        'part=page&focus=' + news.urlId,
      ]) {
        await expectProblem(await fetch(url + query, { headers }), 410)
      }
    },
  )
  await suite.test(
    'link labels are measured before redaction and a self-link does not become a second source',
    async () => {
      html.set(
        '/',
        base +
          '<nav><a href="/news/"></a></nav>' +
          '<a href="/news/" rel="ugc">private@example.test</a>' +
          '<a href="/news/" aria-label="private-value"></a>' +
          '<a href="/news/"><img alt="Shop"></a>' +
          '<a href="/news/">  </a>',
      )
      html.set(
        '/news/',
        base +
          '<meta name="robots" content="noindex"><link rel="canonical" href="https://elsewhere.example/event"><a href="/news/">News</a>',
      )
      const latest = await run()
      const baseUrl = path(a, latest)
      const empty = await body('part=links&rel=empty', baseUrl)
      assert.ok(empty.part === 'links')
      assert.deepEqual(empty.distribution, {
        all: 6,
        broken: 0,
        redirect: 0,
        nofollow: 0,
        noindex: 6,
        canonical: 6,
        weak: 5,
        empty: 2,
      })
      assert.equal(empty.occurrences, 2)
      assert.ok(
        empty.rows.every(
          (row) => row.anchor === null && row.emptyAnchor && row.sourcePages === 1 && row.targetNoindex,
        ),
      )
      const ugc = await body('part=links&rel=ugc', baseUrl)
      assert.ok(ugc.part === 'links')
      assert.equal(ugc.total, 1)
      assert.equal(ugc.rows[0]?.anchor, null)
      assert.equal(ugc.rows[0]?.emptyAnchor, false)
      const target = await body('part=links&rel=noindex', baseUrl)
      assert.ok(target.part === 'links')
      assert.equal(target.occurrences, 6)
      assert.ok(target.rows.every((row) => row.canonical === 'external' && row.canonicalPath === null))
      assert.doesNotMatch(JSON.stringify(target), /elsewhere.example|private-value|private@example/)
      // A noindex page keeps its click depth and sources but receives no authority.
      const indexed = await body('part=depth', baseUrl)
      assert.ok(indexed.part === 'depth' && indexed.distribution)
      const hidden = indexed.distribution.rows.find((row) => row.path === '/news/')
      assert.deepEqual(hidden && [hidden.depth, hidden.sources, hidden.authority], [1, 1, null])
      const rated = await body('part=depth&filter=authorityLow', baseUrl)
      assert.ok(rated.part === 'depth' && rated.distribution)
      assert.deepEqual(
        rated.distribution.rows.map((row) => row.path),
        rated.distribution.authorityPages ? ['/'] : [],
      )
      assert.equal(rated.distribution.total, rated.distribution.authorityPages)
      html.set(
        '/',
        html
          .get('/')
          ?.replace('<nav><a href="/news/"></a>', '<nav><a href="/news/" aria-label="News"></a>') ?? '',
      )
      const next = await run()
      const delta = await body('part=linkChanges&before=' + latest, path(a, next))
      assert.ok(delta.part === 'linkChanges')
      assert.equal(delta.total, 1)
      assert.equal(delta.rows[0]?.placement, 'navigation')
      assert.equal(delta.rows[0]?.before?.emptyAnchor, true)
      assert.equal(delta.rows[0]?.after?.emptyAnchor, false)
      await admin.query('UPDATE data.audit SET rule_version=2 WHERE id=$1', [latest])
      // A rule set 2 run predates stored link metrics and is read per request.
      await admin.query('DELETE FROM data.audit_link_page WHERE audit_id=$1', [latest])
      await admin.query('DELETE FROM data.audit_link_run WHERE audit_id=$1', [latest])
      const old = await body('part=links', baseUrl)
      assert.ok(old.part === 'links')
      assert.equal(old.distribution?.empty, null)
      assert.ok(old.rows.every((row) => row.emptyAnchor === null))
      const crossed = await body('part=linkChanges&before=' + latest, path(a, next))
      assert.ok(crossed.part === 'linkChanges')
      assert.equal(crossed.total, 0)
    },
  )
  await suite.test(
    'status groups count each final page once and match the HTTP error filters',
    async () => {
      html.set(
        '/',
        base + '<a href="/missing/">Gone</a><a href="/old/">Moved</a><a href="/failing/">Down</a>',
      )
      const mixed = await run()
      const baseUrl = path(a, mixed)
      await admin.query(
        `UPDATE data.audit_page p SET status=503 FROM data.url_ref u WHERE p.workspace_id=$1
         AND p.audit_id=$2 AND u.workspace_id=p.workspace_id AND u.id=p.url_id AND u.path='/failing/'`,
        [a, mixed],
      )
      const summary = await body('part=overview', baseUrl)
      assert.ok(summary.part === 'overview' && summary.totals.http)
      const listed = await body('part=inventory&order=path', baseUrl)
      assert.ok(listed.part === 'inventory' && listed.stats)
      assert.equal(listed.total, summary.totals.checked)
      // The redirect source is no page. Its target counts once with the final status.
      assert.ok(!listed.rows.some((row) => row.path === '/old/'))
      assert.equal(listed.rows.filter((row) => row.path === '/archive/').length, 1)
      const ok = listed.rows.filter((row) => row.status === 200).length
      assert.ok(ok >= 2)
      assert.deepEqual(summary.totals.http, {
        ok,
        redirect: 0,
        clientError: 1,
        serverError: 1,
        unknown: 0,
      })
      const { clientError, serverError } = summary.totals.http
      assert.equal(listed.stats.httpErrors, clientError + serverError)
      for (const [filter, amount, wanted] of [
        ['criterion=http_4xx', clientError, ['/missing/']],
        ['criterion=http_5xx', serverError, ['/failing/']],
        ['kind=errors', clientError + serverError, ['/failing/', '/missing/']],
      ] as const) {
        const result = await body('part=inventory&order=path&' + filter, baseUrl)
        assert.ok(result.part === 'inventory')
        assert.equal(result.total, amount)
        assert.deepEqual(
          result.rows.map((row) => row.path),
          wanted,
        )
      }
      // A previous server omits the groups. The groups stay strict and nonnegative.
      const legacy = AuditInsights.parse({ ...summary, totals: { ...summary.totals, http: undefined } })
      assert.ok(legacy.part === 'overview' && legacy.totals.http === undefined)
      for (const http of [
        { ...summary.totals.http, other: 0 },
        { ...summary.totals.http, unknown: -1 },
      ])
        assert.throws(() => AuditInsights.parse({ ...summary, totals: { ...summary.totals, http } }))
      await expectProblem(
        await fetch(path(b, mixed) + 'part=overview', { headers: await headersFor('owner', b) }),
        404,
      )
      // An export measures no status. No page may appear as reachable or failing.
      await admin.query("UPDATE data.audit SET source='export' WHERE workspace_id=$1 AND id=$2", [
        a,
        mixed,
      ])
      const exported = await body('part=overview', baseUrl)
      assert.ok(exported.part === 'overview')
      assert.deepEqual(exported.totals, {
        ...summary.totals,
        http: { ok: 0, redirect: 0, clientError: 0, serverError: 0, unknown: summary.totals.checked },
      })
      const unmeasured = await body('part=inventory', baseUrl)
      assert.ok(unmeasured.part === 'inventory' && unmeasured.stats)
      assert.equal(unmeasured.stats.httpErrors, null)
      assert.ok(unmeasured.rows.every((row) => row.status === null))
      for (const filter of ['criterion=http_4xx', 'criterion=http_5xx', 'kind=errors']) {
        const result = await body('part=inventory&' + filter, baseUrl)
        assert.ok(result.part === 'inventory')
        assert.equal(result.total, 0)
      }
    },
  )
})
