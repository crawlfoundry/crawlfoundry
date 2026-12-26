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
import { ruleText } from '@crawlfoundry/contracts/audit-export'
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
  const alternates =
    '<link rel="alternate" hreflang="de" href="/a"><link rel="alternate" hreflang="en" href="/en/a">'
  only(page('<a href="/b">B</a>', '/a', alternates).facts, 'hreflang_default')
  only(
    page(
      '<a href="/b">B</a>',
      '/a',
      alternates +
        '<link rel="alternate" hreflang="en" href="/en/other">' +
        '<link rel="alternate" hreflang="x-default" href="/a">',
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
    if (path === '/loop') return Promise.resolve({ ok: false, reason: 'redirect' })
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
await test('external targets are checked once through the gateway: HEAD, GET on error, no robots.txt', async (t) => {
  const hits: string[] = []
  const server = createServer((req, res) => {
    const host = req.headers.host ?? ''
    hits.push(req.method + ' ' + host + req.url)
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
  assert.equal(external.checked, 5)
  assert.equal(external.broken, 2)
  assert.equal(external.redirected, 1)
  assert.equal(external.unverified, 2)
  assert.deepEqual(
    external.proof?.map((item) => [item.url, item.state, item.status]),
    [
      ['https://gone.linkfixture.auditfixture/missing', 'broken', 404],
      ['https://nowhere.linkfixture.auditfixture/x', 'broken', undefined],
      ['https://moved.linkfixture.auditfixture/old', 'redirect', 301],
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
  // Every request is a status check without robots.txt, at most HEAD plus one GET per target.
  assert.ok(jobs.every((job) => job.resource === 'link'))
  assert.ok(!hits.some((hit) => hit.endsWith('/robots.txt')))
  assert.deepEqual(hits.filter((hit) => hit.includes('ok.linkfixture')).toSorted(), [
    'HEAD ok.linkfixture.auditfixture/a',
    'HEAD ok.linkfixture.auditfixture/final',
  ])
  assert.deepEqual(
    hits.filter((hit) => hit.includes('gone.')),
    ['HEAD gone.linkfixture.auditfixture/missing', 'GET gone.linkfixture.auditfixture/missing'],
  )
  assert.deepEqual(
    hits.filter((hit) => hit.includes('headless.')),
    ['HEAD headless.linkfixture.auditfixture/x', 'GET headless.linkfixture.auditfixture/x'],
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
