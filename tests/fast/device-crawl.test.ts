import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  HttpsBinding,
  variesByAgent,
  type FetchJob,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { DeviceFacts, Rule, ruleLevel, ruleVersion } from '@crawlfoundry/contracts/evidence'
import { DeviceSummary } from '@crawlfoundry/contracts/devices'
import { checkGap, ruleText } from '@crawlfoundry/contracts/audit-export'
import { ruleComparable } from '@crawlfoundry/contracts/audit-stats'
import { samples } from '@crawlfoundry/worker/sample'
import { crawlerAgent } from '../../apps/worker/src/gateway/http.ts'
import { analyze, check } from '../../packages/core/src/rules.ts'
import { compareDevices, deviceRules } from '../../packages/core/src/device-rules.ts'
import { files } from '../../packages/database/src/history.ts'

// Rule set 13. Mobile and desktop per crawl (device-crawl.ts).
const thirteen = [
  'device_content_delta',
  'device_metadata_delta',
  'device_structured_missing',
  'device_links_missing',
  'mobile_alternate_invalid',
  'viewport_fixed',
] as const
const domain = 'devices.auditfixture'
const origin = 'https://' + domain
const target = {
  ...HttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  }),
  publicApprovalId: randomUUID(),
  approvalId: null,
  domain,
  origin,
  accessRevision: 'd'.repeat(64),
  sampleTitle: null,
  sampleDescription: null,
}
const approval = () => Promise.resolve(true)
const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">'
const words = (n: number) => 'Wort '.repeat(n)
// A blog template and a shop template. `desktop` adds what only the desktop
// version carries.
const blog = (n: number, extra = '') =>
  `<html><head><title>Blog ${n}</title>${viewport}</head><body><header class="top"><nav><a href="/">Start</a></nav></header>` +
  `<main class="post"><article><h1>Blog ${n}</h1><p>${words(120 + n)}</p>${extra}</article></main><footer class="foot"></footer></body></html>`
const shop = (n: number, desktop: boolean) =>
  `<html><head><title>Shop ${n}</title>${viewport}${
    desktop
      ? '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"P"}</script>'
      : ''
  }</head><body><div class="shell"><div class="grid"><h1>Shop ${n}</h1><p>${words(desktop ? 400 : 60)}</p>` +
  (desktop ? ['a', 'b', 'c', 'd', 'e'].map((x) => `<a href="/extra/${x}">${x}</a>`).join('') : '') +
  `</div></div></body></html>`
const home = (paths: string[]) =>
  `<html><head><title>Start</title>${viewport}</head><body><h1>Start</h1><p>${words(150)}</p>` +
  paths.map((path) => `<a href="${path}">${path}</a>`).join('') +
  '</body></html>'
type Corpus = (
  path: string,
  job: FetchJob,
) =>
  | string
  | { vary: true; html: string }
  | { separate: true }
  | { broken: 'loop' | 'missing' | 'limit' }
  | undefined
function serve(corpus: Corpus) {
  const asked: { path: string; device?: 'desktop' }[] = []
  const fetch: FetchPage = (job) => {
    // The http check of rule set 12 is not part of these runs.
    if (job.resource === 'probe') return Promise.resolve({ ok: false, reason: 'unsupported' })
    if (job.resource) return Promise.resolve({ ok: false, reason: 'unsupported' })
    asked.push({ path: job.path, ...(job.device && { device: job.device }) })
    const page = corpus(job.path, job)
    if (typeof page === 'object' && 'separate' in page)
      return Promise.resolve({
        ok: false,
        reason: 'redirect',
        redirectCause: 'away',
        targetHash: createHash('sha256').update('https://m.devices.auditfixture/').digest('hex'),
      } as const)
    if (typeof page === 'object' && 'broken' in page)
      return Promise.resolve({ ok: false, reason: 'redirect', redirectCause: page.broken } as const)
    if (page === undefined)
      return Promise.resolve({ ok: true, status: 404, redirects: 0, path: job.path, html: '' })
    const html = typeof page === 'string' ? page : page.html
    return Promise.resolve({
      ok: true as const,
      status: 200,
      redirects: 0,
      path: job.path,
      html,
      headers: 0,
      response: {
        ttfb: 5,
        transferred: html.length,
        ...(typeof page !== 'string' && { vary: 'Accept-Encoding, User-Agent' }),
      },
    })
  }
  return { fetch, asked }
}
async function crawl(corpus: Corpus, pageLimit = 40) {
  const { fetch, asked } = serve(corpus)
  const result = await samples(undefined, fetch).run(
    randomUUID(),
    { mode: 'http', pageLimit },
    AbortSignal.timeout(8000),
    target,
    approval,
  )
  assert.ok(result && 'details' in result && result.details, JSON.stringify(result).slice(0, 300))
  for (const page of result.details.pages)
    if (page.facts) assert.deepEqual(page.issues, check(page.facts))
  const device = 'device' in result ? DeviceSummary.parse(result.device) : undefined
  return { result, details: result.details, device, asked }
}
const blogPaths = Array.from({ length: 12 }, (_, i) => '/blog/' + (i + 1))
const shopPaths = Array.from({ length: 8 }, (_, i) => '/shop/' + (i + 1))

await test('the crawl sends a mobile user agent and fetches desktop only as named', () => {
  const mobile = crawlerAgent('crawler@devices.auditfixture')
  const desktop = crawlerAgent(undefined, 'desktop')
  assert.match(
    mobile,
    /Android.*Mobile Safari.*CrawlFoundry\/0\.1; \+mailto:crawler@devices\.auditfixture/,
  )
  assert.doesNotMatch(desktop, /Mobile|Android/)
  assert.equal(
    crawlerAgent(),
    mobile.replace('+mailto:crawler@devices.auditfixture', 'user-requested site audit'),
  )
  assert.match(desktop, /X11.*CrawlFoundry\/0\.1; user-requested site audit\)$/)
  assert.match(crawlerAgent('crawler@devices.auditfixture', 'desktop'), /X11.*CrawlFoundry\/0\.1/)
  // The crawler never claims to be Googlebot.
  assert.doesNotMatch(mobile + desktop, /Googlebot/i)
  assert.equal(variesByAgent({ ttfb: 1, transferred: 1, vary: 'Accept-Encoding, User-Agent' }), true)
  assert.equal(variesByAgent({ ttfb: 1, transferred: 1, vary: 'Sec-CH-UA-Mobile' }), false)
  assert.equal(variesByAgent({ ttfb: 1, transferred: 1, vary: '*' }), true)
  assert.equal(variesByAgent({ ttfb: 1, transferred: 1, vary: 'rsc, next-router-state-tree' }), false)
  assert.equal(variesByAgent({ ttfb: 1, transferred: 1, vary: 'X-User-Agent-Hint' }), false)
})

await test('identical versions cost only the template samples and store no desktop values', async () => {
  const { details, device, asked } = await crawl((path) =>
    path === '/'
      ? home(blogPaths)
      : blogPaths.includes(path)
        ? blog(Number(path.split('/')[2]))
        : undefined,
  )
  assert.ok(device)
  const desktop = asked.filter((item) => item.device)
  // Three samples of the blog template and of the homepage, plus at most a control page.
  assert.ok(desktop.length >= 4 && desktop.length <= 6, JSON.stringify(desktop))
  assert.equal(device.differing, 0)
  // Extra requests: the desktop ones and a mobile page fetched again for a late
  // control sample whose document was no longer held.
  const mobile = asked.filter((item) => !item.device).map((item) => item.path)
  assert.equal(device.requests, desktop.length + mobile.length - new Set(mobile).size)
  assert.ok(device.list.every((group) => group.decision === 'same'))
  // The desktop view keeps the mobile counts.
  assert.equal(device.desktop, undefined)
  for (const page of details.pages) {
    assert.ok(!page.facts?.device || Object.keys(page.facts.device).join() === 'why', page.path)
    assert.ok(!page.issues.some((issue) => issue.rule.startsWith('device_')), page.path)
  }
})

await test('a differing template is fetched as desktop page by page and raises the device rules', async () => {
  const { details, device, asked } = await crawl((path, job) =>
    path === '/'
      ? home([...blogPaths.slice(0, 4), ...shopPaths])
      : path.startsWith('/blog/')
        ? blog(Number(path.split('/')[2]))
        : path.startsWith('/shop/')
          ? shop(Number(path.split('/')[2]), job.device === 'desktop')
          : undefined,
  )
  assert.ok(device)
  const desktopShop = asked.filter((item) => item.device && item.path.startsWith('/shop/'))
  // Every shop page, the template decided after its samples, is compared once.
  assert.deepEqual(new Set(desktopShop.map((item) => item.path)), new Set(shopPaths))
  assert.equal(desktopShop.length, shopPaths.length)
  const group = device.list.find((item) => item.pattern.startsWith('/shop'))
  assert.equal(group?.decision, 'desktop')
  assert.ok(group?.reasons.includes('content') && group.reasons.includes('structured'))
  const page = details.pages.find((item) => item.path === '/shop/1')
  assert.ok(page?.facts?.device)
  assert.ok(DeviceFacts.safeParse(page.facts.device).success)
  const rules = page.issues.map((issue) => issue.rule)
  assert.ok(rules.includes('device_content_delta'))
  assert.ok(rules.includes('device_structured_missing'))
  assert.ok(rules.includes('device_links_missing'))
  // The extra desktop link targets are evidence, never crawled pages.
  assert.ok(!details.pages.some((item) => item.path.startsWith('/extra/')))
  // The blog stays mobile only after its samples.
  assert.ok(asked.filter((item) => item.device && item.path.startsWith('/blog/')).length <= 4)
  assert.ok(device.differing >= shopPaths.length)
})

await test('a single deviating sample decides its template and its metadata difference is named', async () => {
  const { details, device } = await crawl((path, job) =>
    path === '/'
      ? home(blogPaths)
      : path === '/blog/1' && job.device === 'desktop'
        ? blog(1).replace('<title>Blog 1</title>', '<title>Blog eins am Desktop</title>')
        : blogPaths.includes(path)
          ? blog(Number(path.split('/')[2]))
          : undefined,
  )
  assert.ok(device)
  const page = details.pages.find((item) => item.path === '/blog/1')
  assert.equal(page?.facts?.device?.title, 'Blog eins am Desktop')
  assert.ok(page?.issues.some((issue) => issue.rule === 'device_metadata_delta'))
  // The other blog pages carry no difference.
  assert.ok(
    details.pages
      .filter((item) => item.path.startsWith('/blog/') && item.path !== '/blog/1')
      .every((item) => !item.issues.some((issue) => issue.rule === 'device_metadata_delta')),
  )
})

await test('pages answering Vary: User-Agent are compared while their template is open', async () => {
  const { device, asked } = await crawl((path) =>
    path === '/'
      ? home(blogPaths)
      : blogPaths.includes(path)
        ? { vary: true, html: blog(Number(path.split('/')[2])) }
        : undefined,
  )
  assert.ok(device)
  assert.ok(device.vary >= blogPaths.length)
  assert.ok(asked.some((item) => item.device && item.path.startsWith('/blog/')))
})

await test('a mobile loop, missing target and sixth hop never substitute a desktop 200', async () => {
  for (const broken of ['loop', 'missing', 'limit'] as const) {
    const { details, asked } = await crawl((path, job) =>
      path === '/' ? home(['/mobile']) : job.device ? home([]) : { broken },
    )
    assert.ok(!asked.some((job) => job.path === '/mobile' && job.device))
    assert.ok(!details.pages.some((page) => page.path === '/mobile'))
    assert.equal(
      details.pages[0]?.issues.some((i) => i.rule === 'link_redirect_broken'),
      broken !== 'limit',
    )
  }
})

await test('a separate mobile address is crawled as desktop and needs its annotation', async () => {
  const annotated =
    '<link rel="alternate" media="only screen and (max-width: 640px)" href="https://m.devices.auditfixture/">'
  for (const mark of [false, true, 'wrong']) {
    const { details, device } = await crawl((path, job) =>
      job.device !== 'desktop'
        ? { separate: true as const }
        : path === '/'
          ? home([]).replace(
              '</head>',
              (mark === 'wrong'
                ? annotated.replace('fixture/', 'fixture/other')
                : mark
                  ? annotated
                  : '') + '</head>',
            )
          : undefined,
    )
    assert.ok(device)
    assert.equal(device.separate, 1)
    const page = details.pages.find((item) => item.path === '/')
    assert.equal(page?.facts?.device?.why, 'separate')
    assert.equal(
      page?.issues.some((issue) => issue.rule === 'mobile_alternate_invalid'),
      mark !== true,
    )
  }
})

await test('device comparisons use the full metadata, main text, type counts and a single buy link', async () => {
  const title = 'abc '.repeat(40)
  const html = (desktop: boolean) =>
    '<title>' +
    title +
    (desktop ? 'A' : 'B') +
    '</title>' +
    '<link rel="canonical" href="https://hidden.example/' +
    (desktop ? 'a' : 'b') +
    '">' +
    '<meta name="viewport" content="width=' +
    (desktop ? 'device-width' : '1024') +
    '">' +
    '<script type="application/ld+json">{"@type":"' +
    (desktop ? 'Product' : 'Organization') +
    '"}</script>' +
    '<main>' +
    (desktop ? 'Produkttext '.repeat(100) + '<a href="/buy">Kaufen</a>' : 'Sonstiges '.repeat(101)) +
    '</main>'
  const { details } = await crawl((path, job) =>
    path === '/' ? html(job.device === 'desktop') : undefined,
  )
  const page = details.pages[0]
  assert.ok(page?.facts?.device)
  const device = page.facts.device
  assert.ok(device.title)
  assert.equal(device.title, page.facts.title)
  assert.equal(device.canonical, 'external')
  assert.equal(device.structured, undefined)
  assert.equal(device.missingType, 'Product')
  assert.equal(device.words, undefined)
  assert.equal(device.missingWords, 101)
  assert.equal(device.added, 1)
  assert.ok(device.importantLink)
  assert.ok(device.lost?.includes('viewport_fixed'))
  for (const rule of thirteen.slice(0, 4))
    assert.ok(
      page.issues.some((issue) => issue.rule === rule),
      rule,
    )
  assert.doesNotMatch(JSON.stringify(device), /hidden\.example|Produkttext|Sonstiges/u)
})

await test('truncated link lists and a skipped block cannot prove absence on mobile', async () => {
  const markup = '<script type="application/ld+json">{"@type":"Product"}</script>'
  const mobile =
    '<a href="/same">x</a>'.repeat(1001) +
    '<script type="application/ld+json">{}</script>'.repeat(64) +
    markup
  const desktop = markup + '<main><a href="/buy">Kaufen</a></main>'
  const { details } = await crawl((path, job) =>
    path === '/' ? (job.device === 'desktop' ? desktop : mobile) : undefined,
  )
  const page = details.pages[0]
  assert.ok(page?.facts?.device?.linksLimited)
  assert.ok(page.facts.device.structuredLimited)
  for (const rule of ['device_links_missing', 'device_structured_missing'] as const) {
    assert.equal(checkGap(rule, { status: 200, issues: [], facts: page.facts }), 'sample')
    assert.ok(!page.issues.some((issue) => issue.rule === rule))
  }
})

await test('the desktop comparison reuses the render comparison and reports rule deltas', () => {
  const view = (html: string, path = '/a') => {
    const parsed = analyze(html, origin, path)
    return { status: 200, view: { facts: parsed.facts, links: parsed.links.map((link) => link.path) } }
  }
  const same = compareDevices(view(blog(1)), view(blog(1)))
  assert.deepEqual(same.reasons, [])
  assert.deepEqual(same.facts, {})
  const missingTitle = compareDevices(view(blog(1).replace('<title>Blog 1</title>', '')), view(blog(1)))
  assert.ok(missingTitle.reasons.includes('title'))
  const mobile = analyze(blog(1).replace('<title>Blog 1</title>', ''), origin, '/a').facts
  const facts = { ...mobile, device: { why: 'sample' as const, ...missingTitle.facts } }
  const delta = deviceRules(facts, facts.device, (f) => check(f))
  // The desktop version has the title the mobile version lacks.
  assert.ok(delta.lost.includes('title_missing'))
  // Its title is short, a finding only the desktop version has.
  assert.deepEqual(delta.gained, ['title_short'])
  const status = compareDevices({ status: 200, view: view(blog(1)).view }, { status: 404 })
  assert.deepEqual(status.reasons, ['status'])
  const broken = deviceRules(mobile, { why: 'sample', ...status.facts }, (f) => check(f))
  assert.deepEqual(broken.gained, ['http_error'])
  assert.deepEqual(broken.lost, [])
  const long = blog(1)
    .replace('Blog 1', 'a'.repeat(100))
    .replace('</head>', '<meta name="description" content="' + 'b'.repeat(200) + '"></head>')
  const changed = compareDevices(view(blog(1)), view(long))
  const rules = deviceRules(
    view(blog(1)).view.facts,
    { why: 'sample', ...changed.facts },
    (f) => check(f),
    changed.meta,
  )
  assert.ok(rules.gained.includes('title_long') && rules.gained.includes('description_long'))
  assert.ok(rules.lost.includes('title_short') && rules.lost.includes('description_missing'))
  // A fixed viewport width is a notice of its own, a missing tag stays viewport_missing.
  const fixed = analyze(
    blog(1).replace('width=device-width, initial-scale=1', 'width=1024'),
    origin,
    '/a',
  )
  assert.ok(check(fixed.facts).some((issue) => issue.rule === 'viewport_fixed'))
  assert.ok(
    !check(analyze(blog(1), origin, '/a').facts).some((issue) => issue.rule === 'viewport_fixed'),
  )
})

await test('rule set 13 is registered: levels, comparisons, proofs, fixes and migration order', async () => {
  assert.equal(ruleVersion, 16)
  assert.deepEqual(Rule.options.slice(Rule.options.indexOf('device_content_delta')), [
    ...thirteen,
    'asset_broken',
    'asset_large',
    'asset_empty',
    'asset_type',
    'asset_cache',
    'asset_slow',
    'soft_404',
  ])
  assert.deepEqual(
    thirteen.map((rule) => ruleLevel(rule)),
    ['warning', 'warning', 'warning', 'warning', 'warning', 'info'],
  )
  for (const rule of thirteen) assert.ok(ruleText(rule).title && ruleText(rule).fix, rule)
  const sql = await readFile(
    new URL('../../packages/database/migrations/rule_set_thirteen.sql', import.meta.url),
    'utf8',
  )
  const proof = /FUNCTION data\.page_observation\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  const settled = /FUNCTION data\.rule_settled\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  for (const rule of thirteen) {
    assert.ok(proof.includes("'" + rule + "'"), rule)
    assert.ok(settled.includes("'" + rule + "'"), rule)
  }
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,13,/)
  // The new rules compare only within rule set 13, every earlier rule as before.
  for (const rule of thirteen) {
    assert.equal(ruleComparable(12, 13, rule), false, rule)
    assert.equal(ruleComparable(13, 13, rule), true, rule)
    assert.equal(ruleComparable(13, 14, rule), true, rule)
  }
  for (const rule of [
    'http_redirect_missing',
    'link_http_internal',
    'external_link_insecure',
    'mixed_content',
  ])
    assert.equal(ruleComparable(12, 13, rule), true, rule)
  assert.equal(ruleComparable(11, 13, 'external_link_insecure'), false)
  // Every group of the SQL comparison reaches rule set 13.
  const matches = /FUNCTION data\.rule_matches[\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  for (const group of matches.matchAll(/later IN \(([\d,]+)\)/g)) {
    const versions = group[1]?.split(',') ?? []
    if (!versions.includes('12')) continue
    assert.ok(versions.includes('13'), group[0])
  }
  const at = files.indexOf('audit_devices.sql')
  assert.ok(at > files.indexOf('rule_set_twelve.sql'))
  assert.deepEqual(files.slice(at, at + 2), ['audit_devices.sql', 'rule_set_thirteen.sql'])
})
