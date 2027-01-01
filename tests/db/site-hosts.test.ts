import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  agentConnections,
  auditComparedPages,
  auditFindingPages,
  auditFindings,
  auditPages,
  auditLinkDepth,
  auditSeenPages,
  exportAudit,
  exportService,
  exportSources,
  getAuditInsights,
  getOperation,
  pageDetails,
  urlEvidence,
  startSiteCrawl,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import { pageAddress } from '@crawlfoundry/contracts/evidence'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { listScopes, work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { agentServer, type AgentServer } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { exportRows } from './export-rows.ts'

// Plan 13a. Synthetic pages only. The fetch adapter never opens a connection.
const garden = 'garten.auditfixture'
const blog = 'blog.' + garden
const pages: FetchPage = ({ origin, path, resource }) => {
  if (resource === 'probe')
    return Promise.resolve({
      ok: true,
      path,
      status: 301,
      redirects: 0,
      html: '',
      location: 'https://' + new URL(origin).hostname + path,
      probe: true,
    })
  if (resource) return Promise.resolve({ ok: false, reason: 'unsupported' })
  const onBlog = origin === 'https://' + blog
  return Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html:
      '<html lang="de"><title>' +
      (onBlog ? 'Blog ' : 'Garten ') +
      path +
      '</title><main><p>' +
      'Rasen und Beete brauchen Pflege. '.repeat(20) +
      '</p><a href="/a">A</a>' +
      (onBlog ? '' : '<a href="https://' + blog + '/">Blog</a>') +
      '</main></html>',
  })
}

async function reports(t: TestSystem, server: AgentServer, auditId: AuditId, expected: string) {
  const { a, c, other, owner, org } = t.fixture
  const format = 'markdown'
  const rule = 'heading_missing'
  const api = await server.connect('api', { rights: { audit: ['read'] } })
  const mcp = await server.connect('mcp', { rights: { audit: ['read'] } })
  const path = `/api/v1/sites/${a}/audits/${auditId}/export?format=markdown`
  const input = { view: 'export', auditId, format, rule }
  const rest = await server.rest(api, 'GET', path + '&rule=' + rule)
  const tool = await server.call(mcp, 'audit_site_read', input)
  const shared = await server.call(mcp, 'exports_create', {
    view: 'file',
    kind: 'audit.findings',
    format,
    filter: { audit: auditId, rule },
  })
  for (const result of [rest, tool, shared]) {
    assert.equal(result.status, 200)
    const file = FileReady.parse(result.body.data)
    assert.equal(file.format, format)
    assert.match(file.name, /\.md$/)
    assert.equal(file.rows, 4)
    const download = await server.request(file.url, {
      headers: result === rest ? { authorization: 'Bearer ' + api.token } : { cookie: 'owner' },
    })
    assert.equal(download.status, 200)
    assert.match(download.headers.get('content-type') ?? '', /^text\/markdown/)
    assert.equal(await download.text(), expected)
  }
  const files = exportService(t.app, exportSources(t.app))
  const file = FileReady.parse(rest.body.data)
  await assert.rejects(
    files.create(owner, a, { kind: 'audit.pages', format: 'pdf', filter: { audit: auditId } }),
    { code: 'invalid_request' },
  )
  await assert.rejects(files.open(other, c, file.id), { code: 'not_found' })
  await assert.rejects(
    files.create(other, c, {
      kind: 'audit.findings',
      format,
      filter: { audit: auditId },
    }),
    { code: 'not_found' },
  )
  assert.equal((await server.rest(api, 'GET', path + '&type=links')).body.error, 'invalid_request')
  const invalid = await server.call(mcp, 'exports_create', {
    view: 'file',
    kind: 'audit.findings',
    format,
    filter: { audit: auditId, severity: 'error' },
  })
  assert.equal(invalid.body.error, 'invalid_request')
  const denied = await server.connect('mcp', { rights: { sites: ['read'] } })
  assert.equal((await server.call(denied, 'audit_site_read', input)).status, 403)
  await agentConnections.changeConnection(t.app, owner, org, api.connection.id, {
    rights: { sites: ['read'] },
  })
  const revoked = await server.request(file.url, { headers: { authorization: 'Bearer ' + api.token } })
  assert.equal(revoked.status, 404)
  await agentConnections.changeConnection(t.app, owner, org, api.connection.id, {
    rights: { audit: ['read'] },
  })
  assert.equal((await server.request(file.url, { headers: { cookie: 'owner' } })).status, 200)
  await t.admin.query('UPDATE app.export_file SET expires_at=1 WHERE id=$1', [file.id])
  assert.equal((await server.request(file.url, { headers: { cookie: 'owner' } })).status, 404)
  await t.admin.query('DELETE FROM data.audit_page WHERE audit_id=$1', [auditId])
  assert.equal((await server.rest(api, 'GET', path)).body.error, 'detail_expired')
  assert.equal((await server.call(mcp, 'audit_site_read', input)).body.error, 'detail_expired')
}

await test('a crawl with subdomains stores further hosts by number and keeps paths apart', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(`UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1`, [a, garden])
    await work.markSiteCrawl(worker, true)
    // Only a crawl that follows links may include subdomains.
    await assert.rejects(
      startSiteCrawl(t.app, editor, a, randomUUID(), {
        pageLimit: 3,
        crawl: 'list',
        urls: ['/'],
        subdomains: true,
      } as never),
    )
    // The choice is recorded only through the admission.
    await assert.rejects(t.admin.query('SELECT jobs.include_subdomains($1)', [randomUUID()]))
    const key = randomUUID()
    const started = await startSiteCrawl(t.app, editor, a, key, { pageLimit: 10, subdomains: true })
    const chosen = await t.admin.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM jobs.crawl_hosts WHERE operation_id=$1',
      [started.operationId],
    )
    assert.equal(chosen.rows[0]?.workspace_id, a)
    // The same key with another choice is a different request.
    await assert.rejects(startSiteCrawl(t.app, editor, a, key, { pageLimit: 10 }), /conflict/)
    await processAudit(worker, samples(undefined, pages), started.operationId)
    const done = await t.admin.query<{ status: string }>(
      'SELECT status FROM jobs.operation WHERE id=$1',
      [started.operationId],
    )
    assert.equal(done.rows[0]?.status, 'completed')
    const stored = await t.admin.query<{ path: string; host: number; name: string | null }>(
      `SELECT u.path,u.host,h.name FROM data.audit_page p
       JOIN jobs.operation j ON j.result_id=p.audit_id
       JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
       LEFT JOIN data.site_host h ON h.workspace_id=u.workspace_id AND h.id=u.host
       WHERE j.id=$1 ORDER BY p.ordinal`,
      [started.operationId],
    )
    assert.deepEqual(stored.rows.map((row) => (row.name ?? '') + row.path).toSorted(), [
      '/',
      '/a',
      blog + '/',
      blog + '/a',
    ])
    assert.ok(stored.rows.every((row) => (row.name === null) === (row.host === 0)))
    const { auditId } = await getOperation(t.app, editor, a, started.operationId)
    assert.ok(auditId)
    const [scope] = await t.app.read(editor, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...editor, expectedAccess: scope.stamp }
    const rule = 'heading_missing'
    const query = { audit: auditId }
    const inventory = await auditPages(t.app, actor, a, query)
    const findings = await auditFindingPages(t.app, actor, a, { ...query, rule })
    const seen = await auditSeenPages(t.app, actor, a, { ...query, clicks: true })
    const depth = await auditLinkDepth(t.app, actor, a, query)
    for (const rows of [inventory.items, findings.items, seen.items, depth.items]) {
      assert.deepEqual(rows.map(({ host, path }) => (host ?? '') + path).toSorted(), [
        '/',
        '/a',
        blog + '/',
        blog + '/a',
      ])
    }
    const target = { workspaceId: a, auditId }
    const proofs = await auditFindings(t.app, actor, { ...target, rule })
    const pagesView = await getAuditInsights(t.app, actor, target, { part: 'inventory' })
    assert.equal(pagesView.part, 'inventory')
    const addresses = inventory.items.map(pageAddress).toSorted()
    assert.deepEqual(pagesView.rows.map(pageAddress).toSorted(), addresses)
    const observations = proofs.findings.map((item) => item.observation)
    assert.deepEqual(observations.map(pageAddress).toSorted(), addresses)
    const sub = observations.find((row) => row.host === blog && row.path === '/a')
    assert.ok(sub)
    const detail = await urlEvidence(t.app, actor, { ...target, urlId: sub.urlId })
    assert.equal(pageAddress(detail.page), 'https://' + blog + '/a')
    const byUrl = await pageDetails(t.app, actor, a, {
      ...query,
      url: pageAddress(sub),
      include: ['summary', 'chrome_speed'],
    })
    assert.deepEqual(byUrl.page, { urlId: sub.urlId, host: blog, path: '/a' })
    assert.deepEqual(byUrl.sections.chrome_speed, { missing: 'not_measured', source: null })
    const foreign = { workspaceId: t.fixture.c, auditId }
    await assert.rejects(auditFindings(t.app, t.fixture.other, { ...foreign, rule }))
    await assert.rejects(urlEvidence(t.app, t.fixture.other, { ...foreign, urlId: sub.urlId }))
    await assert.rejects(exportAudit(t.app, t.fixture.other, foreign, { format: 'json' }))
    await assert.rejects(exportRows(t, t.fixture.other, t.fixture.c, 'audit.links', query), {
      code: 'not_found',
    })
    const links = await getAuditInsights(t.app, actor, target, { part: 'links' })
    assert.equal(links.part, 'links')
    const pairs = links.rows.map(({ source, target }) => [pageAddress(source), pageAddress(target)])
    const main = 'https://' + garden + '/'
    const subdomain = 'https://' + blog + '/'
    for (const pair of [
      [main, main + 'a'],
      [main, subdomain],
      [subdomain, subdomain + 'a'],
    ])
      assert.ok(pairs.some(([from, to]) => from === pair[0] && to === pair[1]))
    const all = await exportRows(t, t.fixture.reader, a, 'audit.links', query)
    assert.deepEqual(all.map(({ source, target }) => [source, target]).toSorted(), pairs.toSorted())
    const filtered = await exportRows(t, actor, a, 'audit.links', {
      ...query,
      url: subdomain,
      direction: 'out',
    })
    assert.deepEqual(
      filtered.map(({ source, target }) => [source, target]),
      [[subdomain, subdomain + 'a']],
    )
    let markdown = ''
    for (const format of ['csv', 'json', 'markdown'] as const) {
      const file = await exportAudit(t.app, actor, { workspaceId: a, auditId }, { format, rule })
      let body = ''
      for await (const chunk of file.body) body += chunk
      if (format === 'markdown') {
        markdown = body
        for (const host of [garden, blog]) assert.ok(body.includes('- `https://' + host + '/a`\n'))
      }
      for (const host of [garden, blog]) assert.ok(body.includes('https://' + host + '/a'))
    }
    for (const kind of ['audit.pages', 'audit.findings']) {
      const rows = await exportRows(
        t,
        actor,
        a,
        kind,
        kind === 'audit.pages' ? query : { ...query, rule },
      )
      assert.deepEqual(rows.map((row) => row.path).toSorted(), [
        '/',
        '/a',
        'https://' + blog + '/',
        'https://' + blog + '/a',
      ])
    }
    await using server = await agentServer(t)
    const program = await server.connect('mcp')
    const outgoing = await server.call(program, 'audit_links', {
      view: 'list',
      auditId,
      url: subdomain,
      direction: 'out',
    })
    assert.partialDeepStrictEqual(outgoing.body.data, {
      items: [{ from: subdomain, to: subdomain + 'a' }],
    })
    const read = await server.call(program, 'page_details', {
      auditId,
      url: pageAddress(sub),
      sections: ['summary', 'chrome_speed'],
    })
    assert.equal(read.status, 200)
    assert.partialDeepStrictEqual(read.body.data, {
      page: { id: sub.urlId, host: blog, path: '/a' },
      sections: { chrome_speed: null },
    })
    const preview = await server.call(program, 'audit_preview', { view: 'recheck', auditId, rule })
    assert.equal(preview.body.error, 'invalid_request')
    assert.partialDeepStrictEqual(preview.body.fields, [{ path: 'rule', issue: 'other_website' }])
    const repeated = await startSiteCrawl(t.app, editor, a, randomUUID(), {
      pageLimit: 10,
      subdomains: true,
    })
    await processAudit(worker, samples(undefined, pages), repeated.operationId)
    const second = await getOperation(t.app, editor, a, repeated.operationId)
    assert.ok(second.auditId)
    const [current] = await t.app.read(editor, (tx) => listScopes(tx, a))
    assert.ok(current)
    const shared = await auditComparedPages(t.app, { ...editor, expectedAccess: current.stamp }, a, {
      before: auditId,
      after: second.auditId,
      rule,
      state: 'unchanged',
    })
    assert.ok(shared.kind === 'pages')
    assert.deepEqual(shared.items.map(pageAddress).toSorted(), addresses)
    // A crawl without the choice records nothing beside the job.
    const plain = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 10 })
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.crawl_hosts WHERE operation_id=$1', [plain.operationId]))
        .rowCount,
      0,
    )
    await reports(t, server, auditId, markdown)
  } finally {
    await worker.close()
  }
})
