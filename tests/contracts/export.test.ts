import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { check } from '../../packages/core/src/rules.ts'
import { Dashboard, Accepted, Operation, ExportPath, SiteImport } from '@crawlfoundry/contracts/audit'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { Comparison } from '@crawlfoundry/contracts/reader'
import { AuditDetails, WorkPackage, ExportAnalysis } from '@crawlfoundry/contracts/evidence'
import { Issued, RegisteredSite, WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { local } from '../../tools/local.ts'
import { connect, legacy, modern, login, readHeaders, expectProblem } from '../client.ts'

await test('the local source accepts only a bounded export of public pages', () => {
  for (const host of [
    'host',
    'https://site.test',
    '127.0.0.1',
    'a..test',
    'a.local',
    'a.test#',
    'office.internal',
    'a:b@host.test',
    '1.1.1.1',
    'localhost',
    'a.test:80',
    'a.test/path',
  ])
    assert.equal(WebsiteDomain.safeParse(host).success, false, host)
  for (const name of [
    '/%/',
    '/./',
    '//',
    '/login.html',
    '/.git/index.html',
    '/%2eprivate.html',
    '/secret.pdf',
    '/api/',
    '/a/b/index.html',
    '/folder//file.html',
    '/x.html?key=1',
    '/private/index.html',
  ])
    assert.equal(ExportPath.safeParse(name).success, false, name)
  const file = { path: '/', html: 'x' }
  for (const files of [
    [file, file],
    [{ ...file, path: '/other.html' }],
    [{ ...file, html: 'ü'.repeat(262145) }],
  ])
    assert.equal(SiteImport.safeParse({ mode: 'export', pageLimit: 25, files }).success, false)
})

await test('a local folder stays bound to its registered site, queue, evidence and delegated readers', async () => {
  await using t = await local({ worker: false })
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  const root = t.origin + '/api/v1'
  const { a, b } = t.fixture
  const website = (id: string) => root + '/workspaces/' + id
  const cookie = await login(t, 'owner')
  const json = async (reply: Promise<Response>, expected = 200) => {
    const response = await reply
    const raw = await response.text()
    assert.equal(response.status, expected, raw.slice(0, 200))
    assert.doesNotMatch(raw, /raw-markup|script>|internal_trace/i)
    return JSON.parse(raw) as unknown
  }
  const get = (url: string) => json(fetch(url, { headers: { cookie } }))
  const session = async (id: string, token = cookie) => {
    const dash = Dashboard.parse(await json(fetch(root + '/dashboard', { headers: { cookie: token } })))
    const site = dash.sites.find((row) => row.workspaceId === id)
    assert.ok(site)
    const headers = {
      'content-type': 'application/json',
      origin: t.origin,
      cookie: token,
      'X-Crawl-Session': dash.identity.session,
      'X-Crawl-Access': site.accessRevision,
    }
    const post = (
      path: string,
      data: unknown,
      key: string = crypto.randomUUID(),
      extra: Record<string, string> = {},
    ) =>
      fetch(website(id) + path, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': key, ...extra },
        body: JSON.stringify(data),
      })
    return { site, post }
  }
  const initial = await session(a)
  const domain = 'Blüten.TEST'
  const registration = { organizationId: initial.site.organizationId, domain, confirmed: true }
  const create = '/settings/sites'
  for (const profile of ['editor', 'reader']) {
    const user = await session(a, await login(t, profile))
    await expectProblem(await user.post(create, registration), 403)
  }
  await expectProblem(await initial.post(create, { ...registration, confirmed: false }), 400)
  await expectProblem(
    await initial.post(create, { ...registration, organizationId: crypto.randomUUID() }),
    403,
  )
  await expectProblem(await initial.post(create, { ...registration, domain: initial.site.domain }), 409)
  // Resolve both access stamps first. The concurrent requests exercise
  // duplicate site creation without a stale intervening dashboard read.
  const second = await session(b)
  const [one, two] = await Promise.all([
    json(initial.post(create, registration)),
    json(second.post(create, registration)),
  ])
  assert.deepEqual(one, two)
  const { workspaceId } = RegisteredSite.parse(one)
  const { post, site } = await session(workspaceId)
  assert.equal(site.domain, WebsiteDomain.parse(domain))
  assert.equal(site.offline, true)
  assert.equal(site.latest, null)
  assert.equal(site.operations.length, 0)
  assert.equal(
    (
      await admin.query("SELECT FROM app.system_event WHERE target=$1 AND event='site_created'", [
        workspaceId,
      ])
    ).rowCount,
    1,
  )
  const base = website(workspaceId)
  const html =
    '<html lang="de"><meta name="robots" content="noindex"><script type="application/ld+json">{bad}</script><body><script>raw-markup</script><h1>Blüten</h1><a href="/news">News</a><a href="/missing/">Absent</a><a href="https://elsewhere.test/">External</a>'
  const input = {
    mode: 'export',
    pageLimit: 25,
    files: [
      { path: '/', html },
      { path: '/news/', html: '<title>News</title>' },
    ],
  }
  const send = '/imports'
  await expectProblem(
    await post(send, input, crypto.randomUUID(), { 'X-Crawl-Access': initial.site.accessRevision }),
    403,
  )
  await expectProblem(await post(send, input, crypto.randomUUID(), { 'X-Crawl-Session': '' }), 403)
  await expectProblem(await post(send, { ...input, files: [] }), 400)
  await expectProblem(await initial.post(send, input), 400)
  await expectProblem(await post('/sample', { field: 'title', value: 'Incorrect' }), 403)
  for (const mode of ['sample', 'http', 'export'])
    await expectProblem(await post('/audits', { mode, pageLimit: 25 }), 400)
  const key = crypto.randomUUID()
  const accepted = Accepted.parse(await json(post(send, input, key), 202))
  assert.deepEqual(await json(post(send, input, key), 202), accepted)
  await expectProblem(await post(send, { ...input, subset: true }, key), 409)
  await expectProblem(await post(send, { ...input, subset: false }), 400)
  await expectProblem(
    await post(send, { ...input, files: [{ path: '/', html: '<title>Changed</title>' }] }, key),
    409,
  )
  // One running import per site: a full capacity, not a pace.
  await expectProblem(await post(send, input), 409, 'limit_reached')
  const stage = await admin.query<{ result: unknown }>(
    'SELECT result FROM data.local_import WHERE operation_id=$1',
    [accepted.operationId],
  )
  assert.equal(stage.rowCount, 1)
  assert.doesNotMatch(JSON.stringify(stage.rows), /raw-markup|script>|elsewhere|<h1>|missing\//)
  const reject = () => {
    throw new Error('An export must never reach an adapter')
  }
  const run = async (job: typeof accepted) => {
    await processAudit(worker, { run: reject, lookup: reject }, job.operationId)
    const op = Operation.parse(await get(t.origin + job.statusPath))
    assert.equal(op.status, 'completed')
    assert.ok(op.auditId)
    assert.equal((await admin.query('SELECT FROM data.local_import')).rowCount, 0)
    return op.auditId
  }
  // This export was captured before JSON-LD became an actionable rule.
  // Advancing the worker version must neither rewrite nor reject it.
  const legacyImport = ExportAnalysis.parse(stage.rows[0]?.result)
  assert.ok(legacyImport.details.pages[0]?.issues.some((i) => i.rule === 'jsonld_malformed'))
  legacyImport.details.ruleVersion = 2
  // Keep exactly the findings rule set 2 knows, newer rules included (rule set 9).
  for (const page of legacyImport.details.pages) {
    const known = new Set(page.facts ? check(page.facts, 2).map((i) => i.rule) : [])
    page.issues = page.issues.filter((i) => known.has(i.rule))
  }
  await admin.query('UPDATE data.local_import SET result=$2::jsonb WHERE operation_id=$1', [
    accepted.operationId,
    JSON.stringify(legacyImport),
  ])
  const legacyId = await run(accepted)
  const expired = Accepted.parse(await json(post(send, input), 202))
  await admin.query('UPDATE data.local_import SET expires_at=1 WHERE operation_id=$1', [
    expired.operationId,
  ])
  await processAudit(worker, { run: reject, lookup: reject }, expired.operationId)
  const stopped = Operation.parse(await get(t.origin + expired.statusPath))
  assert.equal(stopped.status, 'failed')
  assert.equal(stopped.reason, 'timed_out')
  assert.equal(
    (await admin.query('SELECT FROM jobs.intent WHERE operation_id=$1', [expired.operationId])).rowCount,
    0,
  )
  assert.equal((await admin.query('SELECT FROM data.local_import')).rowCount, 0)
  await expectProblem(await post(send, { ...input, files: [{ path: '/%/', html }] }), 400)
  const report = AuditDetails.parse(await get(base + '/audits/' + legacyId + '/details'))
  assert.equal(report.summary.source, 'export')
  assert.equal(report.summary.coverage, 'partial')
  assert.equal(report.pages.length, 2)
  assert.ok(report.pages.every((p) => p.status === null && p.findings.every((x) => x.status === null)))
  const legacyIssue = report.pages[0]?.findings.find((row) => row.rule === 'title_missing')
  assert.ok(legacyIssue)
  assert.equal(report.ruleVersion, 2)
  assert.ok(!report.pages.some((p) => p.findings.some((f) => f.rule === 'jsonld_malformed')))
  const dash = Dashboard.parse(await get(root + '/dashboard'))
  const links = AuditInsights.parse(
    await json(
      fetch(base + '/audits/' + legacyId + '/insights?part=links', {
        headers: {
          cookie,
          'X-Crawl-Session': dash.identity.session,
          'X-Crawl-Access': site.accessRevision,
        },
      }),
    ),
  )
  assert.ok(links.part === 'links')
  assert.equal(links.distribution?.broken, null)
  assert.equal(links.distribution?.redirect, null)
  assert.equal(links.redirects, 0)
  assert.ok(links.rows.every((row) => row.requested === null))
  const redirects = AuditInsights.parse(
    await json(
      fetch(base + '/audits/' + legacyId + '/insights?part=links&rel=redirect', {
        headers: {
          cookie,
          'X-Crawl-Session': dash.identity.session,
          'X-Crawl-Access': site.accessRevision,
        },
      }),
    ),
  )
  assert.ok(redirects.part === 'links')
  assert.equal(redirects.total, 0)
  assert.equal(links.distribution?.empty, null)
  assert.equal(links.distribution?.noindex, null)
  const list = '/work-packages'
  // Rule set 15 starts a new series. A finding of rule set 2 stays readable, but no later run
  // could settle it, so it starts no work package. A current run of the same files does.
  for (const rule of ['noindex', legacyIssue.rule])
    await expectProblem(await post(list, { auditId: legacyId, urlId: legacyIssue.urlId, rule }), 409)
  // It was sent two minutes ago, so the count per minute below stays the same.
  const minutesLater = async <T>(minutes: number, send: () => Promise<T>) => {
    const now = Date.now
    const clock = mock.method(Date, 'now', () => now() + minutes * 60_001)
    try {
      return await send()
    } finally {
      clock.mock.restore()
    }
  }
  const auditId = await run(Accepted.parse(await minutesLater(-2, () => json(post(send, input), 202))))
  const current = AuditDetails.parse(await get(base + '/audits/' + auditId + '/details'))
  const issue = current.pages[0]?.findings.find((row) => row.rule === 'title_missing')
  assert.ok(issue)
  const entry = WorkPackage.parse(
    await json(post(list, { auditId, urlId: issue.urlId, rule: issue.rule })),
  )
  const task = list + '/' + entry.packageId
  await json(post(task + '/decision', { decision: 'applied' }))
  const update = {
    ...input,
    packageId: entry.packageId,
    files: [
      { path: '/', html: '<title>Blüten im Garten</title>' + html },
      { path: '/news/', html: '<title>News</title>' },
    ],
  }
  const after = await run(Accepted.parse(await json(post(send, update), 202)))
  const verified = WorkPackage.parse(await get(base + task))
  assert.equal(verified.state, 'fixed')
  assert.deepEqual(verified.before, entry.before)
  assert.equal(verified.after?.state, 'retained')
  assert.equal(verified.after.auditId, after)
  assert.equal(verified.after.snapshot?.status, null)
  // Recreate a pre-upgrade work package, including its original rule version.
  const stored = WorkPackage.parse(
    await json(post(list, { auditId: after, urlId: issue.urlId, rule: 'noindex' })),
  )
  const historicalPath = list + '/' + stored.packageId
  await admin.query(
    "UPDATE data.evidence SET snapshot=jsonb_set(snapshot,'{ruleVersion}','2') WHERE package_id=$1 AND baseline",
    [stored.packageId],
  )
  const historical = WorkPackage.parse(await get(base + historicalPath))
  assert.equal(historical.requiresNewBaseline, true)
  await json(post(historicalPath + '/decision', { decision: 'applied' }))
  await expectProblem(await post(send, { ...input, packageId: historical.packageId }), 409)
  const compare = async (before: string, current: string) =>
    Comparison.parse(await get(base + '/audits/' + before + '/compare/' + current))
  const insight = async (id: string, query: string) =>
    AuditInsights.parse(
      await json(
        fetch(base + '/audits/' + id + '/insights?part=' + query, {
          headers: {
            cookie,
            'X-Crawl-Session': dash.identity.session,
            'X-Crawl-Access': site.accessRevision,
          },
        }),
      ),
    )
  // Rule set 10 adds rows that rule set 2 cannot compare, so read the whole comparison.
  const comparison = await compare(auditId, after + '?limit=20')
  assert.ok(comparison.changes.some((c) => c.before?.rule === 'title_missing' && c.state === 'fixed'))
  const same = await insight(after, 'selection&before=' + auditId)
  assert.ok(
    same.part === 'selection' && same.common === 2 && !same.earlierOnly.length && !same.laterOnly.length,
  )
  assert.doesNotMatch(JSON.stringify([same, comparison, verified]), /selection_digest|selectionDigest/)
  for (const kind of ['api', 'mcp']) {
    const reader = Issued.parse(
      await json(
        post('/settings/readers', {
          kind,
          requestId: crypto.randomUUID(),
          client: 'audit-reader',
          domain: site.domain,
          scope: 'audit:read',
          confirmed: true,
        }),
      ),
    )
    const grant = { token: reader.token, identity: { client: reader.client } }
    const current = WorkPackage.parse(await get(base + task))
    assert.deepEqual(current, { ...verified, revision: current.revision })
    assert.ok(current.revision > verified.revision)
    if (kind === 'api') {
      assert.deepEqual(await json(fetch(base + task, { headers: readHeaders(grant) })), current)
      await expectProblem(await post(send, input, crypto.randomUUID(), readHeaders(grant)), 403)
      continue
    }
    for (const version of [legacy, modern] as const) {
      const client = await connect(t, version, grant)
      try {
        for (const [name, args, expected] of [
          ['website_context', { workspaceId }, await get(base + '/context')],
          [
            'audit_findings',
            { workspaceId, auditId: after },
            await get(base + '/audits/' + after + '/findings'),
          ],
          ['work_package', { workspaceId, packageId: entry.packageId }, current],
        ] as const) {
          const result = await client.callTool({ name, arguments: args })
          assert.deepEqual(result.structuredContent, expected)
        }
      } finally {
        await client.close()
      }
    }
  }
  // Same page count and same fixed homepage, but a different inspected set.
  const changed = await run(
    Accepted.parse(
      await json(
        post(send, {
          ...update,
          files: [
            { path: '/', html: '<title>Blüten</title><a href="/other/">Different</a>' },
            { path: '/other/', html: '<title>Other</title>' },
          ],
          subset: true,
        }),
        202,
      ),
    ),
  )
  const different = await insight(changed, 'selection&before=' + after)
  assert.ok(different.part === 'selection' && different.common === 1)
  assert.deepEqual(
    different.earlierOnly.map((r) => r.path),
    ['/news/'],
  )
  assert.deepEqual(
    different.laterOnly.map((r) => r.path),
    ['/other/'],
  )
  const notComparable = await compare(after, changed)
  assert.ok(
    notComparable.changes.length > 0 && notComparable.changes.every((r) => r.state === 'not_comparable'),
  )
  const overview = await insight(changed, 'overview')
  assert.ok(overview.part === 'overview' && !overview.prior.length)
  const linkChanges = await insight(changed, 'linkChanges&before=' + after)
  assert.ok(
    linkChanges.part === 'linkChanges' &&
      linkChanges.total > 0 &&
      linkChanges.total === linkChanges.counts.uncertain,
  )
  assert.equal(WorkPackage.parse(await get(base + task)).state, 'not_comparable')
  // An old approval based only on equal page counts is no longer sufficient.
  await admin.query("UPDATE data.evidence SET outcome='fixed' WHERE package_id=$1 AND audit_id=$2", [
    entry.packageId,
    changed,
  ])
  assert.equal(WorkPackage.parse(await get(base + task)).state, 'not_comparable')
  await expectProblem(
    await fetch(base + '/audits/' + auditId + '/details', { headers: { cookie } }),
    410,
  )
  await expectProblem(
    await fetch(base + '/audits/' + changed + '/insights?part=selection&before=' + auditId, {
      headers: {
        cookie,
        'X-Crawl-Session': dash.identity.session,
        'X-Crawl-Access': site.accessRevision,
      },
    }),
    410,
  )
  const short = {
    ...input,
    files: [{ path: '/', html: '<html lang="de"><title>Blüten</title><h1>Blüten</h1></html>' }],
  }
  // Six files per minute and organization. The next one waits.
  await expectProblem(await post(send, { ...short, subset: true }), 429, 'rate_limited')
  const later = await minutesLater(1, () => json(post(send, { ...short, subset: true }), 202))
  const scoped = await run(Accepted.parse(later))
  const partial = AuditDetails.parse(await get(base + '/audits/' + scoped + '/details'))
  assert.equal(partial.summary.coverage, 'partial')
  assert.equal(partial.summary.pagesChecked, 1)
  await expectProblem(await fetch(base + '/audits/' + after + '/details', { headers: { cookie } }), 410)
  // The original paths have now left the detail window. A retained package
  // can still validate a later run of the same selection, in either order.
  const sameAgain = await run(
    Accepted.parse(await json(post(send, { ...update, files: [...update.files].reverse() }), 202)),
  )
  const proof = WorkPackage.parse(await get(base + task))
  assert.equal(proof.state, 'fixed')
  assert.deepEqual(proof.before, entry.before)
  const full = await run(Accepted.parse(await json(post(send, short), 202)))
  assert.equal(
    AuditDetails.parse(await get(base + '/audits/' + full + '/details')).summary.coverage,
    'complete',
  )
  // Two local aliases must point to the same selected page even when
  // the file count has already consumed the entire requested limit.
  for (const pageLimit of [2, 3]) {
    const aliases = {
      ...input,
      pageLimit,
      files: [
        { path: '/', html: '<a href="/news">News</a><a href="/news/index.html">Home</a>' },
        { path: '/news/', html: '<title>News</title>' },
      ],
    }
    const admitted = Accepted.parse(await json(post(send, aliases), 202))
    const row = await admin.query<{ result: unknown }>(
      'SELECT result FROM data.local_import WHERE operation_id=$1',
      [admitted.operationId],
    )
    const analysis = ExportAnalysis.parse(row.rows[0]?.result)
    assert.equal(analysis.coverage, 'complete')
    assert.equal(analysis.details.pages.length, 2)
    assert.deepEqual(
      analysis.details.links.flatMap((link) => link.occurrences.map((o) => o.requested)).sort(),
      ['/news', '/news/index.html'],
    )
    await run(admitted)
  }
  // Three intervening complete audits must leave the partial baseline in scope.
  const again = await run(Accepted.parse(await json(post(send, update), 202)))
  const trend = await insight(again, 'overview')
  assert.ok(trend.part === 'overview' && trend.prior[0]?.auditId === sameAgain)
  assert.equal(
    AuditDetails.parse(await get(base + '/audits/' + full + '/details')).summary.coverage,
    'complete',
  )
  await admin.query('UPDATE data.evidence SET selection_digest=NULL WHERE package_id=$1 AND baseline', [
    entry.packageId,
  ])
  const legacyProof = WorkPackage.parse(await get(base + task))
  assert.equal(legacyProof.requiresNewBaseline, true)
  assert.equal(legacyProof.state, 'not_comparable')
  assert.deepEqual(legacyProof.before, entry.before)
  await expectProblem(await minutesLater(2, () => post(send, update)), 409)
})
