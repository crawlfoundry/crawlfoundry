// The comparison of pages, seen by an attacker: it must not become a crawler for foreign websites,
// never reach the own network, and show nothing to people and programs without the right to it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { siteComparison, startSiteComparison } from '@crawlfoundry/core'
import { readComparedPage } from '@crawlfoundry/core/site-comparisons'
import { siteComparisons, work } from '@crawlfoundry/database'
import { siteGateway } from '@crawlfoundry/worker/gateway'
import { workspaceCommand } from '../../packages/core/src/access.ts'
import { agentServer, without, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { competitors, domain, pageHtml, rivals } from './site-comparison-fixture.ts'

const refused = ({ status, body }: Reply) => [status, body.error]
const never = new AbortController().signal
const open = '93.184.216.10'
const [holz, laube] = rivals
const inside = 'innen.auditfixture'

await test('a comparison of pages opens nothing but what it was made for', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, c, owner, reader, other } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  await work.markSiteCrawl(worker, true)
  await competitors(t, a, [holz, laube, inside])
  const program = await server.connect('mcp')
  // The real fetch service with invented names and answers.
  const contacted: string[] = []
  const names: Record<string, string[]> = {
    ...Object.fromEntries([domain, holz, laube, 'www.' + laube].map((name) => [name, [open]])),
    [inside]: ['10.0.0.5'],
    ['www.' + inside]: ['169.254.169.254'],
  }
  const answers: Record<string, { location?: string; body: string }> = {
    [`${holz}/`]: {
      body: pageHtml([
        ...['https://10.0.0.1/admin', '//169.254.169.254/latest', 'http://localhost:5432/', '/ok'],
        ...['https://fremd.auditfixture/x', 'https://holz.auditfixture.fremd.auditfixture/y'],
        ...['javascript:alert(1)', '/suche?q=1', '/konto/login', 'https://holz.auditfixture:8443/z'],
      ]),
    },
    [`${laube}/`]: { location: 'https://169.254.169.254/latest/meta-data', body: 'geheim' },
    [`www.${laube}/`]: { location: 'https://127.0.0.1:3101/', body: 'geheim' },
  }
  const { fetchPage } = siteGateway(
    { contact: 'crawler@operator.auditfixture', own: ['93.184.216.12'] },
    {
      isolated: () => undefined,
      resolve: (host) => Promise.resolve(names[host] ?? []),
      send: (url, address, policy) => {
        contacted.push(`${address} ${url.hostname}${url.pathname}`)
        const { location, body } = answers[url.hostname + url.pathname] ?? { body: pageHtml() }
        if (policy) return Promise.resolve({ status: 404, body: '' })
        return Promise.resolve(location ? { status: 302, location, body } : { status: 200, body })
      },
    },
  )
  let clock = Date.now() + 1000
  const drain = async () => {
    for (let idle = 0; idle < 2; idle++, clock += 60_001)
      while (await readComparedPage(worker, fetchPage, never, clock)) idle = -1
  }
  const stored = async () => {
    const { rows } = await t.admin.query<{ url: string; state: string; reason: string | null }>(
      'SELECT url,state,reason FROM data.site_comparison_page ORDER BY place',
    )
    return rows
  }

  await suite.test('a page of a competitor leads neither inside nor to somebody else', async () => {
    const at = Math.floor(Date.now() / 86400000)
    await t.admin.query(
      `INSERT INTO data.keyword(id,workspace_id,phrase,normalized,source,market,language,device,location,engine,lists,tracked,created_at,updated_at)
       VALUES($1,$2,'laube','laube','manual','DE','de','desktop','','google','{}',true,$3,$3)`,
      [randomUUID(), a, Date.now()],
    )
    const { rows } = await t.admin.query<{ id: string }>('SELECT id FROM data.keyword LIMIT 1')
    await t.admin.query(
      `INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,location,depth,position,absolute,results,url)
       VALUES($1,$2,$3,$4,'manual','desktop','DE','de','',10,NULL,NULL,4,NULL)`,
      [a, rows[0]?.id, at, at * 86400000],
    )
    // Saved addresses that name one host and lead to another one.
    for (const [i, url] of [
      'https://10.0.0.1/geheim',
      'https://fremd.auditfixture/x',
      `https://${holz}@10.0.0.1/`,
      `https://${holz}/gut`,
    ].entries())
      await t.admin.query(
        `INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
         VALUES($1,$2,$3,'',$4,$4,$5,$6)`,
        [a, rows[0]?.id, at, i + 1, holz, url],
      )
    await startSiteComparison(t.app, owner, a)
    await drain()
    const pages = await stored()
    assert.deepEqual(
      pages.map(({ url, state, reason }) => [url, state, reason]),
      [
        [`https://${domain}/`, 'read', null],
        [`https://${holz}/`, 'read', null],
        [`https://${inside}/`, 'unreachable', 'dns'],
        [`https://${laube}/`, 'unreachable', 'redirect'],
        [`https://${holz}/gut`, 'read', null],
        [`https://${holz}/ok`, 'read', null],
      ],
    )
    // Only the public address of the invented names, and nothing about the inside is told.
    assert.ok(contacted.length > 6)
    assert.deepEqual(
      [...new Set(contacted.map((line) => line.split('/')[0]))].sort(),
      [domain, holz, laube, 'www.' + laube].map((name) => `${open} ${name}`).sort(),
    )
    assert.ok(!contacted.some((line) => /suche|login|admin/.test(line)))
  })
  await suite.test('nobody reads or starts it without the right to it', async () => {
    const { comparison } = await siteComparison(t.app, owner, a)
    assert.ok(comparison)
    assert.equal((await siteComparison(t.app, reader, a)).mayRun, false)
    await assert.rejects(startSiteComparison(t.app, reader, a), { code: 'forbidden' })
    for (const act of [siteComparison, startSiteComparison])
      await assert.rejects(act(t.app, other, a), { code: 'not_found' })
    // Its number says nothing on another website.
    await assert.rejects(siteComparison(t.app, owner, b, comparison.id), { code: 'not_found' })
    await assert.rejects(siteComparison(t.app, other, c, comparison.id), { code: 'not_found' })
    await assert.rejects(siteComparison(t.app, owner, a, randomUUID()), { code: 'not_found' })
    const path = `/api/v1/sites/${a}/site-comparison`
    const reading = await server.connect('api', { rights: without('audit', 'run') })
    assert.deepEqual(refused(await server.rest(reading, 'POST', path, {})), [403, 'forbidden'])
    const blind = await server.connect('api', { rights: without('audit', 'read') })
    assert.deepEqual(refused(await server.rest(blind, 'GET', path)), [403, 'forbidden'])
    const kept = await server.connect('api', { rights: without('audit', 'delete') })
    assert.deepEqual(refused(await server.rest(kept, 'DELETE', `${path}/${comparison.id}`)), [
      403,
      'forbidden',
    ])
    const foreign = server.call(program, 'chrome_speed', { view: 'competitor_pages', site: c })
    assert.deepEqual(refused(await foreign), [404, 'not_found'])
    // The route for people takes no program and no request without their session.
    const bare = await server.rest(reading, 'GET', `/api/v1/workspaces/${a}/site-comparison`)
    assert.ok(bare.status >= 400, bare.text)
  })
  await suite.test('the database refuses what the server would never ask', async () => {
    const ask = (site: WorkspaceId, host: string, url: string) =>
      workspaceCommand(t.app, owner, site, (tx, s) => siteComparisons.start(tx, s, [{ host, url }]))
    for (const [host, url] of [
      [holz, 'https://fremd.auditfixture/x'],
      [holz, `https://${holz}.fremd.auditfixture/x`],
      [holz, `https://${holz}@10.0.0.1/x`],
      [holz, `https://${holz}:8443/x`],
      [holz, `https://${holz}`],
      [holz, `http://${holz}/x`],
      [holz, `https://${laube}/x`],
      ['fremd.auditfixture', 'https://fremd.auditfixture/x'],
      ['10.0.0.1', 'https://10.0.0.1/x'],
    ] as const)
      await assert.rejects(ask(a, host, url), { code: 'forbidden' }, url)
    await assert.rejects(
      workspaceCommand(t.app, owner, a, (tx, s) =>
        siteComparisons.start(
          tx,
          s,
          Array.from({ length: 100 }, () => ({ host: holz, url: `https://${holz}/x` })),
        ),
      ),
    )
    // The web server has no way around the functions, neither to the rows nor to the reader.
    const app = new Client({ connectionString: t.urls.app })
    await app.connect()
    end.defer(() => app.end())
    for (const text of [
      'SELECT * FROM data.site_comparison',
      "UPDATE data.site_comparison_page SET url='https://10.0.0.1/'",
      'SELECT data.take_site_comparison(NULL)',
      `SELECT data.continue_site_comparison('${randomUUID()}',0)`,
      `SELECT data.finish_site_comparison('${randomUUID()}',0,1,'{}',false,NULL)`,
      `SELECT data.end_site_comparison('${randomUUID()}','complete')`,
    ])
      await assert.rejects(app.query(text), { code: '42501' }, text)
  })
  await suite.test('links of a start page stay on its website, whoever sends them', async () => {
    await startSiteComparison(t.app, owner, a)
    clock += 60_000
    let ticket: siteComparisons.ComparisonTicket | null
    while ((ticket = await siteComparisons.take(worker, clock)))
      if (ticket.url === `https://${holz}/`) break
    assert.ok(ticket)
    const found = {
      ...{ reason: null, status: 200 },
      facts: {
        ...{ ms: 1, bytes: 1, scripts: 0, styles: 0, images: 0, missingAlt: 0, titles: 1 },
        ...{ descriptions: 1, headings: 1, structured: 0, noindex: false, rules: [] },
      },
      links: [
        ...['https://10.0.0.1/x', 'https://fremd.auditfixture/x', `https://${holz}@10.0.0.1/x`],
        ...Array.from({ length: 30 }, (_, i) => `https://${holz}/n${i}`),
      ],
    }
    // An answer for another attempt is worth nothing.
    assert.equal(
      await siteComparisons.finish(worker, { ...ticket, attempt: 2 }, found, false, clock),
      false,
    )
    assert.equal(await siteComparisons.finish(worker, ticket, found, false, clock), true)
    assert.equal(await siteComparisons.finish(worker, ticket, found, false, clock), false)
    const { rows } = await t.admin.query<{ url: string }>(
      'SELECT url FROM data.site_comparison_page WHERE comparison_id=$1 AND host=$2',
      [ticket.comparison, holz],
    )
    assert.equal(rows.length, 10)
    assert.ok(rows.every(({ url }) => url.startsWith(`https://${holz}/`)))
  })
  await suite.test('a competitor somebody took out is neither read nor shown', async () => {
    await t.admin.query('DELETE FROM data.competitor WHERE workspace_id=$1 AND host=$2', [a, holz])
    contacted.length = 0
    clock += 130_000
    await drain()
    assert.ok(!contacted.some((line) => line.includes(holz)))
    const { sites } = await siteComparison(t.app, owner, a)
    assert.deepEqual(
      sites.map(({ host }) => host),
      [domain, inside, laube],
    )
  })
})
