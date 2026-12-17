// Permanent cross-tenant matrix (ADR 0010). Thirty foreign accesses through the core
// functions on a real RLS database: a foreign organization, another site of the same
// agency, restricted members, a site-bound durable grant and a stale access stamp.
// Foreign and random IDs must give the same denial, so no answer reveals existence.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  startSiteCrawl,
  websiteContext,
  auditFindings,
  auditUrls,
  urlEvidence,
  compareAudits,
  getAuditInsights,
  exportAudit,
  getAuditCrawlLog,
  organizationAudits,
  getOperation,
  sharedReports,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { auditImagePreview, imagePreviewGuard } from '@crawlfoundry/core/audit-image'
import { work, type Principal } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { AuditId, type UrlId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { setup } from '../setup.ts'

const page: FetchPage = ({ path }) =>
  Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html:
      '<html lang="de"><title>Probe</title><main><p>' +
      'Text. '.repeat(40) +
      '</p><img src="/x.png" alt="x"></main></html>',
  })
const results: [string, string][] = []
const denied = async (label: string, run: () => Promise<unknown>) => {
  try {
    const value = await run()
    // Streams fail lazily, so consume them.
    if (value && typeof value === 'object' && 'body' in value)
      for await (const chunk of (value as { body: AsyncIterable<string> }).body)
        assert.equal(typeof chunk, 'string')
    assert.fail(label + ': not denied')
  } catch (error) {
    const code = (error as { code?: string }).code
    assert.ok(
      code === 'not_found' || code === 'forbidden' || code === 'unauthorized',
      label + ': ' + String(code ?? error),
    )
    results.push([label, code ?? ''])
  }
}

await test('cross-tenant matrix: foreign org, foreign site within agency, object IDs of another site', async () => {
  await using t = await setup()
  const { a, b, c, owner, editor, reader, other, grant, org } = t.fixture
  const worker = await t.worker()
  try {
    const domains: Record<string, string> = { [a]: 'a.probe', [b]: 'b.probe', [c]: 'c.probe' }
    for (const [id, domain] of Object.entries(domains))
      await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [id, domain])
    await work.markSiteCrawl(worker, true)
    const crawl = async (actor: Principal, site: WorkspaceId) => {
      const { operationId } = await startSiteCrawl(t.app, actor, site, randomUUID(), {
        pageLimit: 1,
        crawl: 'list',
        urls: ['/'],
      })
      await processAudit(worker, samples(undefined, page), operationId)
      const [row] = (
        await t.admin.query<{ auditId: AuditId; urlId: UrlId }>(
          `SELECT p.audit_id AS "auditId",p.url_id AS "urlId" FROM data.audit_page p JOIN jobs.operation o ON o.result_id=p.audit_id WHERE o.id=$1`,
          [operationId],
        )
      ).rows
      assert.ok(row, 'audit for ' + site)
      return { operationId, ...row }
    }
    const A = await crawl(owner, a)
    const B = await crawl(owner, b)
    const C = await crawl(other, c)
    // Sanity: the owner reads its own run.
    assert.equal((await websiteContext(t.app, owner, a)).workspaceId, a)

    // 1. Foreign organization (other owns c only)
    await denied('other → context a', () => websiteContext(t.app, other, a))
    await denied('other → findings a/A', () =>
      auditFindings(t.app, other, { workspaceId: a, auditId: A.auditId }),
    )
    await denied('other → path c, audit A (IDOR)', () =>
      auditFindings(t.app, other, { workspaceId: c, auditId: A.auditId }),
    )
    await denied('other → urls c/A (IDOR)', () =>
      auditUrls(t.app, other, { workspaceId: c, auditId: A.auditId }),
    )
    await denied('other → url evidence c/A/url', () =>
      urlEvidence(t.app, other, { workspaceId: c, auditId: A.auditId, urlId: A.urlId }),
    )
    await denied('other → compare c: C vs A', () =>
      compareAudits(t.app, other, { workspaceId: c, beforeAuditId: C.auditId, afterAuditId: A.auditId }),
    )
    await denied('other → insights c/A', () =>
      getAuditInsights(t.app, other, { workspaceId: c, auditId: A.auditId }, {
        part: 'overview',
      } as never),
    )
    await denied('other → export c/A', () =>
      exportAudit(t.app, other, { workspaceId: c, auditId: A.auditId }, {}),
    )
    // Same codes for a random ID show that a foreign ID is not distinguishable (no existence oracle).
    await denied('other → insights c/random', () =>
      getAuditInsights(t.app, other, { workspaceId: c, auditId: AuditId.parse(randomUUID()) }, {
        part: 'overview',
      } as never),
    )
    await denied('other → crawl log c with random', () =>
      getAuditCrawlLog(t.app, other, { workspaceId: c }, {
        part: 'pages',
        auditId: AuditId.parse(randomUUID()),
      } as never),
    )
    await denied('other → findings c/random', () =>
      auditFindings(t.app, other, { workspaceId: c, auditId: AuditId.parse(randomUUID()) }),
    )
    await denied('other → crawl log c with A', () =>
      getAuditCrawlLog(t.app, other, { workspaceId: c }, { part: 'pages', auditId: A.auditId } as never),
    )
    await denied('other → operation c with A op', () => getOperation(t.app, other, c, A.operationId))
    await denied('other → org audits of agency org', () => organizationAudits(t.app, other, org))
    await denied('other → shared reports of agency org', () => sharedReports.list(t.app, other, org, 1))
    await denied('other → image preview c/A', () =>
      auditImagePreview(
        t.app,
        other,
        { workspaceId: c, auditId: A.auditId, urlId: A.urlId, index: 0 },
        page,
        imagePreviewGuard(),
        new AbortController().signal,
      ),
    )

    // 2. Same owner, object ID of a different site of the same agency (binding)
    await denied('owner → path a, audit B', () =>
      auditFindings(t.app, owner, { workspaceId: a, auditId: B.auditId }),
    )
    await denied('owner → path a, url of B', () =>
      urlEvidence(t.app, owner, { workspaceId: a, auditId: B.auditId, urlId: B.urlId }),
    )
    await denied('owner → compare in a: A vs B', () =>
      compareAudits(t.app, owner, { workspaceId: a, beforeAuditId: A.auditId, afterAuditId: B.auditId }),
    )
    await denied('owner → export a/B', () =>
      exportAudit(t.app, owner, { workspaceId: a, auditId: B.auditId }, {}),
    )
    await denied('owner → operation a with B op', () => getOperation(t.app, owner, a, B.operationId))
    await denied('owner → path a, audit C (foreign org)', () =>
      auditFindings(t.app, owner, { workspaceId: a, auditId: C.auditId }),
    )

    // 3. Restricted members of the agency
    await denied('editor (customer of a) → context b', () => websiteContext(t.app, editor, b))
    await denied('editor → path a, audit B', () =>
      auditFindings(t.app, editor, { workspaceId: a, auditId: B.auditId }),
    )
    await denied('reader (read on a) → context b', () => websiteContext(t.app, reader, b))
    await denied('reader → start crawl on a', () =>
      startSiteCrawl(t.app, reader, a, randomUUID(), { pageLimit: 1, crawl: 'list', urls: ['/'] }),
    )

    // 4. Durable grant (MCP key of editor bound to a)
    const key = grant.identity as Principal
    await denied('grant(a) → context b', () => websiteContext(t.app, key, b))
    await denied('grant(a) → path a, audit B', () =>
      auditFindings(t.app, key, { workspaceId: a, auditId: B.auditId }),
    )
    await denied('grant(a) → start crawl a', () =>
      startSiteCrawl(t.app, key, a, randomUUID(), { pageLimit: 1, crawl: 'list', urls: ['/'] }),
    )

    // 5. Stale view stamp (expectedAccess from an older authorization)
    const owner2 = { ...(owner as Extract<Principal, { kind: 'session' }>), expectedAccess: 'stale' }
    await denied('owner with stale access stamp → context a', () => websiteContext(t.app, owner2, a))
    // Every case ran. A foreign and a random run ID give the same denial.
    assert.equal(results.length, 30)
    const code = (label: string) => results.find(([l]) => l === label)?.[1]
    assert.equal(code('other → findings a/A'), code('other → findings c/random'))
    assert.equal(code('other → path c, audit A (IDOR)'), code('other → findings c/random'))
    assert.equal(code('other → insights c/A'), code('other → insights c/random'))
    assert.equal(code('other → crawl log c with A'), code('other → crawl log c with random'))
  } finally {
    await worker.close()
  }
})
