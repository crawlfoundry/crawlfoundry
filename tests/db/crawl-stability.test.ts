import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Hono } from 'hono'
import { AuditId } from '@crawlfoundry/contracts/access'
import { PublicHttpsProfile, type Fetched, type FetchPage } from '@crawlfoundry/contracts/fetch'
import {
  exportAudit,
  getAuditInsights,
  getAuditStats,
  getAuditSummary,
  getOperation,
  startAudit,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { installation, listScopes, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { auditExportRoutes } from '../../apps/server/src/routes/audit-export.ts'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
const size = 30
const orphan = '/verwaist'
const html = (title: string, links: string[]) =>
  '<html lang="de"><title>' +
  title +
  '</title><meta name="description" content="Pflegetipps für Rasen, Beete und Hecken im ganzen Gartenjahr.">' +
  '<h1>' +
  title +
  '</h1><main><p>' +
  'Rasen, Beete und Hecken brauchen unterschiedliche Pflege. '.repeat(25) +
  '</p>' +
  links.map((path) => '<a href="' + path + '">Weiter zu ' + path + '</a>').join('') +
  '</main></html>'
const sitemap =
  '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  ['/', '/artikel/2', orphan].map((path) => '<url><loc>' + origin + path + '</loc></url>').join('') +
  '</urlset>'
// Article n links the next two articles. The orphan is only listed in the sitemap.
const fetch: FetchPage = ({ path, resource }) => {
  if (resource === 'sitemap')
    return Promise.resolve(
      path === '/sitemap.xml'
        ? { ok: true, path, status: 200, redirects: 0, html: sitemap }
        : { ok: true, path, status: 404, redirects: 0, html: '' },
    )
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  const reply: Fetched =
    path === orphan
      ? { ok: true, path, status: 200, redirects: 0, html: html('Verwaiste Seite', ['/']) }
      : path === '/' || (n >= 1 && n <= size)
        ? {
            ok: true,
            path,
            status: 200,
            redirects: 0,
            html: html(
              // Two pages share a title, so the cut run misses one duplicate finding.
              n === 25 || n === 2 ? 'Gleicher Titel' : 'Gartenpflege Teil ' + n,
              [n + 1, n + 2].filter((k) => k <= size).map((k) => '/artikel/' + k),
            ),
          }
        : { ok: true, path, status: 404, redirects: 0, html: '' }
  return Promise.resolve(reply)
}

async function approve(t: TestSystem, worker: Database) {
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE app.workspace SET domain=$2,offline=true WHERE id=$1', [a, domain])
  const result = await maintain(t.urls.migrate, t.epoch, {
    action: 'approve-public-https',
    email: 'owner@demo.example',
    organization: org,
    workspace: a,
    origin,
    verification: 'file',
    minutes: 60,
    confirmed: true,
  })
  assert.ok('profile' in result)
  const profile = PublicHttpsProfile.parse(result.profile)
  await installation.heartbeat(worker, true, profile)
  return profile
}
// A confirmed public links run that also reads the sitemap, as a site crawl does.
async function run(
  t: TestSystem,
  worker: Database,
  profile: PublicHttpsProfile,
  pageLimit: number,
  source: FetchPage = fetch,
) {
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [a])
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), {
    mode: 'sample',
    pageLimit: 2,
  })
  await t.admin.query('UPDATE app.workspace SET offline=true WHERE id=$1', [a])
  await t.admin.query(
    `UPDATE jobs.operation SET input=jsonb_build_object('mode','http','pageLimit',$3::int,'sitemap',true),
     public_https_approval_id=$2,owner_verified_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=$1`,
    [operationId, profile.approvalId, pageLimit],
  )
  await processAudit(worker, samples(undefined, source), operationId, Date.now)
  const done = await getOperation(t.app, owner, a, operationId)
  assert.equal(done.status, 'completed', done.reason ?? '')
  return AuditId.parse(done.auditId)
}
async function read(stream: AsyncIterable<string>) {
  let text = ''
  for await (const part of stream) text += part
  return text
}

await test('runs of different size are labelled, compared on common pages and exported in full', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const worker = await t.worker()
  try {
    const profile = await approve(t, worker)
    const cut = await run(t, worker, profile, 12)
    const whole = await run(t, worker, profile, 100)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }

    // The run contract names the limit, the reach and the reason the run ended.
    const small = await getAuditSummary(t.app, actor, { workspaceId: a, auditId: cut })
    assert.deepEqual(small.extent, {
      pageLimit: 12,
      pagesChecked: 12,
      end: { code: 'page_limit', value: 12 },
      linkMetrics: 'not_assessable',
    })
    const large = await getAuditSummary(t.app, actor, { workspaceId: a, auditId: whole })
    assert.equal(large.pagesChecked, size + 2)
    assert.deepEqual(large.extent, {
      pageLimit: 100,
      pagesChecked: size + 2,
      end: { code: 'site_complete', value: size + 2 },
      linkMetrics: 'assessable',
    })

    // The cut run reports no weak or orphan pages. The complete run finds the orphan.
    const urls = async (id: AuditId) =>
      (
        await t.admin.query<{ path: string; issues: string[]; facts: { fromSitemap?: true } | null }>(
          `SELECT u.path,p.issues,p.facts FROM data.audit_page p JOIN data.url_ref u
           ON u.workspace_id=p.workspace_id AND u.id=p.url_id WHERE p.audit_id=$1 ORDER BY p.ordinal`,
          [id],
        )
      ).rows
    const before = await urls(cut)
    const after = await urls(whole)
    assert.deepEqual(
      before.map((row) => row.path),
      after.slice(0, 12).map((row) => row.path),
    )
    assert.equal(after.at(-1)?.path, orphan)
    assert.ok(before.every((row) => !row.issues.some((rule) => rule.startsWith('links_'))))
    assert.ok(after.at(-1)?.issues.includes('links_orphan'))
    const depth = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId: whole },
      { part: 'depth' },
    )
    assert.ok(depth.part === 'depth' && depth.distribution)
    assert.equal(depth.distribution.orphanCandidates, 1)

    // Sitemap counts use every listed page, also those links found first.
    const stats = await getAuditStats(t.app, actor, { workspaceId: a }, { part: 'run', auditId: whole })
    assert.ok(stats.part === 'run')
    assert.deepEqual(stats.run.stats?.sitemap, { listed: 3, outside: size - 1 })
    // The link summary keeps the orphan count after details are removed.
    assert.equal(stats.run.stats?.links?.orphans, 1)
    assert.equal(stats.run.extent?.end.code, 'site_complete')

    // A comparison counts only the pages both runs checked.
    const compare = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      { part: 'compare', before: cut, after: whole },
    )
    assert.ok(compare.part === 'compare' && compare.common)
    assert.equal(compare.common.pages, 12)
    assert.equal(compare.before.extent?.end.code, 'page_limit')
    const findings = (rows: typeof before) => rows.reduce((sum, row) => sum + row.issues.length, 0)
    assert.equal(compare.common.before.findings, findings(before))
    const shared = new Set(before.map((row) => row.path))
    // The cut run could not count incoming links, and it never saw the page with the same title.
    // Neither is new in the whole run.
    const common = after.filter((row) => shared.has(row.path))
    const unmeasured = common.flatMap((row) =>
      row.issues.filter((rule) => ['links_weak', 'title_duplicate', 'heading_duplicate'].includes(rule)),
    )
    assert.deepEqual(unmeasured.sort(), ['heading_duplicate', 'links_weak', 'title_duplicate'])
    assert.equal(compare.common.after.findings, findings(common) - unmeasured.length)
    assert.ok(compare.common.after.health !== null)

    // CSV: one row per page and finding, optionally for one rule.
    const target = { workspaceId: a, auditId: whole }
    const csv = await exportAudit(t.app, actor, target, { format: 'csv' })
    assert.equal(csv.type, 'text/csv; charset=utf-8')
    assert.equal(csv.name, 'audit-' + whole + '.csv')
    const lines = (await read(csv.body)).trimEnd().split('\r\n')
    assert.equal(lines[0], '﻿url,path,status,rule,finding,severity,level')
    assert.equal(lines.length - 1, findings(after))
    assert.ok(
      lines.includes(
        origin +
          orphan +
          ',' +
          orphan +
          ',200,links_orphan,Page without incoming internal links,warning,warning',
      ),
      lines.join('\n'),
    )
    const one = await exportAudit(t.app, actor, target, { format: 'csv', rule: 'title_duplicate' })
    const duplicates = (await read(one.body)).trimEnd().split('\r\n').slice(1)
    assert.deepEqual(
      duplicates.map((line) => line.split(',')[1]),
      ['/artikel/2', '/artikel/25'],
    )
    assert.equal(one.name, 'audit-' + whole + '-title_duplicate.csv')

    // JSON and Markdown for agents: finding, guidance and every affected URL.
    const json = JSON.parse(
      await read((await exportAudit(t.app, actor, target, { format: 'json' })).body),
    ) as {
      audit: { pagesChecked: number; extent: { linkMetrics: string } }
      findings: { rule: string; guidance: string; pages: number; urls: string[] }[]
    }
    assert.equal(json.audit.pagesChecked, size + 2)
    assert.equal(json.audit.extent.linkMetrics, 'assessable')
    for (const finding of json.findings) {
      assert.equal(finding.urls.length, finding.pages)
      assert.ok(finding.guidance.length > 10)
    }
    assert.deepEqual(json.findings.find((f) => f.rule === 'links_orphan')?.urls, [origin + orphan])
    const markdown = await read((await exportAudit(t.app, actor, target, { format: 'markdown' })).body)
    assert.match(markdown, /^# Site audit: `garten\.auditfixture`/)
    assert.match(
      markdown,
      /## Page without incoming internal links \(`links_orphan`, warning, 1 page\)\n\n.+\n\n- `https:\/\/garten\.auditfixture\/verwaist`\n/,
    )
    const partial = await read(
      (await exportAudit(t.app, actor, { workspaceId: a, auditId: cut }, { format: 'markdown' })).body,
    )
    assert.match(partial, /ended: page_limit 12/)
    assert.match(partial, /not assessable/)

    // The route streams a download with strict headers and refuses invalid queries.
    const app = new Hono()
      .onError((error, c) => c.text(error.message, 400))
      .route('/', auditExportRoutes({ db: t.app, actor: () => Promise.resolve(actor) }))
    const path = `/api/v1/workspaces/${a}/audits/${whole}/export`
    const reply = await app.request(path + '?format=markdown&rule=links_orphan')
    assert.equal(reply.status, 200)
    assert.equal(reply.headers.get('Content-Type'), 'text/markdown; charset=utf-8')
    assert.equal(
      reply.headers.get('Content-Disposition'),
      `attachment; filename="audit-${whole}-links_orphan.md"`,
    )
    assert.equal(reply.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(reply.headers.get('Cache-Control'), 'private, no-store')
    const brief = await reply.text()
    assert.match(brief, /links_orphan/)
    assert.doesNotMatch(brief, /<https?:\/\//)
    assert.doesNotMatch(brief, /description_duplicate/)
    assert.equal((await app.request(path + '?format=xml')).status, 400)
    assert.equal((await app.request(path + '?rule=unknown')).status, 400)

    // Another organization's member cannot export the run.
    await assert.rejects(exportAudit(t.app, other, target, { format: 'csv' }))
  } finally {
    await worker.close()
  }
})

// The regression of 16.12.: a whole-site crawl far below its limit with a
// sitemap that lists foreign and uncheckable URLs, an oversize page and a link
// that leaves the website. It ended as "page limit reached" with unassessed links.
await test('a crawl that reached every page below its limit is complete despite skipped pages', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const profile = await approve(t, worker)
    // A long slug of hyphenated words is an ordinary article and gets checked.
    // One piece of 40 or more letters and digits is a token and is never requested (PagePath).
    const long = '/de/blog/ga4-bigquery-consent-mode-modellierung-export'
    const token = '/download/' + 'Xk3pQ9'.repeat(7)
    const listed =
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      [origin + '/', origin + orphan, origin + long, origin + token, 'https://andere.example/seite']
        .map((url) => '<url><loc>' + url + '</loc></url>')
        .join('') +
      '</urlset>'
    const links = ['/artikel/1', '/gross', '/anmelden']
    const source: FetchPage = ({ path, resource }) => {
      if (resource === 'sitemap')
        return Promise.resolve(
          path === '/sitemap.xml'
            ? { ok: true, path, status: 200, redirects: 0, html: listed }
            : { ok: true, path, status: 404, redirects: 0, html: '' },
        )
      if (path === '/gross') return Promise.resolve({ ok: false, reason: 'oversize' })
      if (path === '/anmelden') return Promise.resolve({ ok: false, reason: 'redirect' })
      const reply: Fetched =
        path === '/'
          ? { ok: true, path, status: 200, redirects: 0, html: html('Gartenpflege', links) }
          : path === '/artikel/1' || path === orphan || path === long
            ? { ok: true, path, status: 200, redirects: 0, html: html('Seite ' + path, ['/']) }
            : { ok: true, path, status: 404, redirects: 0, html: '' }
      return Promise.resolve(reply)
    }
    const id = await run(t, worker, profile, 5000, source)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const summary = await getAuditSummary(t.app, actor, { workspaceId: a, auditId: id })
    assert.equal(summary.coverage, 'complete')
    assert.deepEqual(summary.extent, {
      pageLimit: 5000,
      pagesChecked: 4,
      end: { code: 'pages_skipped' },
      linkMetrics: 'assessable',
    })
    const stored = (
      await t.admin.query<{ crawl_stop: string; crawl_sitemap_unchecked: number; sitemap: string }>(
        `SELECT a.crawl_stop,a.crawl_sitemap_unchecked,p.facts->>'sitemap' AS sitemap FROM data.audit a
         JOIN data.audit_page p ON p.audit_id=a.id AND p.ordinal=0 WHERE a.id=$1`,
        [id],
      )
    ).rows[0]
    // The foreign URL and the token path cannot be requested. They count as unchecked
    // sitemap entries. The long article is checked and stored with its own row.
    assert.deepEqual(stored, { crawl_stop: 'skipped', crawl_sitemap_unchecked: 2, sitemap: 'added' })
    const article = await t.admin.query<{ status: number }>(
      `SELECT p.status FROM data.audit_page p JOIN data.url_ref u ON u.id=p.url_id
       WHERE p.audit_id=$1 AND u.path=$2`,
      [id, long],
    )
    assert.deepEqual(article.rows, [{ status: 200 }])
    const depth = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId: id },
      { part: 'depth' },
    )
    assert.ok(depth.part === 'depth' && depth.distribution)
    // The orphan and the article are both listed only in the sitemap.
    assert.equal(depth.distribution.orphanCandidates, 2)
  } finally {
    await worker.close()
  }
})

await test('the newest complete run keeps its details after newer partial runs, and run lists show reduced runs', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const profile = await approve(t, worker)
    const whole = await run(t, worker, profile, 100)
    const partial = []
    for (let i = 0; i < 4; i++) partial.push(await run(t, worker, profile, 5))
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const rows = async (id: AuditId) =>
      Number(
        (
          await t.admin.query<{ n: string }>(
            'SELECT count(*) AS n FROM data.audit_page WHERE audit_id=$1',
            [id],
          )
        ).rows[0]?.n,
      )
    // Three newest runs plus the newest complete one keep every detail. The
    // oldest partial run keeps its pages without single links (reduced).
    assert.equal(await rows(whole), size + 2)
    for (const id of partial) assert.equal(await rows(id), 5)
    const edges = await t.admin.query('SELECT FROM data.audit_edge WHERE audit_id=$1', [partial[0]])
    assert.equal(edges.rowCount, 0)

    // Trends and run lists agree on which runs keep details.
    const series = await getAuditStats(t.app, actor, { workspaceId: a }, { part: 'series' })
    assert.ok(series.part === 'series')
    const details = new Map(series.runs.map((point) => [point.auditId, point.retention]))
    assert.deepEqual(
      [whole, ...partial].map((id) => details.get(id)),
      ['full', 'reduced', 'full', 'full', 'full'],
    )
    const latest = partial.at(-1)!
    const listed = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId: latest },
      { part: 'runs', ids: [latest, ...partial.slice(0, 3), whole].join(',') },
    )
    assert.ok(listed.part === 'runs')
    const available = new Map(listed.runs.map((r) => [r.auditId, [r.available, r.retention]]))
    assert.deepEqual(
      [whole, ...partial].map((id) => available.get(id)),
      [
        [true, 'full'],
        [true, 'reduced'],
        [true, 'full'],
        [true, 'full'],
        [true, 'full'],
      ],
    )
    assert.equal(listed.runs.find((r) => r.auditId === whole)?.extent?.end.code, 'site_complete')
    assert.equal(listed.runs.find((r) => r.auditId === latest)?.extent?.end.code, 'page_limit')
    // The reduced run keeps click depth from stored metrics, its links answer as expired.
    const reduced = { workspaceId: a, auditId: partial[0]! }
    const kept = await getAuditInsights(t.app, actor, reduced, { part: 'depth' })
    assert.ok(kept.part === 'depth' && kept.distribution)
    await assert.rejects(
      getAuditInsights(t.app, actor, reduced, { part: 'links', page: '1' }),
      /detail_expired/,
    )
    const depth = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId: whole },
      { part: 'depth' },
    )
    assert.ok(depth.part === 'depth' && depth.distribution)
  } finally {
    await worker.close()
  }
})
