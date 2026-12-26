// Retention tiers of whole-site runs, rechecks and exports (ADR 0008,
// audit_retention_tiers.sql) through the real data.compact: the three newest
// runs and the newest complete run keep everything, further runs up to ten keep
// pages without single links, older runs and runs past 13 months keep only
// their summary. Rechecks keep one slot and exports two of their own.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. A site larger than the page limit ends as a partial run.
function site(size: number) {
  return samples(undefined, ({ path }) => {
    const n = path === '/' ? 0 : Number(path.slice(1))
    if (path !== '/' && !(n >= 1 && n <= size))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    const links = [1, 2, 3]
      .map((step) => n + step)
      .filter((next) => next <= size)
      .map((next) => '<a href="/' + next + '">Seite ' + next + '</a>')
      .join('')
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        '<html lang="de"><title>Seite ' +
        n +
        '</title><h1>Seite ' +
        n +
        '</h1><nav>' +
        links +
        '</nav></html>',
    })
  })
}
type Tier = 'full' | 'reduced' | 'none'
async function tiers(t: TestSystem, w: string) {
  const rows = await t.admin.query<{ id: string; tier: Tier; stats: boolean }>(
    `SELECT a.id,CASE WHEN NOT EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=a.workspace_id AND p.audit_id=a.id)
         THEN 'none' WHEN EXISTS(SELECT FROM data.audit_link_run l WHERE l.workspace_id=a.workspace_id
           AND l.audit_id=a.id AND l.links_removed_at IS NOT NULL) THEN 'reduced' ELSE 'full' END AS tier,
       a.stats IS NOT NULL AS stats
     FROM data.audit a WHERE a.workspace_id=$1`,
    [w],
  )
  return new Map(rows.rows.map((r) => [r.id, r]))
}
async function compact(t: TestSystem, w: string) {
  // Each call removes at most ten runs. Repeat until nothing changes.
  for (let i = 0; i < 5; i++) await t.admin.query('SELECT data.compact($1)', [w])
}

async function crawler(t: TestSystem) {
  const worker = await t.worker()
  await authorizedHttps(t, t.admin, worker)
  const run = async (w: WorkspaceId, size: number) => {
    const job = await startAudit(t.app, t.fixture.owner, w, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, site(size), job.operationId)
    const done = await getOperation(t.app, t.fixture.owner, w, job.operationId)
    assert.equal(done.status, 'completed')
    assert.ok(done.auditId)
    return { audit: done.auditId, operation: job.operationId as string }
  }
  return { worker, run }
}

await test('data.compact keeps full, reduced and summary runs and the separate recheck and export slots', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const { worker, run } = await crawler(t)
  try {
    // Rechecks and exports first, each turned into its kind right after it was
    // published, so no whole-site run is ever compacted by them.
    const subset = async (kind: 'export' | 'recheck') => {
      const { audit, operation } = await run(a, 3)
      if (kind === 'export')
        await t.admin.query("UPDATE data.audit SET source='export',coverage='partial' WHERE id=$1", [
          audit,
        ])
      else {
        await t.admin.query("UPDATE data.audit SET coverage='partial' WHERE id=$1", [audit])
        // A recheck names its work package. The finished run's HTTPS approval check
        // would refuse a changed input, so the tag is set with that check paused.
        await t.admin.query('BEGIN')
        await t.admin.query('ALTER TABLE jobs.operation DISABLE TRIGGER current_https_approval')
        await t.admin.query(
          'UPDATE jobs.operation SET input=input||jsonb_build_object($2::text,$3::text) WHERE id=$1',
          [operation, 'packageId', randomUUID()],
        )
        await t.admin.query('ALTER TABLE jobs.operation ENABLE TRIGGER current_https_approval')
        await t.admin.query('COMMIT')
      }
      return audit
    }
    const export3 = await subset('export')
    const recheck2 = await subset('recheck')
    const export2 = await subset('export')
    const export1 = await subset('export')
    const recheck1 = await subset('recheck')

    // Eleven complete whole-site runs, then three partial ones: the newest
    // complete run is the fourth newest and keeps everything too.
    const whole: string[] = []
    for (let i = 0; i < 11; i++) whole.push((await run(a, 3)).audit)
    // Only public crawls check external links, so three of these get their list here. It stays
    // exactly as long as the single links: of the three only with the newest complete run.
    const listed = async () => {
      const found = await t.admin.query<{ audit_id: string }>(
        'SELECT audit_id FROM data.audit_link_run WHERE external IS NOT NULL AND audit_id=ANY($1::uuid[])',
        [whole],
      )
      return found.rows.map((row) => row.audit_id).toSorted()
    }
    await t.admin.query("UPDATE data.audit_link_run SET external='[]' WHERE links_removed_at IS NULL")
    assert.deepEqual(await listed(), whole.slice(-3).toSorted())
    for (let i = 0; i < 3; i++) whole.push((await run(a, 30)).audit)
    const coverage = await t.admin.query<{ coverage: string }>(
      'SELECT coverage FROM data.audit WHERE id=ANY($1::uuid[]) ORDER BY checked_at',
      [whole],
    )
    assert.deepEqual(
      coverage.rows.map((r) => r.coverage),
      [...Array<string>(11).fill('complete'), 'partial', 'partial', 'partial'],
    )
    await compact(t, a)
    const kept = await tiers(t, a)
    const newest = [...whole].reverse()
    assert.deepEqual(
      newest.map((id) => kept.get(id)?.tier),
      [
        ...Array<Tier>(4).fill('full'),
        ...Array<Tier>(6).fill('reduced'),
        ...Array<Tier>(4).fill('none'),
      ],
    )
    assert.deepEqual(await listed(), whole.slice(10, 11))
    // A run without details keeps its summary for trend charts.
    assert.ok(newest.every((id) => kept.get(id)?.stats))
    // One recheck and two exports keep their details, outside the ten slots.
    assert.deepEqual(
      [recheck1, recheck2, export1, export2, export3].map((id) => kept.get(id)?.tier),
      ['full', 'none', 'full', 'full', 'none'],
    )
  } finally {
    await worker.close()
  }
})

await test('a run past 13 months loses its details even among the newest runs', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const { worker, run } = await crawler(t)
  try {
    const older = (await run(a, 3)).audit
    const newer = (await run(a, 3)).audit
    await t.admin.query(
      "UPDATE data.audit SET checked_at=(extract(epoch FROM now()-interval '13 months 1 day')*1000)::bigint WHERE id=$1",
      [older],
    )
    await compact(t, a)
    const kept = await tiers(t, a)
    assert.equal(kept.get(older)?.tier, 'none')
    assert.equal(kept.get(older)?.stats, true)
    assert.equal(kept.get(newer)?.tier, 'full')
  } finally {
    await worker.close()
  }
})
