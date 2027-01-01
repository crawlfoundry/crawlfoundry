import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { StudyJob } from '@crawlfoundry/contracts/competitor-study'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { startAudit } from '@crawlfoundry/core'
import { studyService } from '@crawlfoundry/core/competitor-study'
import { processStudy } from '@crawlfoundry/core/competitor-study-run'
import type { Database } from '@crawlfoundry/database'
import { sample } from '@crawlfoundry/contracts/agent/competitors'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { buy, date, market, gap, keyword, openActions, ranked } from '../db/market-lists-fixture.ts'
import type { Connected, Prepared } from './prepared.ts'

// Texts of an answer that no website and no stranger writes, by capability and path
// (untrusted.test.ts).
const host = 'a host name, which holds no sentence'
export const plainTexts: Record<string, Record<string, string>> = {
  'competitors.topics': { 'items.top10': host },
  'competitors.keywords': { 'items.rivals': host },
  'competitors.duel': { a: host, b: host },
  'competitors.keyword_gaps': { unknown: host, note: 'a sentence this server writes' },
  'competitors.link_gaps': { unknown: host, 'items.rivals': host },
}

export async function prepare({ admin, app, owner, site }: Prepared) {
  const t = { admin }
  await openActions(t)
  const pool = competitorPoolService(app)
  for (const [domain, label] of [
    [sample.rival, 'Radhaus'],
    [sample.removable, 'Alter Laden'],
  ] as const)
    await pool.change(owner, site, { domain, state: 'confirmed', label })
  const now = Date.now()
  await admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,keywords,shared,top10,overlap,visibility,seen_day,created_at,updated_at)
     VALUES($1,$2,'suggested','{tracking}',3,2,1,20,12,$3,$4,$4)`,
    [site, sample.suggested, Math.floor(now / 86400000), now],
  )
  await buy(
    ...([t, site, 'domainReport', 4] as const),
    gap(sample.rival, [
      [sample.gap, 4, 900],
      ['hochbeet bauen', 7, 400],
    ]),
  )
  await buy(t, site, 'domainSnapshot', 4, {
    ...ranked([
      keyword('gartenmöbel kaufen', 3, 300, { host: sample.rival }),
      keyword('rasen säen', 15, 10, { host: sample.rival }),
    ]),
    domain: sample.rival,
  })
  await buy(t, site, 'linkReport', 4, {
    delivery: 'purchase',
    report: {
      ...{ type: 'linkGap', rival: sample.rival },
      rows: [
        { domain: sample.linkGap, links: 4, rank: 420, spam: 3 },
        { domain: 'verzeichnis.example', links: 90, rank: 130 },
      ],
    },
  })
}

// A test that holds a worker already passes it on, the others let this open and close one.
export async function savedStudy({
  worker,
  ...t
}: Parameters<typeof finishedStudy>[0] & { worker: Database | Connected['worker'] }) {
  if (typeof worker !== 'function') return finishedStudy(t, worker)
  const opened = await worker()
  try {
    return await finishedStudy(t, opened)
  } finally {
    await opened.close()
  }
}
// A strategy can only be bound to a page that the last check of the own website saw.
export async function checkedSite(
  { app, site, owner }: Pick<Prepared, 'app' | 'site' | 'owner'>,
  worker: Database,
) {
  const { operationId } = await startAudit(app, owner, site, randomUUID(), {
    ...{ mode: 'sample', pageLimit: 25 },
  })
  await processAudit(worker, sampleSource, operationId)
}
export async function finishedStudy(
  {
    app,
    admin,
    site,
    owner,
    org,
    period = { from: date(30), to: date(0) },
  }: Pick<Prepared, 'app' | 'admin' | 'site' | 'owner' | 'org'> & {
    period?: { from: string; to: string }
  },
  worker: Database,
) {
  const checks = await admin.query('SELECT FROM data.audit WHERE workspace_id=$1', [site])
  if (!checks.rowCount) await checkedSite({ app, site, owner }, worker)
  const host = sample.studyHost
  const scope = { host, market, period, filter: {} }
  await competitorPoolService(app).change(owner, site, { domain: host, state: 'confirmed', label: null })
  const rows = Array.from({ length: 36 }, (_, i) => ({
    url: 'https://' + host + '/blog/rosen/rasen-' + i,
    organic: { keywords: 10, traffic: 100 - i },
  }))
  const age = Math.round((Date.parse(date(0)) - Date.parse(period.to)) / 86400000) + 1
  await buy({ admin }, site, 'domainReport', age, {
    domain: host,
    delivery: 'purchase',
    report: { type: 'pages', rows },
  })
  const service = studyService(app)
  const request = { requestId: randomUUID(), scope }
  const run = await service.start(owner, site, request)
  assert.equal((await service.start(owner, site, request)).id, run.id)
  const fetch: FetchPage = async (job, signal, permit) => {
    assert.equal(signal.aborted, false)
    assert.equal(job.study, true)
    assert.equal(job.origin, 'https://' + host)
    const kind = job.resource === 'robots' || job.resource === 'sitemap' ? job.resource : 'page'
    assert.ok(await permit?.({ kind: 'dns', host }))
    assert.ok(await permit?.({ kind, host }))
    // The pace of one request a second has its own test (competitor-study.test.ts).
    await admin.query('UPDATE jobs.competitor_study SET last_sent=last_sent-1000 WHERE id=$1', [run.id])
    const number = Number(job.path.split('-').at(-1))
    const html =
      kind === 'robots'
        ? 'User-agent: *\nAllow: /'
        : kind === 'sitemap'
          ? '<urlset/>'
          : '<main><h1>Rasen pflegen</h1><p>So pflegst du deinen Garten ganz einfach.</p>' +
            (number < 12 ? '<table><tr><td>Frühling</td></tr></table>' : '') +
            '</main>'
    return { ok: true, path: job.path, html, status: 200, redirects: 0 }
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await service.detail(owner, site, { id: run.id })
    if (current.result) {
      assert.ok(current.result.ideas.some((idea) => idea.id === 'feature:tables'))
      return current
    }
    const job = await admin.query<{ generation: string }>(
      'SELECT generation FROM jobs.competitor_study WHERE workspace_id=$1 AND id=$2',
      [site, run.id],
    )
    await processStudy(
      worker,
      StudyJob.parse({
        v: 1,
        organizationId: org,
        workspaceId: site,
        runId: run.id,
        generation: job.rows[0]?.generation,
      }),
      fetch,
      new AbortController().signal,
    )
  }
  return assert.fail('Study did not finish')
}

// Studies start the normal way and only get the IDs the examples name. The second one waits for
// the example of study_start, so study_cancel finds a running study.
export async function connected(t: Prepared & Pick<Connected, 'worker'>) {
  const nextId = (id: string) =>
    t.admin.query(`ALTER TABLE jobs.competitor_study ALTER COLUMN id SET DEFAULT '${id}'::uuid`)
  await nextId(sample.study)
  await savedStudy({ ...t, period: { from: '2026-01-01', to: '2026-01-31' } })
  await nextId(sample.activeStudy)
}
