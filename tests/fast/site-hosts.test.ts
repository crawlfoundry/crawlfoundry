import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  HttpsBinding,
  PublicHttpsBinding,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import {
  CrawlData,
  Rule,
  ruleLevel,
  ruleVersion,
  type Observations,
} from '@crawlfoundry/contracts/evidence'
import { ruleText } from '@crawlfoundry/contracts/audit-export'
import { ruleComparable } from '@crawlfoundry/contracts/audit-stats'
import { files } from '../../packages/database/src/history.ts'
import { SiteCrawl } from '@crawlfoundry/contracts/audit'
import {
  registrableDomain,
  siteHostLimit,
  splitKey,
  subdomainBase,
  subdomainOf,
} from '@crawlfoundry/contracts/site-hosts'
import { siteGateway } from '@crawlfoundry/worker/gateway'
import { samples } from '@crawlfoundry/worker/sample'
import { analyze, check } from '../../packages/core/src/rules.ts'
import { httpStep } from '../../packages/core/src/host-rules.ts'
import { externalStatus, forgetExternalStatus } from '../../apps/worker/src/external-links.ts'

// Plan 13a and rule set 12. No public traffic: synthetic DNS, synthetic answers and
// the site crawl worker with a stub fetch service.
const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const blog = 'blog.' + domain
const ip = '93.184.216.10'
const own = ['93.184.216.12']
const contact = 'crawler@operator.auditfixture'
const isolated = () => undefined
const allow = () => Promise.resolve(true)
const identity = HttpsBinding.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  approvalId: randomUUID(),
})
const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
const target = (subdomains: boolean) => ({
  organizationId: identity.organizationId,
  workspaceId: identity.workspaceId,
  publicApprovalId: binding.approvalId,
  approvalId: null,
  domain,
  origin,
  accessRevision: 'b'.repeat(64),
  sampleTitle: null,
  sampleDescription: null,
  subdomains,
})
const issues = (facts: Observations | null | undefined) =>
  facts ? check(facts).map((issue) => issue.rule) : []

await test('subdomains stay below the registrable domain of the website', () => {
  assert.equal(registrableDomain('blog.garden.auditfixture'), 'garden.auditfixture')
  assert.equal(registrableDomain('shop.example.co.uk'), 'example.co.uk')
  assert.equal(registrableDomain('site.github.io'), undefined)
  assert.equal(subdomainBase('www.garden.auditfixture'), 'garden.auditfixture')
  // A workspace on a deeper name includes only its own descendants.
  assert.equal(subdomainBase('shop.garden.auditfixture'), 'shop.garden.auditfixture')
  assert.equal(subdomainOf(blog, domain), true)
  assert.equal(subdomainOf('a.b.' + domain, 'www.' + domain), true)
  for (const host of [
    domain,
    'www.' + domain,
    'other.auditfixture',
    'evilgarden.auditfixture',
    'garden.auditfixture.evil.auditfixture',
    'staging.' + domain,
    'dev.' + domain,
    'blog.shop.example.co.uk',
    'localhost',
  ])
    assert.equal(subdomainOf(host, domain), false, host)
  assert.equal(subdomainOf('docs.shop.example.co.uk', 'shop.example.co.uk'), true)
  assert.equal(subdomainOf('blog.example.co.uk', 'shop.example.co.uk'), false)
  assert.equal(subdomainOf('other.github.io', 'site.github.io'), false)
  assert.deepEqual(splitKey('//' + blog + '/a?b=1'), { host: blog, path: '/a?b=1' })
  assert.deepEqual(splitKey('/a'), { path: '/a' })
  assert.equal(SiteCrawl.safeParse({ pageLimit: 10, subdomains: true }).success, true)
  assert.equal(SiteCrawl.safeParse({ pageLimit: 10, subdomains: true, crawl: 'sitemap' }).success, false)
  assert.equal(SiteCrawl.safeParse({ pageLimit: 10, subdomains: false }).success, false)
})

// A stub fetch service: https pages of three hosts, plain http answers for probes.
function website() {
  const pages: Record<string, Record<string, string>> = {
    [origin]: {
      '/':
        '<title>Start</title><main><a href="/a">A</a><a href="https://' +
        blog +
        '/">Blog</a><a href="https://shop.other.auditfixture/">Fremd</a>' +
        '<a href="http://' +
        domain +
        '/a">A über HTTP</a></main>',
      '/a': '<title>A</title><main><a href="/">Start</a></main>',
    },
    ['https://' + blog]: {
      '/': '<title>Blog</title><main><a href="/post">Post</a><a href="' + origin + '/a">A</a></main>',
      '/post': '<title>Post</title><main><a href="/">Blog</a></main>',
    },
  }
  const probes: Record<string, Partial<Fetched & { ok: true }>> = {
    ['http://' + domain + '/']: { status: 301, location: origin + '/' },
    ['http://' + domain + '/a']: { status: 302, location: origin + '/a' },
    ['http://' + blog + '/']: { status: 200 },
  }
  const asked: string[] = []
  const fetch: FetchPage = (job) => {
    asked.push((job.resource ? job.resource + ' ' : '') + job.origin + job.path)
    if (job.resource === 'probe') {
      const answer = probes[job.origin + job.path] ?? { status: 404 }
      return Promise.resolve({
        ok: true,
        path: job.path,
        redirects: 0,
        html: '',
        probe: true,
        ...answer,
      } as Fetched)
    }
    if (job.resource) return Promise.resolve({ ok: false, reason: 'unsupported' })
    const html = pages[job.origin]?.[job.path]
    return Promise.resolve(
      html === undefined
        ? { ok: true, path: job.path, status: 404, html: '', redirects: 0 }
        : { ok: true, path: job.path, status: 200, html, redirects: 0 },
    )
  }
  return { fetch, asked }
}

await test('a crawl with subdomains numbers further hosts and never leaves the website', async () => {
  const { fetch, asked } = website()
  const result = await samples(undefined, fetch).run(
    randomUUID(),
    { mode: 'http', pageLimit: 25 },
    AbortSignal.timeout(8000),
    target(true),
    allow,
  )
  assert.ok(result && 'details' in result && result.details, JSON.stringify(result))
  const details = CrawlData.parse(result.details)
  assert.deepEqual(details.hosts, [blog])
  const listed = details.pages.map(
    (page) => (page.host ? details.hosts![page.host - 1] : '') + page.path,
  )
  assert.deepEqual(listed.sort(), ['/', '/a', blog + '/', blog + '/post'])
  // A foreign domain is only an external link target, never crawled.
  assert.ok(
    !asked.some((line) => !line.startsWith('link ') && line.includes('other.auditfixture')),
    asked.join(' | '),
  )
  // The link from the blog to the main site is an internal edge, not a new host.
  const index = (host: number | undefined, path: string) =>
    details.pages.findIndex((page) => page.host === host && page.path === path)
  assert.ok(details.links.some((e) => e.from === index(1, '/') && e.to === index(undefined, '/a')))
  // Rule set 12. Each crawled host's homepage and the http link target were asked.
  const home = details.pages[index(undefined, '/')]!
  const blogHome = details.pages[index(1, '/')]!
  const page = details.pages[index(undefined, '/a')]!
  assert.deepEqual(home.facts?.http, { state: 'redirect', status: 301 })
  assert.deepEqual(blogHome.facts?.http, { state: 'served', status: 200 })
  assert.deepEqual(page.facts?.http, { state: 'temporary', status: 302 })
  assert.ok(issues(blogHome.facts).includes('http_redirect_missing'))
  assert.ok(issues(page.facts).includes('http_redirect_temporary'))
  assert.ok(!issues(home.facts).includes('http_redirect_missing'))
  assert.ok(issues(home.facts).includes('link_http_internal'))
  assert.ok(!issues(home.facts).includes('external_link_insecure'))
  assert.deepEqual(
    home.issues.map((issue) => issue.rule),
    issues(home.facts),
  )
})

await test('without the choice a crawl stays on the workspace host', async () => {
  const { fetch, asked } = website()
  const result = await samples(undefined, fetch).run(
    randomUUID(),
    { mode: 'http', pageLimit: 25 },
    AbortSignal.timeout(8000),
    target(false),
    allow,
  )
  assert.ok(result && 'details' in result && result.details)
  assert.equal(result.details.hosts, undefined)
  assert.deepEqual(result.details.pages.map((page) => page.path).sort(), ['/', '/a'])
  assert.ok(!asked.some((line) => line.startsWith('https://' + blog)), asked.join(' | '))
})

await test('a gateway that refuses http probes leaves the run complete without http facts', async () => {
  // A gateway bound to one https origin (scheduled public runs) refuses every probe.
  const { fetch, asked } = website()
  const refusing: FetchPage = (job, signal, canFetch) =>
    job.resource === 'probe'
      ? (asked.push('refused ' + job.origin + job.path),
        Promise.resolve({ ok: false, reason: 'denied' }))
      : fetch(job, signal, canFetch)
  const result = await samples(undefined, refusing).run(
    randomUUID(),
    { mode: 'http', pageLimit: 25 },
    AbortSignal.timeout(8000),
    target(false),
    allow,
  )
  assert.ok(result && 'details' in result && result.details, JSON.stringify(result))
  assert.ok(result.details.pages.every((page) => page.facts?.http === undefined))
  // The first refusal ends the check, no further probe is asked.
  assert.equal(asked.filter((line) => line.startsWith('refused ')).length, 1)
})

await test('a subdomain with a private address or its own robots.txt gets no page request', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const calls: string[] = []
  const service = siteGateway(
    { contact, own },
    {
      isolated,
      resolve: (host) => Promise.resolve(host === 'intern.' + domain ? ['10.0.0.7'] : [ip]),
      send: (url, _address, policy) => {
        calls.push(url.href)
        now += 1001
        if (policy)
          return Promise.resolve(
            url.hostname === blog
              ? { status: 200, body: 'User-agent: *\nDisallow: /closed' }
              : { status: 404, body: '' },
          )
        if (url.protocol === 'http:')
          return Promise.resolve({ status: 301, location: origin + '/', body: '' })
        return Promise.resolve({ status: 200, body: '<title>x</title>' })
      },
    },
  )
  const run = randomUUID()
  const signal = AbortSignal.timeout(5000)
  const job = (from: string, path: string, resource?: 'probe') => ({
    run,
    origin: from,
    path,
    binding,
    ...(resource && { resource }),
  })
  assert.deepEqual(await service.fetchPage(job('https://intern.' + domain, '/'), signal, allow), {
    ok: false,
    reason: 'dns',
  })
  assert.ok(!calls.some((call) => call.includes('intern.')))
  assert.deepEqual(await service.fetchPage(job('https://' + blog, '/closed'), signal, allow), {
    ok: false,
    reason: 'robots',
  })
  assert.ok(!calls.includes('https://' + blog + '/closed'))
  const main = await service.fetchPage(job(origin, '/closed'), signal, allow)
  assert.equal(main.ok && main.status, 200)
  // Plain http only as a probe, and it reports the redirect instead of following it.
  assert.deepEqual(await service.fetchPage(job('http://' + domain, '/'), signal, allow), {
    ok: false,
    reason: 'denied',
  })
  const probe = await service.fetchPage(job('http://' + domain, '/', 'probe'), signal, allow)
  assert.deepEqual(probe, {
    ok: true,
    path: '/',
    redirects: 0,
    status: 301,
    html: '',
    location: origin + '/',
    probe: true,
  })
  // The probe asks the same permission as every crawl request.
  assert.deepEqual(
    await service.fetchPage(job('http://' + domain, '/', 'probe'), signal, () => Promise.resolve(false)),
    { ok: false, reason: 'denied' },
  )
})

await test('the http outcome follows the chain on the website only', () => {
  const site = (host: string) => host === domain || host === 'www.' + domain || host === blog
  const url = 'http://' + domain + '/a'
  assert.deepEqual(httpStep(url, [{ status: 301, location: origin + '/a' }], site), {
    state: { state: 'redirect', status: 301 },
  })
  assert.deepEqual(httpStep(url, [{ status: 308, location: 'https://www.' + domain + '/a' }], site), {
    state: { state: 'redirect', status: 308 },
  })
  assert.deepEqual(httpStep(url, [{ status: 307, location: origin + '/a' }], site), {
    state: { state: 'temporary', status: 307 },
  })
  assert.deepEqual(httpStep(url, [{ status: 301, location: 'http://www.' + domain + '/a' }], site), {
    next: 'http://www.' + domain + '/a',
  })
  assert.deepEqual(
    httpStep(
      url,
      [
        { status: 301, location: 'http://www.' + domain + '/a' },
        { status: 302, location: 'https://www.' + domain + '/a' },
      ],
      site,
    ),
    { state: { state: 'temporary', status: 302 } },
  )
  assert.deepEqual(httpStep(url, [{ status: 302, location: 'https://other.auditfixture/' }], site), {
    state: { state: 'elsewhere', status: 302 },
  })
  assert.deepEqual(httpStep(url, [{ status: 200 }], site), { state: { state: 'served', status: 200 } })
  assert.deepEqual(httpStep(url, [{ status: 404 }], site), {
    state: { state: 'unverified', status: 404 },
  })
  assert.deepEqual(
    httpStep('http://' + domain + '/artikel', [{ status: 301, location: origin + '/' }], site),
    {
      state: { state: 'elsewhere', status: 301 },
    },
  )
  assert.deepEqual(
    httpStep(url, [{ status: 301, location: origin + '/a' }], site, () => undefined),
    {
      state: { state: 'unverified', status: 301 },
    },
  )
  const chain = ['/b', '/c', '/d'].map((location) => ({ status: 301, location }))
  assert.deepEqual(httpStep(url, chain, site), { state: { state: 'unverified', status: 301 } })
  assert.deepEqual(httpStep(url, [{ status: 403 }], site), {
    state: { state: 'unverified', status: 403 },
  })
  const http = new Set<Rule>(['http_redirect_missing', 'http_redirect_temporary', 'link_http_internal'])
  const rules = (value: Observations['http'], version?: number): Rule[] =>
    check({ http: value } as Observations, version)
      .map((issue) => issue.rule)
      .filter((rule) => http.has(rule))
  assert.deepEqual(rules({ state: 'served', status: 200 }), ['http_redirect_missing'])
  assert.deepEqual(rules({ state: 'elsewhere', status: 302 }), ['http_redirect_missing'])
  assert.deepEqual(rules({ state: 'temporary', status: 302 }), ['http_redirect_temporary'])
  assert.deepEqual(rules({ state: 'redirect', status: 301 }), [])
  assert.deepEqual(rules({ state: 'unverified' }), [])
  // Rule set 11 never raises them.
  assert.deepEqual(rules({ state: 'served' }, 11), [])
  assert.equal(siteHostLimit, 50)
})

await test('external link checks retry silent targets once and reuse only authorized workspace successes', async () => {
  forgetExternalStatus()
  const facts = analyze('<title>x</title>', origin, '/').facts
  const details = CrawlData.parse({
    ruleVersion: 12,
    normalization: 1,
    pages: [{ path: '/', status: 200, facts, outgoing: 0, issues: check(facts) }],
    links: [],
  })
  const targets = [
    ['https://docs.auditfixture/a', 'https://docs.auditfixture/b', 'https://slow.auditfixture/'],
  ]
  const asked: string[] = []
  let slow = 0
  let status = 200
  const fetch: FetchPage = (job) => {
    asked.push(job.origin + job.path)
    if (job.origin === 'https://slow.auditfixture' && slow++ === 0)
      return Promise.resolve({ ok: false, reason: 'unreachable' })
    return Promise.resolve({ ok: true, path: job.path, status, html: '', redirects: 0, link: true })
  }
  const run = (tenant: string, workspaceId = 'a', fresh = false, approvalId = 'grant', allowed = true) =>
    externalStatus(
      randomUUID(),
      details,
      targets,
      fetch,
      AbortSignal.timeout(5000),
      undefined,
      undefined,
      {
        organizationId: tenant,
        workspaceId,
        revision: 'revision',
        approvalId,
        authorize: () => Promise.resolve(allowed),
        fresh,
      },
    )
  await run('org-a')
  assert.deepEqual(asked.toSorted(), [
    'https://docs.auditfixture/a',
    'https://docs.auditfixture/b',
    'https://slow.auditfixture/',
    'https://slow.auditfixture/',
  ])
  asked.length = 0
  await run('org-a')
  assert.deepEqual(asked, [])
  await run('org-b')
  assert.equal(asked.length, 3)
  asked.length = 0
  status = 404
  const broken = await run('org-a', 'b')
  assert.equal(asked.length, 3)
  assert.equal(broken.external[0]?.[2], 404)
  status = 200
  const another = await run('org-a', 'c')
  assert.equal(another.external[0]?.[2], 200)
  assert.equal(asked.length, 6)
  asked.length = 0
  const repaired = await run('org-a', 'b')
  assert.equal(repaired.external[0]?.[2], 200)
  assert.equal(asked.length, 3)
  await run('org-a', 'b', false, 'replacement')
  assert.equal(asked.length, 6)
  await run('org-a', 'b', true)
  assert.equal(asked.length, 9)
  await run('org-a', 'b', false, 'new-grant')
  assert.equal(asked.length, 12)
  const denied = await run('org-a', 'b', false, 'grant', false)
  assert.equal(asked.length, 12)
  assert.equal(denied.external[0]?.[2], null)
  forgetExternalStatus()
})

await test('rule set 12 is registered: levels, comparisons, proofs, fixes and migration order', async () => {
  const twelve = Rule.options.slice(
    Rule.options.indexOf('http_redirect_missing'),
    Rule.options.indexOf('device_content_delta'),
  )
  assert.deepEqual(twelve, ['http_redirect_missing', 'http_redirect_temporary', 'link_http_internal'])
  // Rule set 13 keeps them comparable (device-crawl.test.ts).
  assert.ok(ruleVersion >= 12)
  assert.deepEqual(
    twelve.map((rule) => ruleLevel(rule)),
    ['warning', 'info', 'warning'],
  )
  for (const rule of twelve) assert.ok(ruleText(rule).title && ruleText(rule).fix, rule)
  const sql = await readFile(
    new URL('../../packages/database/migrations/rule_set_twelve.sql', import.meta.url),
    'utf8',
  )
  const proof = /FUNCTION data\.page_observation\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  const settled = /FUNCTION data\.rule_settled\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  for (const rule of twelve) {
    assert.ok(proof.includes("'" + rule + "'"), rule)
    assert.ok(settled.includes("'" + rule + "'"), rule)
  }
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,12,/)
  // The new rules compare only within rule set 12, the rest as before.
  for (const rule of twelve) {
    assert.equal(ruleComparable(11, 12, rule), false, rule)
    assert.equal(ruleComparable(12, 12, rule), true, rule)
  }
  assert.equal(ruleComparable(11, 12, 'external_link_insecure'), false)
  assert.equal(ruleComparable(10, 11, 'external_link_insecure'), true)
  assert.equal(ruleComparable(11, 12, 'render_script_error'), true)
  assert.equal(ruleComparable(11, 12, 'mixed_content'), true)
  const at = files.indexOf('crawl_hosts.sql')
  assert.ok(at > 0)
  assert.deepEqual(files.slice(at, at + 2), ['crawl_hosts.sql', 'rule_set_twelve.sql'])
})
