import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditJobInput, PublicAudit } from '@crawlfoundry/contracts/audit'
import { CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  type Fetched,
  PublicHttpsBinding,
  PublicHttpsProfile,
  hostConnections,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { collect, type JournalEntry } from '@crawlfoundry/core/worker'
import { publicHttpsGateway } from '@crawlfoundry/worker/gateway'

const origin = 'https://garten.auditfixture'
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Article n links the next three articles and home. Each answer takes `latency` ms.
function site(size: number, latency = 0) {
  const requested: string[] = []
  let open = 0
  let peak = 0
  const page = async (path: string): Promise<Fetched> => {
    requested.push(path)
    peak = Math.max(peak, ++open)
    if (latency) await wait(latency)
    open--
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    if (path !== '/' && !(n >= 1 && n <= size))
      return { ok: true, path, status: 404, html: '', redirects: 0 }
    const links = [1, 2, 3]
      .map((step) => n + step)
      .filter((next) => next <= size)
      .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + '</a>')
      .join('')
    return {
      ok: true,
      path,
      status: 200,
      redirects: 0,
      elapsed: latency,
      headers: 5,
      html:
        '<html lang="de"><title>Gartenseite ' +
        n +
        '</title><meta name="description" content="Beschreibung ' +
        n +
        '"><h1>Seite ' +
        n +
        '</h1><nav><a href="/">Start</a></nav><main>' +
        links +
        '</main></html>',
    }
  }
  const fetch: FetchPage = ({ path }) => page(path)
  return { fetch, page, requested, peak: () => peak }
}
const listed = (paths: string[]) => () => Promise.resolve({ paths: new Set(paths), limited: false })

await test('parallel requests keep the report, order and journal of a sequential crawl', async () => {
  const one = site(120, 5)
  const sequential = await collect(origin, randomUUID(), 100, one.fetch, AbortSignal.timeout(20_000), {})
  const many = site(120, 5)
  const journal: JournalEntry[] = []
  const parallel = await collect(origin, randomUUID(), 100, many.fetch, AbortSignal.timeout(20_000), {
    parallel: 4,
    journal: {
      replay: [],
      record: (seq, entry) => {
        journal[seq] = entry
        return Promise.resolve(true)
      },
    },
  })
  assert.ok(sequential.ok && parallel.ok)
  assert.deepEqual(parallel.details, sequential.details)
  assert.equal(parallel.coverage, sequential.coverage)
  assert.ok(many.peak() > 1 && many.peak() <= 4, String(many.peak()))
  assert.equal(new Set(many.requested).size, many.requested.length)
  assert.ok(many.requested.length <= 100)
  // One entry per checked path in queue order, as without parallel requests.
  assert.deepEqual(
    journal.map((entry) => ('path' in entry ? entry.path : '')),
    one.requested,
  )
  // The request log has one entry per report page and the page keeps its timing.
  assert.equal(parallel.crawl.log.length, parallel.details.pages.length)
  const first = parallel.crawl.log[0]
  assert.ok(first && first[0] > 0 && first[2] === 0 && first[3] === 1)
  assert.equal(parallel.details.pages[0]?.facts?.technical?.elapsed, 5)
  assert.equal(parallel.details.pages[0]?.facts?.technical?.headers, 5)
})

await test('a rate limited host is paused and asked again instead of ending the run', async () => {
  const { page, requested } = site(30)
  let limited = 0
  const fetch: FetchPage = async ({ path }) => {
    // Every fifth request gets a 429 answer with a short pause.
    if (requested.length % 5 === 4 && limited < 6) {
      limited++
      requested.push('429 ' + path)
      return { ok: false, reason: 'throttled', retryAfter: 20 }
    }
    return page(path)
  }
  const result = await collect(origin, randomUUID(), 31, fetch, AbortSignal.timeout(20_000), {
    parallel: 3,
  })
  assert.ok(result.ok)
  assert.equal(result.details.pages.length, 31)
  assert.equal(result.coverage, 'complete')
  assert.equal(result.crawl.mode, 'links')
  assert.equal(result.crawl.throttled, limited)
  assert.ok(result.crawl.paused >= 20 * limited)
  // The repeated page records its tries.
  assert.ok(result.crawl.log.some((entry) => entry && entry[3] > 1))
})

await test('a host that keeps limiting falls back to its sitemap, then ends as partial', async () => {
  const { page } = site(60)
  let answered = 0
  let sitemapRead = 0
  // Twelve answers, then only rate limits.
  const fetch: FetchPage = async ({ path }) => {
    if (answered >= 12) return { ok: false, reason: 'throttled', retryAfter: 15 }
    answered++
    return page(path)
  }
  const sitemap = ['/artikel/50', '/artikel/2', '/artikel/51']
  const journal: JournalEntry[] = []
  const record = (seq: number, entry: JournalEntry) => {
    journal[seq] = structuredClone(entry)
    return Promise.resolve(true)
  }
  const run = randomUUID()
  const options = {
    parallel: 3,
    pauseBudget: 50,
    fallback: () => {
      sitemapRead++
      return listed(sitemap)()
    },
  }
  const result = await collect(origin, run, 60, fetch, AbortSignal.timeout(20_000), {
    ...options,
    journal: { replay: [], record },
  })
  assert.ok(result.ok)
  assert.equal(result.coverage, 'partial')
  assert.equal(result.crawl.mode, 'sitemap')
  assert.equal(result.crawl.stop, 'throttled')
  assert.equal(sitemapRead, 1)
  assert.ok(result.details.pages.length >= 1 && result.details.pages.length <= 12)
  assert.ok(journal.some((entry) => 'fallback' in entry))
  // A continued run replays pages and the fallback at the same position. The host
  // still limits, so it ends with the same report and reads no sitemap again.
  const resumed = await collect(origin, run, 60, fetch, AbortSignal.timeout(20_000), {
    ...options,
    journal: { replay: journal.slice(), record: () => Promise.resolve(true) },
  })
  assert.ok(resumed.ok)
  assert.deepEqual(resumed.details, result.details)
  assert.equal(resumed.crawl.mode, 'sitemap')
  assert.equal(sitemapRead, 1)
  // Without a fallback a limited links run ends as partial with its reason.
  answered = 0
  const plain = await collect(origin, randomUUID(), 60, fetch, AbortSignal.timeout(20_000), {
    pauseBudget: 50,
  })
  assert.ok(plain.ok)
  assert.equal(plain.crawl.stop, 'throttled')
  assert.equal(plain.crawl.mode, 'links')
  assert.equal(plain.details.pages.length, 12)
  // A limited first page fails the run as unreachable.
  answered = 12
  assert.deepEqual(
    await collect(origin, randomUUID(), 60, fetch, AbortSignal.timeout(20_000), { pauseBudget: 50 }),
    { ok: false, reason: 'unreachable' },
  )
})

await test('sitemap mode checks only sitemap URLs and a list only its paths', async () => {
  const one = site(40)
  const sitemap = await collect(origin, randomUUID(), 40, one.fetch, AbortSignal.timeout(20_000), {
    mode: 'sitemap',
    sitemap: listed(['/artikel/9', '/artikel/30', '/artikel/99']),
    parallel: 3,
  })
  assert.ok(sitemap.ok)
  assert.deepEqual(one.requested, ['/', '/artikel/9', '/artikel/30', '/artikel/99'])
  assert.equal(sitemap.crawl.mode, 'sitemap')
  assert.equal(sitemap.crawl.sitemapUnchecked, 0)
  const nine = sitemap.details.pages.find((p) => p.path === '/artikel/9')
  assert.equal(nine?.facts?.inSitemap, true)
  assert.equal(nine?.facts?.fromSitemap, true)
  assert.equal(sitemap.details.pages.find((p) => p.path === '/')?.facts?.inSitemap, undefined)
  const two = site(40)
  const list = await collect(origin, randomUUID(), 3, two.fetch, AbortSignal.timeout(20_000), {
    mode: 'list',
    urls: ['/artikel/4', '/artikel/7', '/artikel/8'],
    parallel: 3,
  })
  assert.ok(list.ok)
  assert.deepEqual(two.requested.toSorted(), ['/artikel/4', '/artikel/7', '/artikel/8'])
  assert.deepEqual(
    list.details.pages.map((p) => p.path),
    ['/artikel/4', '/artikel/7', '/artikel/8'],
  )
  assert.equal(list.coverage, 'partial')
  assert.equal(list.crawl.mode, 'list')
  assert.ok(CrawlData.safeParse(list.details).success)
})

await test('robots refusals are counted with four example paths', async () => {
  const { page } = site(20)
  const fetch: FetchPage = ({ path }) =>
    /^\/artikel\/(?:[2-9]|1\d)$/.test(path)
      ? Promise.resolve({ ok: false, reason: 'robots' })
      : page(path)
  const result = await collect(origin, randomUUID(), 20, fetch, AbortSignal.timeout(20_000), {})
  assert.ok(result.ok)
  assert.equal(result.crawl.blocked, 3)
  assert.deepEqual(result.crawl.blockedPaths, ['/artikel/2', '/artikel/3', '/artikel/4'])
  assert.equal(result.crawl.stop, 'skipped')
})

await test('crawl choices belong to single public HTML runs', () => {
  const approval = { approvalId: randomUUID(), version: 1, origin, confirmed: true } as const
  assert.ok(PublicAudit.safeParse({ ...approval, pageLimit: 500, crawl: 'sitemap' }).success)
  assert.ok(
    PublicAudit.safeParse({ ...approval, pageLimit: 2, crawl: 'list', urls: ['/a', '/b'] }).success,
  )
  for (const invalid of [
    { pageLimit: 1, crawl: 'list', urls: ['/a', '/b'] },
    { pageLimit: 5, crawl: 'list', urls: ['/a', '/a'] },
    { pageLimit: 5, crawl: 'list' },
    { pageLimit: 5, urls: ['/a'] },
    { pageLimit: 5, crawl: 'list', urls: ['https://garten.auditfixture/a'] },
    { pageLimit: 5, crawl: 'list', urls: ['/crawl-foundry-verification.txt'] },
    { pageLimit: 5, crawl: 'list', urls: ['/a'], scope: { exclude: ['/b'] } },
    { pageLimit: 5, crawl: 'sitemap', sitemap: true },
    { pageLimit: 5, crawl: 'sitemap', render: true },
  ])
    assert.equal(
      PublicAudit.safeParse({ ...approval, ...invalid }).success,
      false,
      JSON.stringify(invalid),
    )
  assert.equal(
    AuditJobInput.safeParse({ mode: 'sample', pageLimit: 5, crawl: 'sitemap' }).success,
    false,
  )
  assert.equal(hostConnections(undefined), 3)
  assert.equal(hostConnections('4'), 4)
  assert.equal(hostConnections('8'), 3)
})

await test('a 429 halves the gateway pool and pauses the host for its Retry-After', async () => {
  const binding = PublicHttpsBinding.parse({
    kind: 'public',
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  })
  const profile = PublicHttpsProfile.parse({ ...binding, origin, expiresAt: Date.now() + 3_600_000 })
  const ip = '93.184.216.10'
  const sent: string[] = []
  const service = publicHttpsGateway(
    profile,
    {
      approvalId: binding.approvalId,
      contact: 'crawler@garten.auditfixture',
      destinations: [ip],
      nameserver: '93.184.216.11',
      own: ['93.184.216.12'],
    },
    {
      isolated: () => undefined,
      resolve: () => Promise.resolve([ip]),
      send: (url) => {
        sent.push(url.pathname)
        if (url.pathname === '/robots.txt')
          return Promise.resolve({ status: 200, body: 'User-agent: *\nDisallow:' })
        if (url.pathname === '/busy')
          return Promise.resolve({ status: 429, body: '', retryAfter: 30_000 })
        return Promise.resolve({ status: 200, body: '<title>Garten</title>', security: 3 })
      },
    },
  )
  const run = randomUUID()
  const allow = () => Promise.resolve(true)
  const at = (path: string) =>
    service.fetchPage({ run, origin, path, binding }, AbortSignal.timeout(10_000), allow)
  const page = await at('/')
  assert.ok(page.ok && page.headers === 3 && page.elapsed !== undefined)
  assert.deepEqual(await at('/busy'), {
    ok: false,
    reason: 'throttled',
    retryAfter: 30_000,
    status: 429,
  })
  // While the host pauses, a request is answered at once and nothing is sent.
  const paused = await at('/other')
  assert.ok(!paused.ok && paused.reason === 'throttled' && (paused.retryAfter ?? 0) > 29_000)
  assert.deepEqual(sent, ['/robots.txt', '/', '/busy'])
})
