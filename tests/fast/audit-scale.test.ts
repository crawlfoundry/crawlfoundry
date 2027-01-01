import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AuditJobInput,
  PublicAudit,
  StartInput,
  auditPageLimit,
  auditRunBudget,
  renderPageLimit,
} from '@crawlfoundry/contracts/audit'
import { CrawlData, runLinkLimit } from '@crawlfoundry/contracts/evidence'
import { linkRows } from '../../packages/core/src/crawl-evidence.ts'
import {
  CrawlScope,
  FetchJob,
  PublicHttpsBinding,
  PublicHttpsProfile,
  excludeLimit,
  fetchRequestBytes,
  includeLimit,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { collect, type JournalEntry } from '@crawlfoundry/core/worker'
import { publicHttpsGateway } from '@crawlfoundry/worker/gateway'

await test('1,000 links on every page share the run budget from page 251 through 5,000', () => {
  const add = linkRows(5000)
  const link = { path: '/', placement: 'navigation' as const, flags: 0, anchor: 'Home' }
  const links = Array.from({ length: 1000 }, () => link)
  const rows = Array.from({ length: 250 }, (_, i) => add(i, links))
  assert.equal(rows[0]?.links.length, 1000)
  rows.push(add(250, links))
  assert.equal(
    rows.reduce((sum, row) => sum + row.links.length, 0),
    runLinkLimit,
  )
  for (let i = 251; i < 5000; i++) rows.push(add(i, links))
  assert.ok(rows.every((row) => row.links.length === 50))
  assert.equal(links.length, 1000)
})

const origin = 'https://garten.auditfixture'
const approval = { approvalId: randomUUID(), version: 1, origin, confirmed: true } as const

// A synthetic site with `size` article pages. Each links the next three and home.
function site(size: number, extra: (path: string) => string = () => '') {
  const requested: string[] = []
  const fetch: FetchPage = ({ path }) => {
    requested.push(path)
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    if (path !== '/' && !(n >= 1 && n <= size))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    const links = [1, 2, 3]
      .map((step) => n + step)
      .filter((next) => next <= size)
      .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + '</a>')
      .join('')
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      // Replaying the same page must retain its timing regardless of test runner load.
      elapsed: n + 1,
      html:
        '<html lang="de"><title>Seite ' +
        n +
        '</title><meta name="description" content="Beschreibung ' +
        n +
        '"><h1>Seite ' +
        n +
        '</h1><nav><a href="/">Start</a></nav><main>' +
        links +
        extra(path) +
        '</main></html>',
    })
  }
  return { fetch, requested }
}

await test('owner-checked runs accept 5,000 pages, every other start stays at 100', () => {
  assert.equal(auditPageLimit, 5000)
  assert.ok(PublicAudit.safeParse({ ...approval, pageLimit: 5000 }).success)
  assert.ok(!PublicAudit.safeParse({ ...approval, pageLimit: 5001 }).success)
  assert.ok(AuditJobInput.safeParse({ mode: 'http', pageLimit: 5000, sitemap: true }).success)
  assert.ok(StartInput.safeParse({ mode: 'http', pageLimit: 100 }).success)
  assert.ok(!StartInput.safeParse({ mode: 'http', pageLimit: 101 }).success)
  assert.ok(!StartInput.safeParse({ mode: 'sample', pageLimit: 5000 }).success)
  // A fully rendered audit stays small. Site crawls render within their own budget.
  assert.equal(renderPageLimit, 50)
  assert.ok(PublicAudit.safeParse({ ...approval, pageLimit: 50, render: true }).success)
  assert.ok(!PublicAudit.safeParse({ ...approval, pageLimit: 51, render: true }).success)
  // The run budget covers one request per second with headroom.
  assert.ok(auditRunBudget({ pageLimit: 5000 }) >= 5000 * 1000)
  assert.ok(auditRunBudget({ pageLimit: 50, render: true }) <= 50 * 60_000)
})

await test('a scope holds 50 included and 100 excluded prefixes and still fits the bridge', () => {
  const prefixes = (count: number, stem: string) =>
    Array.from({ length: count }, (_, i) => '/' + stem + '-' + 'ä'.repeat(18) + '-' + i)
  const largest = { include: prefixes(includeLimit, 'nur'), exclude: prefixes(excludeLimit, 'ohne') }
  assert.ok(CrawlScope.safeParse(largest).success)
  assert.ok(!CrawlScope.safeParse({ include: prefixes(includeLimit + 1, 'nur') }).success)
  assert.ok(!CrawlScope.safeParse({ exclude: prefixes(excludeLimit + 1, 'ohne') }).success)
  const job = FetchJob.parse({
    run: randomUUID(),
    origin,
    path: '/',
    scope: largest,
    binding: PublicHttpsBinding.parse({
      kind: 'public',
      organizationId: randomUUID(),
      workspaceId: randomUUID(),
      approvalId: randomUUID(),
    }),
  })
  assert.ok(Buffer.byteLength(JSON.stringify(job)) < fetchRequestBytes)
})

await test('the page limit caps the queue and the run, and every path is fetched once', async () => {
  const { fetch, requested } = site(400)
  const result = await collect(origin, randomUUID(), 300, fetch, AbortSignal.timeout(20_000), {})
  assert.ok(result.ok)
  assert.equal(result.details.pages.length, 300)
  assert.equal(result.coverage, 'partial')
  assert.equal(new Set(requested).size, requested.length)
  assert.ok(requested.length <= 300)
  assert.ok(CrawlData.safeParse(result.details).success)
  const checkpoint = CrawlData.parse(result.details)
  assert.equal(checkpoint.pages[0], result.details.pages[0])
  assert.equal(checkpoint.links, result.details.links)
  assert.ok(Object.isFrozen(checkpoint.pages[0]?.facts))
  assert.ok(Object.isFrozen(checkpoint.links[0]?.occurrences[0]))
  const altered = structuredClone(checkpoint)
  const page = altered.pages[0]
  assert.ok(page?.facts)
  page.facts.titles = -1
  assert.equal(CrawlData.safeParse(altered).success, false)
  const [first] = checkpoint.links
  assert.ok(first)
  assert.equal(CrawlData.safeParse({ ...checkpoint, links: [first, first] }).success, false)
})

await test('calendar traps, repeated segments and deep paths are bounded', async () => {
  // Every page links the next calendar days and a self-repeating path, endlessly.
  const requested: string[] = []
  const fetch: FetchPage = ({ path }) => {
    requested.push(path)
    const n = requested.length
    const days = [1, 2, 3]
      .map(
        (step) =>
          '<a href="/kalender/2026/' + ((n % 12) + 1) + '/' + ((n + step) % 28) + '/' + n + '">Tag</a>',
      )
      .join('')
    const loop = '<a href="' + (path === '/' ? '' : path) + '/x/x/x">Schleife</a>'
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html: '<title>Kalender ' + n + '</title><h1>Kalender</h1>' + days + loop,
    })
  }
  const limit = 2000
  const result = await collect(origin, randomUUID(), limit, fetch, AbortSignal.timeout(60_000), {})
  assert.ok(result.ok)
  // Skipped trap paths leave the run complete. Only a limit, the time or an abort cut it.
  assert.equal(result.crawl.stop, 'skipped')
  assert.equal(result.coverage, 'complete')
  const calendar = requested.filter((path) => path.startsWith('/kalender/'))
  assert.ok(calendar.length > 10)
  // One shared variant budget for paths that differ only in several numbers.
  assert.ok(calendar.length <= Math.max(50, limit / 20), String(calendar.length))
  assert.ok(!requested.some((path) => /(?:\/x){3}/.test(path)))
  assert.ok(requested.length < limit / 10)
})

await test('a continued run replays its journal and fetches no recorded path again', async () => {
  const run = randomUUID()
  const journal: JournalEntry[] = []
  const record = (seq: number, entry: JournalEntry) => {
    journal[seq] = structuredClone(entry)
    return Promise.resolve(true)
  }
  const first = site(150)
  const stop = new AbortController()
  const interrupting: FetchPage = async (job, signal) => {
    if (first.requested.length === 60) stop.abort()
    return first.fetch(job, signal)
  }
  await assert.rejects(
    collect(origin, run, 120, interrupting, stop.signal, { journal: { replay: [], record } }),
  )
  assert.equal(journal.length, 60)
  assert.equal(new Set(first.requested).size, first.requested.length)
  const second = site(150)
  const resumed = await collect(origin, run, 120, second.fetch, AbortSignal.timeout(20_000), {
    journal: { replay: journal.slice(), record },
  })
  // The request in flight at the interruption is the only one that may repeat.
  const repeated = second.requested.filter((path) => first.requested.includes(path))
  assert.ok(repeated.length <= 1, repeated.join(','))
  const fresh = site(150)
  const whole = await collect(origin, randomUUID(), 120, fresh.fetch, AbortSignal.timeout(20_000))
  assert.ok(resumed.ok && whole.ok)
  assert.deepEqual(resumed.details, whole.details)
  const offsets: number[] = []
  const replay = await collect(
    origin,
    run,
    120,
    () => assert.fail('refetched'),
    new AbortController().signal,
    {
      journal: {
        replay: journal.slice(0, 32),
        read: (seq) => {
          offsets.push(seq)
          return Promise.resolve(journal.slice(seq, seq + 32))
        },
        record: () => assert.fail('rewrote the prefix'),
      },
    },
  )
  assert.ok(replay.ok)
  assert.deepEqual(offsets.slice(0, 3), [32, 64, 96])
  assert.deepEqual(replay.details, whole.details)
  assert.equal(resumed.coverage, whole.coverage)
  const last = journal.at(-1)
  assert.ok(last && 'checked' in last)
  assert.equal(last.checked, first.requested.length + second.requested.length - repeated.length)
})

await test('links beyond the queue budget still distinguish content and repeated navigation', async () => {
  const urls = ['/a', '/b', '/c', '/d', '/bad']
  const extras = Array.from({ length: 12 }, (_, i) => '<a href="/more-' + i + '">More</a>').join('')
  const link = '<a href="/bad" rel="nofollow">Bad</a>'
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      status: path === '/bad' ? 404 : 200,
      redirects: 0,
      html: extras + '<nav>' + link + '</nav>' + (path === '/a' ? link : ''),
    })
  const run = await collect(origin, randomUUID(), urls.length, fetch, new AbortController().signal, {
    mode: 'list',
    urls,
  })
  assert.ok(run.ok)
  const { pages, links } = run.details
  assert.equal(pages[0]?.facts?.links?.nofollow, 2)
  assert.equal(pages[0]?.facts?.links?.broken, 1)
  assert.deepEqual(pages[1]?.facts?.links?.repeated, [
    { path: '/bad', pages: 3, states: ['nofollow', 'broken'] },
  ])
  assert.equal(pages[2]?.facts?.links?.broken, undefined)
  assert.equal(links.length, 5)
  assert.equal(CrawlData.safeParse({ ...run.details, pages: pages.slice(0, -1) }).success, false)
  const copy = structuredClone(run.details)
  const occurrence = copy.links[0]?.occurrences[0]
  assert.ok(occurrence)
  occurrence.flags = 8
  assert.equal(CrawlData.safeParse(copy).success, false)
})

await test('a cancelled replay stops between journal batches before another request', async () => {
  const stop = new AbortController()
  const entries: JournalEntry[] = []
  await collect(origin, randomUUID(), 30, site(35).fetch, stop.signal, {
    journal: {
      replay: [],
      record: (seq, entry) => {
        entries[seq] = structuredClone(entry)
        return Promise.resolve(true)
      },
    },
  })
  await assert.rejects(
    collect(origin, randomUUID(), 30, () => assert.fail('refetched'), stop.signal, {
      journal: {
        replay: entries.slice(0, 1),
        read: (seq) => {
          assert.equal(seq, 1)
          stop.abort()
          return Promise.resolve(entries.slice(seq))
        },
        record: () => assert.fail('rewrote the prefix'),
      },
    }),
    { name: 'AbortError' },
  )
})

await test('a run ends as partial at its stop time instead of failing', async () => {
  const { fetch, requested } = site(200)
  let now = 0
  const clock: FetchPage = async (job, signal) => {
    if (requested.length === 30) now = Date.now() + 60_000
    return fetch(job, signal)
  }
  const real = Date.now
  Date.now = () => Math.max(real(), now)
  try {
    const result = await collect(origin, randomUUID(), 200, clock, AbortSignal.timeout(20_000), {
      stopAt: real() + 30_000,
    })
    assert.ok(result.ok)
    assert.equal(result.coverage, 'partial')
    assert.equal(result.details.pages.length, 31)
  } finally {
    Date.now = real
  }
})

await test('the public gateway keeps a pool and a token bucket per host', async () => {
  const binding = PublicHttpsBinding.parse({
    kind: 'public',
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  })
  const profile = PublicHttpsProfile.parse({ ...binding, origin, expiresAt: Date.now() + 3_600_000 })
  const ip = '93.184.216.10'
  const sent: number[] = []
  let open = 0
  let peak = 0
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
      send: async (url) => {
        sent.push(performance.now())
        peak = Math.max(peak, ++open)
        await new Promise((resolve) => setTimeout(resolve, 900))
        open--
        return url.pathname === '/robots.txt'
          ? { status: 200, body: 'User-agent: *\nDisallow:' }
          : { status: 200, body: '<title>Garten</title>' }
      },
    },
  )
  const run = randomUUID()
  const allow = () => Promise.resolve(true)
  const replies = await Promise.all(
    Array.from({ length: 9 }, (_, i) =>
      service.fetchPage({ run, origin, path: '/a/' + i, binding }, AbortSignal.timeout(10_000), allow),
    ),
  )
  assert.ok(replies.every((reply) => reply.ok))
  // robots.txt once, then nine pages with at most three connections at a time.
  assert.equal(sent.length, 10)
  assert.ok(peak > 1 && peak <= 3, 'peak ' + peak)
  // Three requests per second on average, never a burst above the pool.
  const span = (sent.at(-1) ?? 0) - (sent[0] ?? 0)
  assert.ok(span >= ((sent.length - 3) / 3) * 1000 - 20, 'span ' + span.toFixed(0))
})
