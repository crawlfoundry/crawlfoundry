// Pages of the website beside pages of its competitors (site_comparisons.sql): known pages first,
// then links of the start page, one page of a host at a time, and only counts are kept.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { z } from 'zod'
import type { ComparisonStarted, ComparisonView } from '@crawlfoundry/contracts/agent/site-comparison'
import type { Fetched, FetchJob, FetchPage } from '@crawlfoundry/contracts/fetch'
import { siteComparison, startSiteComparison } from '@crawlfoundry/core'
import { readBenchmarkPage } from '@crawlfoundry/core/serp-benchmarks'
import { readComparedPage } from '@crawlfoundry/core/site-comparisons'
import { work } from '@crawlfoundry/database'
import { agentServer, without, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { save } from './market-lists-fixture.ts'
import { competitors, domain, pageHtml, rivals } from './site-comparison-fixture.ts'

type Started = z.infer<typeof ComparisonStarted>
type View = z.infer<typeof ComparisonView>
const read = <T>(reply: Reply, status = 200) => {
  assert.equal(reply.status, status, reply.text)
  return reply.body.data as T
}
const refused = ({ status, body }: Reply) => [status, body.error]
const never = new AbortController().signal
const [holz, laube] = rivals
const answered = (html: string, status = 200): Fetched => ({
  ...{ ok: true, path: '/', status, redirects: 0, html },
  response: { ttfb: 300, transferred: html.length },
})

await test('pages of a website are compared with pages of its competitors', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, owner } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  const jobs: { url: string; at: number }[] = []
  const pages: Record<string, (job: FetchJob) => Fetched> = {}
  let clock = Date.now() + 1000
  const fetch: FetchPage = async (job, _signal, authorize) => {
    assert.equal(await authorize?.(), true)
    assert.ok(job.binding && 'kind' in job.binding && job.binding.kind === 'public')
    jobs.push({ url: job.origin + job.path, at: clock })
    return { ...(pages[job.origin]?.(job) ?? answered(pageHtml())), path: job.path } as Fetched
  }
  const drain = async (step = 5001) => {
    for (let idle = 0, i = 0; i < 400; i++) {
      if (await readComparedPage(worker, fetch, never, clock)) idle = 0
      else if (++idle > 1) return
      else clock += step
    }
    throw new Error('The comparison did not end')
  }
  // The name of a website is part of what a connection was opened for.
  await competitors(t, a, [])
  const program = await server.connect('mcp')
  const start = (who = program) => server.call(who, 'audit_start', { action: 'competitor_pages' })
  const view = (input: object = {}, who = program) =>
    server.call(who, 'chrome_speed', { view: 'competitor_pages', ...input })
  const issue = (reply: Reply) => (reply.body.fields as { issue: string }[] | undefined)?.[0]?.issue
  let id = ''

  await suite.test('it needs a competitor and a crawler', async () => {
    const empty = await view()
    assert.partialDeepStrictEqual(read<View>(empty), { comparisonId: null, state: null, items: [] })
    assert.partialDeepStrictEqual(empty.body, {
      missing: [{ fields: ['items'], reason: 'not_measured' }],
    })
    assert.equal(issue(await start()), 'no_competitor')
    await competitors(t, a)
    // Nobody is told to wait for a crawler that was never there. One that just left may come back.
    const without = async () => {
      const reply = await start()
      assert.equal(reply.body.error, 'not_configured')
      assert.deepEqual(reply.body.fields, [{ path: 'crawler', issue: 'not_running' }])
      assert.doesNotMatch(reply.text, /Retry after|allowed values/)
    }
    await without()
    await work.markSiteCrawl(worker, false)
    await without()
    await work.markSiteCrawl(worker, true)
    await work.markSiteCrawl(worker, false)
    assert.deepEqual(refused(await start()), [503, 'unavailable'])
    await t.admin.query("UPDATE app.service_check SET seen=seen-300000 WHERE name='site_crawl'")
    await work.markSiteCrawl(worker, false)
    await without()
    await work.markSiteCrawl(worker, true)
  })
  await suite.test('known pages come first, links of the start page fill up to ten', async () => {
    const at = Math.floor(Date.now() / 86400000)
    const list = (rows: string[], type: string) => ({
      ...{ domain: holz },
      report: {
        ...{ type, delivery: 'purchase', total: rows.length },
        rows: rows.map((url) => ({ url, traffic: 9, links: 1, domains: 1 })),
      },
    })
    await save(
      ...([t, a, 'domainReport', 1] as const),
      list(
        [
          `https://www.${holz}/beliebt`,
          `https://${holz}/`,
          `https://${holz}/filter?a=1`,
          `http://${holz}/beliebt/`,
          'https://fremd.auditfixture/x',
        ],
        'pages',
      ),
    )
    const rest = await server.connect('api')
    const words = { market: 'DE', language: 'de', keywords: [{ phrase: 'gartenlaube' }] }
    read(await server.rest(rest, 'POST', `/api/v1/sites/${a}/keywords`, words))
    const { rows } = await t.admin.query<{ id: string }>(
      "SELECT id FROM data.keyword WHERE workspace_id=$1 AND phrase='gartenlaube'",
      [a],
    )
    await t.admin.query(
      `INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,location,depth,position,absolute,results,url)
       VALUES($1,$2,$3,$4,'manual','desktop','DE','de','',10,2,2,2,$5)`,
      [a, rows[0]?.id, at, at * 86400000, `https://${domain}/lauben`],
    )
    for (const [i, url] of [`https://${holz}/platz`, `https://${domain}/lauben`].entries())
      await t.admin.query(
        `INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
         VALUES($1,$2,$3,'',$4,$4,$5,$6)`,
        [a, rows[0]?.id, at, i + 1, new URL(url).hostname, url],
      )
    const links = Array.from({ length: 14 }, (_, i) => `/seite-${i + 1}`)
    pages[`https://${holz}`] = ({ path }) =>
      answered(pageHtml(path === '/' ? ['/platz', ...links] : links))
    pages[`https://${laube}`] = () => ({ ok: false, reason: 'robots' })
    const started = read<Started>(await start())
    assert.partialDeepStrictEqual(started, { state: 'running', websites: 3 })
    id = started.comparisonId ?? ''
    // One at a time for a website.
    assert.equal(read<Started>(await start()).comparisonId, id)
    await drain()
    const of = (host: string) =>
      jobs.flatMap(({ url }) => (new URL(url).hostname.endsWith(host) ? [url] : []))
    assert.deepEqual(of(holz), [
      `https://${holz}/`,
      `https://www.${holz}/beliebt`,
      `https://${holz}/platz`,
      ...links.slice(0, 7).map((path) => `https://${holz}${path}`),
    ])
    assert.deepEqual(of(domain), [`https://${domain}/`, `https://${domain}/lauben`])
    assert.deepEqual(of(laube), [`https://${laube}/`])
    // Five seconds between two pages of one website, with or without www.
    for (const host of [holz, domain]) {
      const times = jobs.flatMap(({ url, at }) => (new URL(url).hostname.endsWith(host) ? [at] : []))
      assert.ok(times.slice(1).every((time, i) => time - (times[i] ?? 0) > 5000))
    }
  })
  await suite.test('it shows websites side by side and one with its pages', async () => {
    const reply = await view()
    const found = read<View>(reply)
    assert.equal(found.state, 'complete')
    assert.deepEqual(
      found.items.map((site) => [site.domain, site.own, site.total, site.read, site.reason]),
      [
        [domain, true, 2, 2, null],
        [holz, false, 10, 10, null],
        [laube, false, 1, 0, 'robots'],
      ],
    )
    assert.partialDeepStrictEqual(found.items[1], {
      values: { response: 300, title: 10, files: 0, index: 10 },
      ratings: { response: 'good', files: null, title: 'good', structured: null },
      pages: { good: 10, medium: 0, poor: 0 },
    })
    assert.deepEqual([found.pages, found.findings], [[], []])
    assert.ok(reply.text.length < 6000)
    const one = read<View>(await view({ domain: 'www.' + holz }))
    assert.deepEqual([one.items.length, one.pages.length], [1, 10])
    assert.partialDeepStrictEqual(one.pages[1], {
      ...{ url: `https://www.${holz}/beliebt`, source: 'known', state: 'read', ms: 300, titles: 1 },
    })
    assert.deepEqual(refused(await view({ domain: 'fremd.auditfixture' })), [404, 'not_found'])
    // No text of a page is stored anywhere.
    const { rows } = await t.admin.query<{ facts: string }>(
      'SELECT row_to_json(p)::text AS facts FROM data.site_comparison_page p',
    )
    assert.ok(rows.length === 13 && rows.every(({ facts }) => !/Gartenhaus|Ignore|Holz/.test(facts)))
    const seen = await siteComparison(t.app, owner, a)
    assert.partialDeepStrictEqual(seen, { mayRun: true, ready: true, comparison: { id } })
  })
  await suite.test('programs see what belongs to other areas only with its right', async () => {
    const less = async (area: 'competitors' | 'domains') =>
      server.connect('mcp', { rights: without(area, 'read') })
    const own = await view({}, await less('competitors'))
    assert.deepEqual(
      read<View>(own).items.map((site) => site.domain),
      [domain],
    )
    assert.match(own.text, /no_right/)
    assert.doesNotMatch(own.text, new RegExp(holz))
    assert.deepEqual(refused(await start(await less('competitors'))), [403, 'forbidden'])
    const blind = await view({ domain: holz }, await less('domains'))
    assert.deepEqual(
      read<View>(blind)
        .pages.slice(0, 4)
        .map(({ url, source }) => [url, source]),
      [
        [`https://${holz}/`, 'home'],
        [null, 'known'],
        [`https://${holz}/platz`, 'known'],
        [`https://${holz}/seite-1`, 'link'],
      ],
    )
  })
  await suite.test('it goes to the trash and comes back', async () => {
    const rest = await server.connect('api')
    const path = `/api/v1/sites/${a}/site-comparison`
    const gone = read<{ label: string }>(await server.rest(rest, 'DELETE', `${path}/${id}`))
    assert.match(gone.label, new RegExp(`^${domain}, \\d{4}-\\d{2}-\\d{2}$`))
    assert.deepEqual(refused(await view({ comparisonId: id })), [404, 'not_found'])
    assert.equal(read<View>(await view()).comparisonId, null)
    read(await server.rest(rest, 'POST', `${path}/${id}/restore`, {}))
    assert.equal(read<View>(await view()).comparisonId, id)
  })
  await suite.test('a page that fails for a moment is asked again', async () => {
    let failures = 0
    pages[`https://${laube}`] = () =>
      ++failures < 3 ? { ok: false, reason: 'busy' } : answered(pageHtml())
    const { comparison } = await startSiteComparison(t.app, owner, a)
    assert.notEqual(comparison?.id, id)
    clock = Date.now() + 120_000
    await drain(30_001)
    const { sites } = await siteComparison(t.app, owner, a)
    assert.deepEqual([failures, sites.at(-1)?.read], [3, 1])
  })
  await suite.test('all readers keep the same distance to a website', async () => {
    const lookup = randomUUID()
    const urls = [`https://${domain}/lauben`, `https://${holz}/platz`]
    await t.admin.query(
      `INSERT INTO data.serp_lookup(id,workspace_id,order_id,kind,phrase,normalized,market,language,device,
         measured_at,asked,depth,position,url,value,created_at)
       VALUES($1,$2,$3,'page','laube','laube','DE','de','desktop',$4,10,10,1,$5,$6,$4)`,
      [
        ...[lookup, a, randomUUID(), Date.now() - 1000, urls[0]],
        JSON.stringify({
          ...{ depth: 10, ended: true },
          results: urls.map((url, i) => ({ absolute: i + 1, organic: i + 1, url, title: 'x' })),
        }),
      ],
    )
    read(await server.call(program, 'serp_benchmark', { lookupId: lookup }))
    await startSiteComparison(t.app, owner, a)
    clock += 60_000
    jobs.length = 0
    const turn = async () => [
      await readBenchmarkPage(worker, fetch, never, clock),
      await readBenchmarkPage(worker, fetch, never, clock),
      await readComparedPage(worker, fetch, never, clock),
      await readComparedPage(worker, fetch, never, clock),
    ]
    // The two websites of the result page rest, so only the third one is read.
    assert.deepEqual(await turn(), [true, true, true, false])
    assert.deepEqual(
      jobs.map(({ url }) => new URL(url).hostname),
      [domain, holz, laube],
    )
    await drain()
  })
  await suite.test('it ends with its connection and with its competitors', async () => {
    const guest = await server.connect('api')
    const path = `/api/v1/sites/${a}/site-comparison`
    const { comparisonId } = read<Started>(await server.rest(guest, 'POST', path, {}), 202)
    await server.end(guest)
    jobs.length = 0
    clock += 60_000
    await drain()
    assert.equal(jobs.length, 0)
    const ended = read<View>(await view({ comparisonId }))
    assert.deepEqual([ended.state, ended.items[0]?.reason], ['stopped', 'interrupted'])
    // Another domain is another website.
    await t.admin.query(
      `INSERT INTO data.site_comparison(workspace_id,epoch,actor,state,created_at,finished_at)
       VALUES($1,$2,'person','complete',1,1)`,
      [b, randomUUID()],
    )
    assert.ok((await siteComparison(t.app, owner, b)).comparison)
    await t.admin.query('UPDATE app.workspace SET domain=$1 WHERE id=$2', ['neu.auditfixture', b])
    assert.equal((await siteComparison(t.app, owner, b)).comparison, null)
  })
  await suite.test(
    'a day has a limit of 1,000 pages for a website and 100 runs for a host',
    async () => {
      const day = async (site: string, runs: number, count: number, host: string) => {
        const ids = await t.admin.query<{ id: string }>(
          `INSERT INTO data.site_comparison(workspace_id,epoch,actor,state,created_at,finished_at)
         SELECT $1,$2,$3,'complete',$4,$4 FROM generate_series(1,$5::int) RETURNING id`,
          [site, randomUUID(), owner.subject, Date.now(), runs],
        )
        await t.admin.query(
          `INSERT INTO data.site_comparison_page(comparison_id,place,host,url,source,state,reason,due_at,checked_at)
         SELECT c,n,$2,'https://'||$2||'/'||n,CASE n WHEN 0 THEN 'home' ELSE 'known' END,'unreachable','robots',1,1
         FROM unnest($1::uuid[]) c,generate_series(0,$3::int-1) n`,
          [ids.rows.map((row) => row.id), host, count],
        )
      }
      // Another website already sent a hundred comparisons to this competitor today.
      await day(b, 100, 1, holz)
      const { sites } = await startSiteComparison(t.app, owner, a)
      assert.deepEqual(
        sites.map(({ host, reason, total }) => [host, reason, total]),
        [
          [domain, null, 2],
          [holz, 'busy', 1],
          [laube, null, 1],
        ],
      )
      clock += 60_000
      await drain()
      await day(a, 10, 98, holz)
      await assert.rejects(startSiteComparison(t.app, owner, a), { code: 'limit_reached' })
      // Both comparisons share the pages of a day.
      const { rows } = await t.admin.query<{ id: string }>('SELECT id FROM data.serp_lookup LIMIT 1')
      await day(a, 1, 20, laube)
      const more = await server.call(program, 'serp_benchmark', { lookupId: rows[0]?.id, fresh: true })
      assert.deepEqual(refused(more), [409, 'limit_reached'])
    },
  )
})
