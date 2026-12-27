import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import type { TestSystem } from '../setup.ts'

// A small website with links, one broken page and search readings.
export const origin = 'https://garten.example'
const link = (path: string, words: string) => `<a href="${path}">${words}</a>`
const page = (title: string, body: string, path?: string) =>
  `<html lang="de"><head><meta name="viewport" content="width=device-width">${path ? `<link rel="canonical" href="${origin}${path}">` : ''}<title>${title}</title><meta name="description" content="${title} im Überblick"></head><body><h1>${title}</h1><p>${body}</p></body></html>`
export const pages: Readonly<Record<string, string>> = {
  '/': page(
    'Gartenbau Beispiel',
    [
      link('/rosen-pflege', 'Pflege'),
      link('/rosen-sorten', 'Sorten'),
      link('/balkon', 'Balkon'),
      link('/alt', 'Alt'),
    ].join(' '),
  ),
  '/rosen-pflege': page(
    'Rosen richtig pflegen',
    'So gelingt es. ' + link('/', 'Start'),
    '/rosen-pflege',
  ),
  '/rosen-sorten': page(
    'Rosen Sorten für den Garten',
    'Viele Sorten. ' + link('/', 'Start'),
    '/rosen-sorten',
  ),
  '/balkon': page('Balkon mit Rosen gestalten', 'Ideen für kleine Flächen. ' + link('/', 'Start')),
}
const reads =
  (site: Readonly<Record<string, string>>): FetchPage =>
  ({ path }) => {
    const html = site[path]
    return Promise.resolve({
      ok: true,
      path,
      status: html ? 200 : 404,
      redirects: 0,
      html: html ?? page('Nicht gefunden', 'Leer'),
    })
  }
export const fetchPages = reads(pages)

// A test with other pages hands over its own. Those above are the same for every test.
export async function gardenAudit(t: TestSystem, site = pages) {
  const { a, owner } = t.fixture
  const worker = await t.worker()
  await authorizedHttps(t, t.admin, worker)
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), {
    mode: 'http',
    pageLimit: 25,
  })
  await processAudit(worker, samples(undefined, reads(site)), operationId)
  await worker.close()
  const { auditId } = await getOperation(t.app, owner, a, operationId)
  assert.ok(auditId)
  return auditId
}

const reading = (clicks: number, impressions: number, position: number) => ({
  clicks,
  impressions,
  position,
})
const values = reading(60, 2000, 6)
const row = (
  name: string,
  now: [number, number, number],
  before: [number, number, number] | null = null,
) => ({ name, ...reading(...now), previous: before && reading(...before) })
export const report = GoogleReport.parse({
  kind: 'search',
  partial: false,
  current: { period: { from: '2026-11-01', to: '2026-11-28' }, values, days: [] },
  previous: { period: { from: '2026-10-04', to: '2026-10-31' }, values, days: [] },
  groups: {
    page: [
      row(origin + '/rosen-pflege', [40, 900, 6], [70, 950, 4]),
      row(origin + '/rosen-sorten', [12, 300, 9], [10, 280, 9]),
      row(origin + '/alt', [3, 50, 12]),
    ],
  },
  queryPages: [
    { ...row('rosen pflegen', [20, 400, 5], [40, 500, 3]), page: origin + '/rosen-pflege' },
    { ...row('rosen pflegen', [2, 90, 14], [1, 80, 15]), page: origin + '/rosen-sorten' },
    { ...row('rosen schneiden', [8, 300, 7], [9, 300, 7]), page: origin + '/rosen-pflege' },
    { ...row('robuste rosen sorten', [6, 150, 8], [6, 150, 8]), page: origin + '/rosen-sorten' },
  ],
})
export async function searchSource(t: TestSystem, snapshot: GoogleReport = report) {
  const { a, org, owner } = t.fixture
  assert.equal(owner.kind, 'session')
  const [source, account] = [randomUUID(), randomUUID()]
  await t.admin.query(
    `INSERT INTO app.google_account(id,organization_id,epoch,incarnation,user_id,provider,label,shared,sealed,created_at)
     SELECT $1,$2,$3,m.incarnation,m.user_id,'gsc','Search',false,repeat('y',48),1 FROM app.membership m
     WHERE m.organization_id=$2 AND m.role='owner' LIMIT 1`,
    [account, org, t.epoch],
  )
  await t.admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,provider,target,
       label,sealed,fingerprint,created_at,fetched_at,snapshot)
     SELECT id,organization_id,customer_id,'googleSearch',$2,$3,'gsc','sc-domain:garten.example','Search',
       repeat('x',48),repeat('a',64),1,$4,$5 FROM app.workspace WHERE id=$1`,
    [a, source, t.epoch, Date.now(), JSON.stringify(snapshot)],
  )
  await t.admin.query('INSERT INTO data.google_binding(source,account) VALUES($1,$2)', [source, account])
}
