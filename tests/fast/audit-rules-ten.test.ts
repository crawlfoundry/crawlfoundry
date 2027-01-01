import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, request, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import {
  ExternalFacts,
  Observations,
  Rule as Rules,
  deepClicks,
  largeDomElements,
  ruleLevel,
  type Rule,
} from '@crawlfoundry/contracts/evidence'
import { checkGap, ruleText } from '@crawlfoundry/contracts/audit-export'
import {
  FetchJob,
  HttpsBinding,
  PublicHttpsBinding,
  environmentHost,
  externalLink,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import { readResponse, siteGateway } from '@crawlfoundry/worker/gateway'
import { analyze, check } from '../../packages/core/src/rules.ts'
import { collect } from '../../packages/core/src/crawl.ts'
import { externalStatus } from '../../apps/worker/src/external-links.ts'

// Rule set 11 rules follow rule set 10 in the enum.
const ten = Rules.options.slice(
  Rules.options.indexOf('external_link_broken'),
  Rules.options.indexOf('rendered_content_delta'),
)
const origin = 'https://garden.auditfixture'
const words = (n: number) => '<p>' + 'Garten '.repeat(n) + '</p>'
const head =
  '<html lang="de"><head><title>Gartenstudio Hamburg Beratung</title>' +
  '<meta name="description" content="Gartenplanung und Pflege in Hamburg mit Beratung vor Ort und festen Preisen.">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">'
function page(body: string, path = '/a', extra = '') {
  const html =
    head + extra + '</head><body><h1>Garten</h1><main>' + words(400) + body + '</main></body></html>'
  const result = analyze(html, origin, path)
  result.facts.technical!.headers = 31
  return result
}
const found = (f: Observations, version?: number) =>
  check(f, version)
    .map((i) => i.rule)
    .filter((rule) => ten.includes(rule))
const only = (f: Observations, ...rules: Rule[]) => assert.deepEqual(found(f), rules)
const edit = (change: (f: Observations) => void, base = page('<a href="/b">B</a>').facts) => {
  const copy = structuredClone(base)
  change(copy)
  return Observations.parse(copy)
}

await test('a clean page has no rule set 10 finding and older rule sets never apply it', () => {
  const clean = page('<a href="/b">Leistungen</a><a href="https://partner.auditfixture/x">Partner</a>')
  only(clean.facts)
  const all = edit((f) => {
    f.external = {
      links: 2,
      checked: 2,
      broken: 1,
      redirected: 1,
      insecure: 1,
      environment: 1,
      empty: 1,
    }
    f.links = { ...f.links, loops: 1, self: 1, incoming: 2, navigationOnly: true }
    f.depth = deepClicks
    f.listedRedirects = 1
    f.listing = { errors: 1, blocked: 1, files: 1 }
    f.technical!.duplicateAlternates = 1
    f.technical!.alternates = 2
    f.technical!.elements = largeDomElements + 1
    f.relations = { canonicalTargets: 1 }
  })
  assert.deepEqual(found(all).toSorted(), [...ten].toSorted())
  assert.deepEqual(found(all, 9), [])
})

await test('every rule set 10 rule is a notice or a warning with guidance', () => {
  for (const rule of ten) {
    assert.ok(ruleText(rule).title && ruleText(rule).fix, rule)
    assert.notEqual(ruleLevel(rule), 'error', rule)
  }
  assert.equal(ruleLevel('external_link_broken'), 'warning')
  assert.equal(ruleLevel('link_environment'), 'warning')
  assert.equal(ruleLevel('external_link_redirect'), 'info')
  assert.equal(ruleLevel('depth_high'), 'info')
})

await test('the parser counts external targets once and stores no development host', () => {
  const { facts, signals } = page(
    '<a href="https://partner.auditfixture/a?utm_source=x">Partner</a>' +
      '<a href="https://partner.auditfixture/a">Partner again</a>' +
      '<a href="http://insecure.auditfixture/page"></a>' +
      '<a href="http://localhost:3000/admin">Lokal</a>' +
      '<a href="https://staging.garden.auditfixture/neu">Staging</a>' +
      '<a href="http://10.1.2.3/">Intern</a>' +
      '<a href="http://garden.auditfixture/b">Eigene Seite über HTTP</a>' +
      '<a href="https://www.garden.auditfixture/c">Eigene Seite mit www</a>' +
      '<a href="mailto:post@garden.auditfixture">Post</a>',
  )
  assert.deepEqual(signals.external, [
    'https://partner.auditfixture/a',
    'http://insecure.auditfixture/page',
  ])
  const external = ExternalFacts.parse(facts.external)
  assert.equal(external.links, 2)
  assert.equal(external.environment, 3)
  // Rule set 12. The site itself over HTTP is an internal http link, never a target.
  assert.equal(external.insecure, 1)
  assert.equal(facts.links?.http, 1)
  assert.equal(external.empty, 1)
  assert.equal(external.checked, undefined)
  assert.ok(!JSON.stringify(facts).includes('localhost'))
  assert.ok(!JSON.stringify(facts).includes('staging'))
  assert.ok(!JSON.stringify(facts).includes('10.1.2.3'))
  only(facts, 'external_link_insecure', 'external_anchor_empty', 'link_environment')
  assert.ok(check(facts).some((issue) => issue.rule === 'link_http_internal'))
  assert.equal(environmentHost('dev.garden.auditfixture', 'www.garden.auditfixture'), true)
  assert.equal(environmentHost('docs.garden.auditfixture', 'garden.auditfixture'), false)
  assert.equal(environmentHost('192.168.0.4', 'garden.auditfixture'), true)
  // Unsafe paths and ports are counted but never requested.
  assert.equal(externalLink('https://partner.auditfixture/login', origin, '/')?.url, undefined)
  assert.equal(externalLink('https://partner.auditfixture:8443/x', origin, '/')?.url, undefined)
  assert.equal(externalLink('https://1.2.3.4/x', origin, '/')?.url, undefined)
  assert.equal(externalLink('/local', origin, '/'), undefined)
})

await test('hreflang duplicates, x-default, self links and document size', () => {
  const alternates = `<link rel="alternate" hreflang="de" href="${origin}/a"><link rel="alternate" hreflang="en" href="${origin}/en/a">`
  only(page('<a href="/b">B</a>', '/a', alternates).facts, 'hreflang_default')
  only(
    page(
      '<a href="/b">B</a>',
      '/a',
      alternates +
        `<link rel="alternate" hreflang="en" href="${origin}/en/other">` +
        `<link rel="alternate" hreflang="x-default" href="${origin}/a">`,
    ).facts,
    'hreflang_duplicate',
  )
  only(page('<a href="/b">B</a><a href="/a">Hier</a>').facts, 'link_self')
  // A navigation link to the page itself is normal.
  only(page('<a href="/b">B</a>', '/a', '</head><body><nav><a href="/a">A</a></nav>').facts)
  const large = page('<a href="/b">B</a>' + '<span></span>'.repeat(largeDomElements))
  assert.ok((large.facts.technical?.elements ?? 0) > largeDomElements)
  only(large.facts, 'dom_large')
  assert.equal(page('<a href="/b">B</a>').facts.technical?.elements, undefined)
})

await test('empty responses, repeated error text and sitemap chains ending at 404 retain proof', async () => {
  const fetch: FetchPage = ({ path }) => {
    if (path === '/A')
      return Promise.resolve({ ok: true, path: '/404', status: 404, redirects: 2, html: '' })
    if (path === '/empty')
      return Promise.resolve({ ok: true, path, status: 204, redirects: 0, html: '' })
    const html = path === '/' ? '<h1>Shop</h1>' : '<main><h1>Produkt nicht gefunden</h1></main>'
    return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
  }
  const result = await collect(origin, randomUUID(), 20, fetch, AbortSignal.timeout(5000), {
    sitemap: () => Promise.resolve({ paths: new Set(['/A', '/empty', '/one', '/two']), limited: false }),
  })
  assert.ok(result.ok)
  const home = result.details.pages[0]!
  const empty = result.details.pages.find((p) => p.path === '/empty')
  assert.deepEqual([empty?.status, empty?.facts, empty?.issues], [204, null, []])
  assert.deepEqual(home.facts?.listing?.errorPaths, ['/empty'])
  assert.deepEqual(home.facts?.failedRedirects?.examples, [
    { path: '/A', hops: 2, status: 404, listed: true },
  ])
  for (const rule of ['redirect_chain', 'sitemap_redirect'])
    assert.ok(home.issues.some((issue) => issue.rule === rule))
  assert.equal(result.details.pages.find((p) => p.path === '/404')?.issues[0]?.rule, 'http_error')
  assert.equal(result.details.pages.filter((p) => p.facts?.soft404).length, 2)
  for (const page of result.details.pages.filter((p) => p.facts?.soft404))
    assert.ok(page.issues.some((issue) => issue.rule === 'soft_404'))
  assert.ok(!home.facts?.soft404)
  const one = await collect(origin, randomUUID(), 2, fetch, AbortSignal.timeout(5000), ['/one'])
  assert.ok(one.ok && one.details.pages[1]?.facts && !one.details.pages[1].facts.soft404)
  assert.equal(one.ok && one.details.pages[1]?.facts?.errorText, true)
  assert.equal(
    checkGap('soft_404', { status: 200, issues: [], facts: one.details.pages[1].facts }),
    'sample',
  )
})

await test('the crawl records click depth, sitemap entries, broken redirects and navigation-only links', async () => {
  const nav = '<nav><a href="/menu">Menü</a></nav>'
  const site: Record<string, string> = {
    '/':
      nav +
      '<a href="/a">A</a><a href="/d1">Tiefer</a><a href="/loop">Schleife</a><a href="/old">Alt</a>',
    '/a': nav + '<a href="/">Start</a>',
    '/menu': nav + '<a href="/">Start</a>',
    '/d1': nav + '<a href="/d2">Weiter</a>',
    '/d2': nav + '<a href="/d3">Weiter</a>',
    '/d3': nav + '<a href="/d4">Weiter</a>',
    '/d4': nav + '<a href="/">Start</a>',
  }
  const html = (path: string) =>
    head +
    '</head><body><h1>' +
    path +
    '</h1>' +
    site[path] +
    '<main>' +
    words(400) +
    '</main></body></html>'
  const fetch: FetchPage = ({ path }) => {
    if (path === '/old')
      return Promise.resolve({ ok: true, path: '/a', status: 200, redirects: 1, html: html('/a') })
    if (path === '/gone') return Promise.resolve({ ok: true, path, status: 404, redirects: 0, html: '' })
    if (path === '/blocked') return Promise.resolve({ ok: false, reason: 'robots' })
    if (path === '/loop')
      return Promise.resolve({ ok: false, reason: 'redirect', redirectCause: 'loop' })
    const body = site[path]
    return Promise.resolve(
      body === undefined
        ? { ok: true, path, status: 404, redirects: 0, html: '' }
        : { ok: true, path, status: 200, redirects: 0, html: html(path) },
    )
  }
  const sitemap = () =>
    Promise.resolve({
      paths: new Set(['/', '/a', '/old', '/gone', '/blocked', '/menu', '/d2', '/d3', '/d4']),
      limited: false,
      files: 1,
      filePaths: ['/sitemap-news.xml'],
    })
  const result = await collect(origin, randomUUID(), 50, fetch, AbortSignal.timeout(5000), { sitemap })
  assert.ok(result.ok)
  const facts = (path: string) => {
    const found = result.details.pages.find((p) => p.path === path)
    assert.ok(found?.facts, path)
    return found.facts
  }
  const issues = (path: string) =>
    result.details.pages.find((p) => p.path === path)?.issues.map((i) => i.rule)
  assert.equal(facts('/').depth, 0)
  assert.equal(facts('/d4').depth, 4)
  assert.ok(issues('/d4')?.includes('depth_high'))
  assert.ok(!issues('/d3')?.includes('depth_high'))
  // Not listed in complete sitemaps.
  assert.equal(facts('/d1').unlisted, true)
  assert.ok(issues('/d1')?.includes('sitemap_missing'))
  assert.equal(facts('/a').unlisted, undefined)
  // /old redirects to /a and is listed.
  assert.equal(facts('/a').listedRedirects, 1)
  assert.ok(issues('/a')?.includes('sitemap_redirect'))
  assert.deepEqual(facts('/').listing, {
    errors: 1,
    blocked: 1,
    files: 1,
    errorPaths: ['/gone'],
    blockedPaths: ['/blocked'],
    filePaths: ['/sitemap-news.xml'],
  })
  for (const rule of ['sitemap_error', 'sitemap_blocked', 'sitemap_unreadable', 'link_redirect_broken'])
    assert.ok(issues('/')?.includes(rule as Rule), rule)
  assert.equal(facts('/').links?.loops, 1)
  // /menu is linked from every page, but only in the navigation.
  assert.equal(facts('/menu').links?.navigationOnly, true)
  assert.ok(issues('/menu')?.includes('links_navigation_only'))
  assert.equal(facts('/a').links?.navigationOnly, undefined)
  // A sitemap run has no click depth.
  const listed = await collect(origin, randomUUID(), 50, fetch, AbortSignal.timeout(5000), {
    sitemap,
    mode: 'sitemap',
  })
  assert.ok(listed.ok)
  assert.ok(listed.details.pages.every((p) => p.facts?.depth === undefined))
})

// A local HTTP server stands in for foreign hosts. Synthetic DNS maps every name to
// one public test address. The gateway's send forwards to the local server with the
// same method, Host and the gateway's own response reader.
await test('external targets are checked once through the gateway: robots.txt before HEAD and GET on error', async (t) => {
  const hits: string[] = []
  const server = createServer((req, res) => {
    const host = req.headers.host ?? ''
    hits.push(req.method + ' ' + host + req.url)
    if (req.url === '/robots.txt') {
      res.end('User-agent: CrawlFoundry\nDisallow: /closed')
      return
    }
    const status: Record<string, number> = {
      'ok.linkfixture.auditfixture': 200,
      'gone.linkfixture.auditfixture': 404,
      'guarded.linkfixture.auditfixture': 403,
      'limited.linkfixture.auditfixture': 429,
    }
    if (host === 'headless.linkfixture.auditfixture') res.writeHead(req.method === 'HEAD' ? 405 : 200)
    else if (host === 'moved.linkfixture.auditfixture')
      res.writeHead(301, { location: 'https://ok.linkfixture.auditfixture/final' })
    else res.writeHead(status[host] ?? 500)
    res.end(req.method === 'HEAD' ? undefined : 'body')
  })
  server.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => server.close())
  const port = (server.address() as AddressInfo).port
  const service = siteGateway(
    { contact: 'crawler@operator.auditfixture', own: ['93.184.216.12'] },
    {
      isolated: () => undefined,
      resolve: (host) =>
        host.startsWith('nowhere.')
          ? Promise.reject(new Error('nxdomain'))
          : Promise.resolve(['93.184.216.10']),
      send: (target, _address, policy, signal, _contact, resource, head) =>
        new Promise((resolve, reject) => {
          const outgoing = request(
            {
              host: '127.0.0.1',
              port,
              path: target.pathname + target.search,
              method: resource === 'link' && head !== false ? 'HEAD' : 'GET',
              headers: { host: target.hostname },
              signal,
            },
            (message: IncomingMessage) =>
              void readResponse(message, policy, resource).then(resolve, reject),
          )
          outgoing.once('error', reject)
          outgoing.end()
        }),
    },
  )
  const identity = HttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  })
  const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
  const jobs: FetchJob[] = []
  const fetch: FetchPage = (job, signal) => {
    jobs.push(job)
    return service.fetchPage({ ...job, binding }, signal, () => Promise.resolve(true))
  }
  const links = [
    'https://ok.linkfixture.auditfixture/a',
    'https://gone.linkfixture.auditfixture/missing',
    'https://headless.linkfixture.auditfixture/x',
    'https://moved.linkfixture.auditfixture/old',
    'https://guarded.linkfixture.auditfixture/x',
    'https://limited.linkfixture.auditfixture/x',
    'https://nowhere.linkfixture.auditfixture/x',
  ]
  const html =
    head +
    '</head><body><h1>Start</h1><main>' +
    words(400) +
    links.map((href) => '<a href="' + href + '">Ziel</a>').join('') +
    '<a href="/b">B</a></main></body></html>'
  const siteFetch: FetchPage = ({ path }) =>
    Promise.resolve(
      path === '/'
        ? { ok: true, path, status: 200, redirects: 0, html }
        : {
            ok: true,
            path,
            status: 200,
            redirects: 0,
            html: html.replace(/<a href="https[^>]*>Ziel<\/a>/g, ''),
          },
    )
  const crawled = await collect(origin, randomUUID(), 10, siteFetch, AbortSignal.timeout(5000))
  assert.ok(crawled.ok)
  assert.deepEqual(crawled.external[0], links)
  // The second page repeats one target. It is requested once for both pages.
  const targets = [links, [links[0]!]]
  const { details: checked, external: list } = await externalStatus(
    randomUUID(),
    crawled.details,
    targets,
    fetch,
    AbortSignal.timeout(20000),
  )
  const external = checked.pages[0]?.facts?.external
  assert.ok(external)
  assert.equal(external.links, 7)
  assert.equal(external.checked, 4)
  assert.equal(external.broken, 1)
  assert.equal(external.redirected, 1)
  assert.equal(external.unverified, 3)
  assert.equal(external.proof?.find((item) => item.url.includes('nowhere.'))?.reason, 'dns')
  assert.ok(external.oldestMeasurement)
  assert.deepEqual(
    external.proof?.map((item) => [item.url, item.state, item.status]),
    [
      ['https://gone.linkfixture.auditfixture/missing', 'broken', 404],
      ['https://moved.linkfixture.auditfixture/old', 'redirect', 301],
      ['https://nowhere.linkfixture.auditfixture/x', 'unverified', undefined],
    ],
  )
  // The stored list keeps every address once, with all pages that link to it.
  assert.equal(list.length, links.length)
  assert.deepEqual(list[0]?.slice(3), [2, [0, 1]])
  assert.deepEqual(
    list.find(([url]) => url === 'https://gone.linkfixture.auditfixture/missing')?.slice(1),
    [0, 404, 1, [0, 0]],
  )
  const rules = checked.pages[0]?.issues.map((i) => i.rule) ?? []
  assert.ok(rules.includes('external_link_broken') && rules.includes('external_link_redirect'))
  // One policy per reachable host and run, including the redirect target.
  assert.ok(jobs.every((job) => job.resource === 'link'))
  const policies = hits.filter((hit) => hit.endsWith('/robots.txt'))
  assert.equal(policies.length, 6)
  for (const hit of hits.filter((hit) => hit.startsWith('HEAD '))) {
    const policy = 'GET ' + hit.slice(5).split('/')[0] + '/robots.txt'
    assert.ok(hits.indexOf(policy) >= 0 && hits.indexOf(policy) < hits.indexOf(hit))
  }
  assert.deepEqual(
    await fetch(
      {
        run: randomUUID(),
        origin: 'https://blocked.linkfixture.auditfixture',
        path: '/closed',
        resource: 'link',
      },
      AbortSignal.timeout(3000),
    ),
    { ok: false, reason: 'robots' },
  )
  assert.deepEqual(
    hits.filter((hit) => hit.includes('blocked.')),
    ['GET blocked.linkfixture.auditfixture/robots.txt'],
  )
  assert.deepEqual(hits.filter((hit) => hit.includes('ok.linkfixture')).toSorted(), [
    'GET ok.linkfixture.auditfixture/robots.txt',
    'HEAD ok.linkfixture.auditfixture/a',
    'HEAD ok.linkfixture.auditfixture/final',
  ])
  assert.deepEqual(
    hits.filter((hit) => hit.includes('gone.')),
    [
      'GET gone.linkfixture.auditfixture/robots.txt',
      'HEAD gone.linkfixture.auditfixture/missing',
      'GET gone.linkfixture.auditfixture/missing',
    ],
  )
  assert.deepEqual(
    hits.filter((hit) => hit.includes('headless.')),
    [
      'GET headless.linkfixture.auditfixture/robots.txt',
      'HEAD headless.linkfixture.auditfixture/x',
      'GET headless.linkfixture.auditfixture/x',
    ],
  )
  // A site crawl pool never serves a link check and a link job never reaches a page pool.
  const refused: Fetched = await service.fetchPage(
    { run: randomUUID(), origin: 'https://ok.linkfixture.auditfixture', path: '/a', binding },
    AbortSignal.timeout(3000),
    () => Promise.resolve(true),
  )
  assert.notEqual(refused.ok && 'link' in refused, true)
  assert.equal(
    FetchJob.safeParse({
      run: randomUUID(),
      origin: 'https://10.0.0.1',
      path: '/',
      resource: 'link',
      binding,
    }).success,
    false,
  )
  assert.equal(
    FetchJob.safeParse({
      run: randomUUID(),
      origin: 'https://ok.auditfixture',
      path: '/',
      resource: 'link',
    }).success,
    false,
  )
})

await test('a refused external check is inconclusive while a missing page is broken', async () => {
  const statuses = [400, 401, 403, 405, 429, 999, 404, 410]
  const links = statuses.map((code) => 'https://other.example/' + code)
  const html = links.map((url) => '<a href="' + url + '">Link</a>').join('')
  const site: FetchPage = ({ path }) =>
    Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
  const result = await collect(origin, randomUUID(), 1, site, AbortSignal.timeout(5000))
  assert.ok(result.ok)
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      status: Number(path.slice(1)),
      redirects: 0,
      html: '',
      link: true,
    })
  const checked = await externalStatus(
    randomUUID(),
    result.details,
    [links],
    fetch,
    AbortSignal.timeout(5000),
  )
  const facts = checked.details.pages[0]?.facts?.external
  assert.equal(facts?.unverified, 6)
  assert.equal(facts?.broken, 2)
})

await test('external 301 without Location, A to B to A and an open chain give distinct evidence', async () => {
  const links = ['/missing', '/A', '/0'].map((path) => 'https://other.auditfixture' + path)
  const html = links.map((url) => '<a href="' + url + '">Link</a>').join('')
  const site: FetchPage = ({ path }) =>
    Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
  const result = await collect(origin, randomUUID(), 1, site, AbortSignal.timeout(5000))
  assert.ok(result.ok)
  const asked: string[] = []
  const fetch: FetchPage = ({ path }) => {
    asked.push(path)
    const location = path === '/A' ? '/B' : path === '/B' ? '/A' : '/' + (Number(path.slice(1)) + 1)
    return Promise.resolve({
      ok: true,
      path,
      status: 301,
      redirects: 0,
      html: '',
      link: true,
      ...(path !== '/missing' && { location }),
    })
  }
  const checked = await externalStatus(
    randomUUID(),
    result.details,
    [links],
    fetch,
    AbortSignal.timeout(5000),
  )
  const external = checked.details.pages[0]?.facts?.external
  assert.deepEqual(
    external?.proof?.map((item) => item.reason),
    ['missing', 'loop', 'open'],
  )
  assert.equal(external?.redirected, undefined)
  assert.equal(external?.unverified, 1)
  assert.deepEqual(asked, ['/missing', '/A', '/B', '/0', '/1', '/2', '/3'])
})

await test('rule set 10 is registered for levels, proofs and comparisons', async () => {
  const sql = await readFile(
    new URL('../../packages/database/migrations/rule_set_ten.sql', import.meta.url),
    'utf8',
  )
  const matches = /FUNCTION data\.rule_matches[\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  const groups = [
    ...matches.matchAll(/earlier IN \(([\d,]+)\) AND later IN \([\d,]+\) AND k IN \(([^)]*)\)/g),
  ]
  const withTen = new Set(
    groups.filter((g) => g[1]?.split(',').includes('10')).flatMap((g) => g[2]?.match(/[a-z_]+/g) ?? []),
  )
  // Every earlier rule except sitemap_missing compares with rule set 10. No new rule
  // compares with an older run.
  assert.deepEqual(
    [...withTen].toSorted(),
    Rules.options
      .slice(0, Rules.options.indexOf('rendered_content_delta'))
      .filter((rule) => !ten.includes(rule) && rule !== 'sitemap_missing')
      .toSorted(),
  )
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,10,/)
  const proof = /FUNCTION data\.page_observation\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  for (const rule of ten) assert.ok(proof.includes("'" + rule + "'"), rule)
  const settled = /FUNCTION data\.rule_settled[\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  // A page that left the index scope is not checked, never fixed.
  assert.match(settled, /'content_short'[\s\S]*?noindex[\s\S]*?THEN false/)
})

await test('1,001 distinct links keep measured problems without proving completeness', async () => {
  const links = Array.from({ length: 1001 }, (_, i) => '<a href="/p' + i + '">Open</a>').join('')
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ok: true,
      status: path === '/p0' ? 404 : 200,
      path: path === '/p1' ? '/moved' : path,
      redirects: path === '/p1' ? 1 : 0,
      html:
        path === '/'
          ? links
          : path === '/p2'
            ? '<meta name="robots" content="noindex">'
            : path === '/p3'
              ? '<link rel="canonical" href="/">'
              : '',
    })
  const result = await collect(origin, randomUUID(), 6, fetch, new AbortController().signal)
  assert.ok(result.ok)
  const home = result.details.pages[0]?.facts?.links
  assert.ok(home)
  assert.deepEqual([home.broken, home.redirected, home.noindex, home.canonical], [1, 1, 1, 1])
  assert.equal(home.body, undefined)
  assert.equal(result.coverage, 'partial')
})

await test('a sitemap island and three further clicks have no path from home', async () => {
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        path === '/' || path === '/3'
          ? '<main>End</main>'
          : '<a href="/' + (Number(path.slice(1)) + 1) + '">Next</a>',
    })
  const result = await collect(origin, randomUUID(), 10, fetch, new AbortController().signal, {
    sitemap: () => Promise.resolve({ paths: new Set(['/0']), limited: false }),
  })
  assert.ok(result.ok)
  const end = result.details.pages.find((p) => p.path === '/3')
  assert.ok(end?.facts)
  assert.equal(end.facts.depth, undefined)
  assert.ok(!end.issues.some((i) => i.rule === 'depth_high'))
})

await test('the skipped 51st parameter page could be another source', async () => {
  const listing = Array.from({ length: 51 }, (_, i) => '<a href="/shop?page=' + i + '">More</a>').join(
    '',
  )
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html: path === '/' ? '<a href="/target">Target</a>' + listing : '<main>Shop</main>',
    })
  const result = await collect(origin, randomUUID(), 100, fetch, new AbortController().signal)
  assert.ok(result.ok)
  assert.equal(result.coverage, 'partial')
  assert.equal(result.crawl.variantsSkipped, 1)
  const target = result.details.pages.find((p) => p.path === '/target')
  assert.ok(target?.facts)
  assert.equal(target.facts.links?.incomingMinimum, 1)
  assert.equal(target.facts.links?.incoming, undefined)
  assert.ok(!target.issues.some((i) => i.rule === 'links_weak' || i.rule === 'links_orphan'))
})
