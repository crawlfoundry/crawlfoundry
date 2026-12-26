// Two finished runs of one website over the synthetic fetcher. The second round lost the last
// page and the title of page 5.
import assert from 'node:assert/strict'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { getOperation } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { Database } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import type { TestSystem } from '../setup.ts'
import { publicRun } from './audit-public-run.ts'

export const size = 30
const website =
  (round: 1 | 2): FetchPage =>
  ({ path, origin, resource }) => {
    if (resource === 'link')
      return Promise.resolve({
        ...{ ok: true, path, html: '', redirects: 0, link: true },
        status: origin.includes('weg') ? 404 : 200,
      })
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    const last = round === 1 ? size : size - 1
    if (path !== '/' && !(n >= 1 && n <= last))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    const title = round === 2 && n === 5 ? '' : '<title>Gartenpflege Teil ' + n + '</title>'
    const links = [n + 1, n + 2]
      .filter((next) => next <= last)
      .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + '</a>')
      .join('')
    const html =
      '<html lang="de"><head>' +
      title +
      '<meta name="description" content="Tipps ' +
      n +
      '"></head><body><h1>Pflege ' +
      n +
      '</h1><main><p>' +
      'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(20) +
      '</p>' +
      links +
      (n === 3 ? '<a href="https://weg.linkziel.auditfixture/alt?quelle=1">Quelle</a>' : '') +
      '</main><footer><a href="https://verband.linkziel.auditfixture/">Verband</a></footer></body></html>'
    return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
  }

export async function crawled(t: TestSystem, worker: Database, pages: FetchPage) {
  const { a, owner } = t.fixture
  // publicRun takes the workspace offline for its approval. The next run starts online.
  await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [a])
  const id = await publicRun(t, worker, size + 5)
  await processAudit(worker, samples(undefined, pages), id)
  const { auditId } = await getOperation(t.app, owner, a, id)
  assert.ok(auditId)
  return auditId
}
export async function twoRuns(t: TestSystem, worker: Database) {
  const first = await crawled(t, worker, website(1))
  return { first, second: await crawled(t, worker, website(2)) }
}
