import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { keywordOrders, work } from '@crawlfoundry/database'
import { agentServer, without, type Channel, type Program, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { boughtKeyword, supplierAgreement } from './bought-fixture.ts'
import { connectSearch } from './index-fixture.ts'
import { result, searchOn, storeReport } from './measured-fixture.ts'
import { twoRuns } from './two-runs-fixture.ts'

const domain = 'garten.auditfixture'
const page = (n: number) => `https://${domain}/artikel/${n}`
// Page 5 lost its title and clicks, page 7 only clicks. Page 20 is ten clicks away.
const base = searchOn(domain)
const report: GoogleReport = {
  ...base,
  groups: {
    ...base.groups,
    page: [
      result(page(5), [10, 400, 8], [50, 900, 4]),
      result(page(7), [5, 100, 6], [9, 120, 5]),
      result(page(20), [2, 900, 14], [1, 800, 15]),
    ],
  },
  queryPages: [
    { ...result('rosen schneiden', [8, 300, 7], [40, 700, 4]), page: page(5) },
    { ...result('rosen im topf', [2, 100, 9], [10, 200, 6]), page: page(5) },
  ],
}

type Missing = { fields: string[]; reason: string }[]
const dataOf = <T>(reply: Reply) => {
  assert.ok([200, 202].includes(reply.status), reply.text)
  return reply.body.data as T
}
const codeOf = ({ status, body }: Reply) => [status, body.error]
const gaps = ({ body }: Reply, reason: string) =>
  (body.missing as Missing).filter((gap) => gap.reason === reason).flatMap(({ fields }) => fields)

await test('a connection explains, checks and sets up one website', async (suite) => {
  await using t = await setup()
  const worker = await t.worker()
  const { a, b, owner } = t.fixture
  const { first, second } = await twoRuns(t, worker)
  const source = await connectSearch(t, a, owner.subject)
  await storeReport(t, source, report)
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const rest = await server.connect('api')
  const site = `/api/v1/sites/${a}`
  const ask = (name: string, args: object, by: Program = program) =>
    server.call(by, name, { site: domain, ...args })
  // What an answer costs the program that reads it.
  const sizes = new Map<string, number[]>()
  const question = (text: string) => async (name: string, args: object) => {
    const reply = await ask(name, args)
    dataOf(reply)
    const size = JSON.stringify(reply.body).length
    assert.ok(size < 6000, `${name} answered ${size} characters`)
    sizes.set(text, [...(sizes.get(text) ?? []), size])
    return reply
  }

  await suite.test('why did the health score fall', async () => {
    const next = question('Warum ist mein Health Score gefallen?')
    const compared = dataOf<{
      before: { id: string }
      after: { id: string }
      common: { pages: number; metrics: { metric: string; before: number; after: number }[] }
    }>(await next('audit_overview', { view: 'compare' }))
    assert.deepEqual([compared.before.id, compared.after.id], [first, second])
    // The second run lost a page. The score is compared over the 30 pages both runs checked.
    assert.equal(compared.common.pages, 30)
    const health = compared.common.metrics.find(({ metric }) => metric === 'health')
    assert.ok(health && health.after < health.before)
    const { items } = dataOf<{ items: { rule: string; new: number; fixed: number }[] }>(
      await next('audit_overview', { view: 'compare_findings' }),
    )
    assert.partialDeepStrictEqual(
      items.find(({ rule }) => rule === 'title_missing'),
      { new: 1, fixed: 0 },
    )
  })

  await suite.test('which pages lost clicks and have new findings', async () => {
    const next = question('Welche Seiten haben Klicks verloren und haben neue Fehler?')
    const { items } = dataOf<{ items: { path: string; clicks: number; clicksBefore: number }[] }>(
      await next('audit_overview', { view: 'compare_pages', state: 'new', lostClicks: true }),
    )
    assert.deepEqual(
      items.map((row) => [row.path, row.clicks, row.clicksBefore]),
      [['/artikel/5', 10, 50]],
    )
    const { sections } = dataOf<{
      sections: {
        findings: { items: { rule: string; fix: string }[] }
        search: { clicks: number; queries: { query: string }[] }
      }
    }>(await next('page_details', { url: '/artikel/5' }))
    assert.ok(sections.findings.items.some(({ rule, fix }) => rule === 'title_missing' && fix))
    assert.equal(sections.search.clicks, 10)
    assert.deepEqual(
      sections.search.queries.map(({ query }) => query),
      ['rosen schneiden', 'rosen im topf'],
    )
  })

  await suite.test('which page is too deep and still seen', async () => {
    const next = question('Welche Seite ist zu tief verlinkt und hat trotzdem Impressionen?')
    const { items } = dataOf<{ items: { path: string; depth: number; impressions: number }[] }>(
      await next('audit_links', { view: 'depth', minDepth: 4, minImpressions: 1 }),
    )
    assert.deepEqual(
      items.map((row) => [row.path, row.impressions]),
      [
        ['/artikel/20', 900],
        ['/artikel/7', 100],
      ],
    )
  })
  for (const [text, found] of sizes) suite.diagnostic(`${text} ${found.length}: ${found.join(', ')}`)

  await suite.test('search figures need their own right', async () => {
    const limited = await server.connect('mcp', { rights: without('search_console', 'read') })
    const details = await ask('page_details', { url: '/artikel/5' }, limited)
    assert.equal(dataOf<{ sections: { search: unknown } }>(details).sections.search, null)
    assert.ok(gaps(details, 'no_right').includes('sections.search'))
    assert.doesNotMatch(details.text, /rosen/)
    for (const args of [
      { view: 'compare_pages', state: 'new' },
      { view: 'compare_pages', state: 'new', lostClicks: true },
    ]) {
      const reply = await ask('audit_overview', args, limited)
      assert.ok(gaps(reply, 'no_right').includes('items.clicks'), reply.text)
    }
    const depth = await ask('audit_links', { view: 'depth', minImpressions: 1 }, limited)
    assert.ok(gaps(depth, 'no_right').includes('items.impressions'), depth.text)
    const closed = await ask('search_performance', { view: 'queries' }, limited)
    assert.deepEqual(codeOf(closed), [403, 'forbidden'])
  })

  await suite.test('links in one direction need their page', async () => {
    const links = (args: object) => ask('audit_links', { view: 'list', direction: 'in', ...args })
    const { status, body } = await links({})
    assert.deepEqual(
      [status, (body.fields as { path: string; issue: string }[])[0]],
      [400, { path: 'url', issue: 'required' }],
    )
    assert.equal((await links({ url: '/artikel/5' })).status, 200)
  })

  await suite.test('requested addresses by their answer', async () => {
    const log = async (query: string) =>
      dataOf<{ items: { status: number | null }[] }>(
        await server.rest(rest, 'GET', `${site}/audits/latest/log?${query}`),
      ).items
    const all = await log('limit=200')
    assert.ok(all.length > 25)
    const good = await log('status=2xx&limit=200')
    assert.equal(good.length, all.filter(({ status }) => status === 200).length)
    assert.ok((await log('status=4xx&limit=200')).every(({ status }) => status === 404))
  })

  await suite.test('an accepted finding goes to the trash and comes back', async () => {
    const entry = { rule: 'title_missing', scope: 'page', path: '/artikel/5', reason: 'Bewusst so.' }
    const add = () => server.rest(rest, 'POST', site + '/audit-exceptions', entry)
    const { id } = dataOf<{ id: string }>(await add())
    // The same place again is the same exception.
    assert.equal(dataOf<{ id: string }>(await add()).id, id)
    const accepted = async () => {
      const reply = await ask('page_details', { url: '/artikel/5', sections: ['findings'] })
      type Findings = { sections: { findings: { items: { rule: string; excepted: boolean }[] } } }
      const { items } = dataOf<Findings>(reply).sections.findings
      return items.find(({ rule }) => rule === 'title_missing')?.excepted
    }
    assert.equal(await accepted(), true)
    const at = `${site}/audit-exceptions/${id}`
    const keeper = await server.connect('api', { rights: without('audit', 'delete') })
    assert.deepEqual(codeOf(await server.rest(keeper, 'DELETE', at)), [403, 'forbidden'])
    const gone = dataOf(await server.rest(rest, 'DELETE', at))
    assert.deepEqual(dataOf(await server.rest(rest, 'DELETE', at)), gone)
    assert.equal((await server.rest(rest, 'GET', at)).status, 404)
    assert.equal(await accepted(), false)
    dataOf(await server.rest(rest, 'POST', at + '/restore', {}))
    assert.equal(await accepted(), true)
    assert.equal((await server.rest(rest, 'POST', at + '/restore', {})).status, 404)
    for (const [change, field] of [
      [{ path: 'https://anderswo.example/' }, 'path'],
      [{ scope: 'site' }, 'path'],
      [{ until: '2020-01-01' }, 'until'],
    ] as const) {
      const reply = await server.rest(rest, 'POST', site + '/audit-exceptions', { ...entry, ...change })
      assert.equal(reply.status, 400, reply.text)
      assert.equal((reply.body.fields as { path: string }[])[0]?.path, field)
    }
  })

  await suite.test('settings and profiles keep what a change does not name', async () => {
    const save = (args: object) => ask('audit_settings_save', args)
    const before = dataOf<{ revision: number; pageLimit: number }>(
      await ask('audit_overview', { view: 'settings' }),
    )
    const after = dataOf(await save({ action: 'settings', maxDepth: 6, revision: before.revision }))
    assert.partialDeepStrictEqual(after, { maxDepth: 6, pageLimit: before.pageLimit })
    const late = await save({ action: 'settings', maxDepth: 7, revision: before.revision })
    assert.deepEqual(codeOf(late), [409, 'conflict'])
    for (let n = 1; n <= 5; n++)
      dataOf(await save({ action: 'profile', name: 'Profil ' + n, pageLimit: 100 }))
    const sixth = await save({ action: 'profile', name: 'Profil 6', pageLimit: 100 })
    assert.deepEqual(codeOf(sixth), [409, 'limit_reached'])
    const twice = await save({ action: 'profile', name: 'Profil 1', pageLimit: 100 })
    assert.equal(twice.status, 409)
    const renamed = { action: 'profile_change', profileId: 'Profil 1', name: 'Ratgeber' }
    assert.partialDeepStrictEqual(dataOf(await save(renamed)), { id: 'Ratgeber', pageLimit: 100 })
    assert.equal((await save(renamed)).status, 404)
    const reader = await server.connect('mcp', { rights: without('audit', 'write') })
    const refused = await ask('audit_settings_save', { action: 'settings', maxDepth: 3 }, reader)
    assert.deepEqual(codeOf(refused), [403, 'forbidden'])
  })

  await suite.test('a crawl starts once, tells its progress and is stopped', async () => {
    await work.markSiteCrawl(worker, true)
    const plan = dataOf<{ ready: boolean; free: boolean; startIn: string }>(
      await ask('audit_preview', { pageLimit: 25 }),
    )
    assert.partialDeepStrictEqual(plan, { ready: true, free: true, startIn: 'here' })
    const requestId = randomUUID()
    const start = (args: object, by = program) =>
      ask('audit_start', { action: 'crawl', pageLimit: 25, ...args }, by)
    const { runId } = dataOf<{ runId: string }>(await start({ requestId }))
    assert.equal(dataOf<{ runId: string }>(await start({ requestId })).runId, runId)
    assert.deepEqual(codeOf(await start({ requestId, pageLimit: 30 })), [409, 'conflict'])
    assert.deepEqual(codeOf(await start({})), [409, 'conflict'])
    const reader = await server.connect('mcp', { rights: without('audit', 'run') })
    assert.deepEqual(codeOf(await start({ requestId }, reader)), [403, 'forbidden'])
    const progress = async () =>
      dataOf<{ state: string }>(await ask('audit_overview', { view: 'progress', runId })).state
    assert.equal(await progress(), 'queued')
    // Only the running website stops its run.
    const stop = (target: string) =>
      server.rest(rest, 'POST', `/api/v1/sites/${target}/audits/${runId}/cancel`, {})
    assert.equal((await stop(b)).status, 404)
    assert.partialDeepStrictEqual(dataOf(await stop(a)), { runId, stopping: false })
    assert.equal(await progress(), 'cancelled')
    assert.partialDeepStrictEqual(dataOf(await stop(a)), { stopping: false })
    // The pages of a finding become a small audit of their own.
    const again = dataOf<{ pageLimit: number }>(
      await ask('audit_start', { action: 'recheck', rule: 'title_missing' }),
    )
    assert.equal(again.pageLimit, 1)
    const { rows } = await t.admin.query<{ urls: string[] }>(
      `SELECT input->'urls' AS urls FROM jobs.operation WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [a],
    )
    assert.deepEqual(rows[0]?.urls, ['/artikel/5'])
  })

  await suite.test('bought values of a page wait for the agreement of the channel', async () => {
    const account = await boughtKeyword(t, a, page(5))
    // The account whose purchases this installation may read.
    const db = keywordOrders.withProfile(t.app, account, 'selfhost')
    await using server = await agentServer(t, { db })
    for (const channel of ['api', 'mcp'] satisfies Channel[]) {
      const reader = channel === 'api' ? rest : program
      const read = () =>
        channel === 'api'
          ? server.rest(
              reader,
              'GET',
              `${site}/audits/latest/pages/by-url?url=%2Fartikel%2F5&sections[]=keywords`,
            )
          : server.call(reader, 'page_details', { url: '/artikel/5', sections: ['keywords'] })
      type Keywords = {
        sections: { keywords: { total: number; items: { position: number; volume: number }[] } | null }
      }
      const values = async () => {
        const reply = await read()
        const row = dataOf<Keywords>(reply).sections.keywords?.items[0]
        const shut = gaps(reply, 'not_shared').map((field) => field.split('.').at(-1))
        return { position: row?.position ?? null, volume: row?.volume ?? null, shut: shut.sort() }
      }
      const hidden = { position: null, volume: null }
      const closed = await values()
      assert.partialDeepStrictEqual(closed, hidden)
      assert.ok(closed.shut.length, (await read()).text)
      const agree = (product: string, way: Channel) =>
        supplierAgreement(t, a, account, { product, way, recipient: reader.connection.id })
      // The agreement of the other channel opens nothing here.
      for (const product of ['keywordMetrics', 'organic'])
        await agree(product, channel === 'api' ? 'mcp' : 'api')
      assert.deepEqual(await values(), closed)
      for (const product of ['keywordMetrics', 'organic']) await agree(product, channel)
      assert.deepEqual(await values(), { position: 4, volume: 400, shut: [] })
    }
  })
  await worker.close()
})
