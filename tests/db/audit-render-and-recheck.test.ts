import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { Accepted, Operation, PublicStatus } from '@crawlfoundry/contracts/audit'
import { AuditDetails } from '@crawlfoundry/contracts/evidence'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { auditFindingPages, getOperation, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes, work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { agentServer } from '../agent.ts'
import { ok } from '../features.ts'
import { publicGoogle, publicSite } from '../public-https.ts'
import { setup } from '../setup.ts'
import { articlePage } from './article-page.ts'

async function publish(t: TestContext, pages: number, fallback: boolean) {
  const previous = process.env.CF_RENDER_ENABLED
  t.after(() => {
    if (previous === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = previous
  })
  process.env.CF_RENDER_ENABLED = '1'
  await using handles = new AsyncDisposableStack()
  const google = publicGoogle()
  const site = handles.use(await local({ providers: google.providers, worker: false }))
  const { owner, worker, connect, approve, pulse } = await publicSite(handles, site, google)
  await connect()
  await pulse(await approve())
  const { approval } = PublicStatus.parse(await ok(await owner.call('sources/public-https')))
  assert.ok(approval)
  const response = await owner.call(
    'sources/public-https/start',
    {
      approvalId: approval.approvalId,
      version: approval.version,
      origin: google.origin,
      confirmed: true,
      render: true,
      pageLimit: 25,
    },
    site.fixture.a,
    { 'Idempotency-Key': randomUUID() },
  )
  assert.equal(response.status, 202)
  const { operationId } = Accepted.parse(await response.json())
  const adapter = samples(undefined, ({ path }) => articlePage(path, pages - 1, 'plain'), {
    ready: () => Promise.resolve(true),
    render: ({ html }) =>
      Promise.resolve(fallback ? { ok: false, reason: 'timeout' } : { ok: true, html }),
  })
  const source = fallback ? 'http' : 'rendered'
  const expected = `Der bestätigte JavaScript-Auftrag mit Limit 25 muss ${pages} Seiten als ${source} speichern`
  await assert.doesNotReject(() => processAudit(worker, adapter, operationId), expected)
  const { auditId } = Operation.parse(await ok(await owner.call('operations/' + operationId)))
  assert.ok(auditId, expected)
  const { summary } = AuditDetails.parse(await ok(await owner.call('audits/' + auditId + '/details')))
  assert.equal(summary.source, source, expected)
  assert.equal(summary.pagesChecked, pages, expected)
  if (fallback) assert.equal(summary.coverage, 'partial')
}

await test('Elf gerenderte Seiten lassen sich veröffentlichen', (t) => publish(t, 11, false))
await test('Zehn gerenderte Seiten bleiben gültig', (t) => publish(t, 10, false))
await test('Elf Seiten bleiben beim Rückfall auf HTML erhalten', (t) => publish(t, 11, true))
await test('Zehn Seiten bleiben beim Rückfall auf HTML erhalten', (t) => publish(t, 10, true))

async function preview(target: string) {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [
      a,
      'garten.auditfixture',
    ])
    await work.markSiteCrawl(worker, true)
    const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), {
      pageLimit: 25,
      assets: false,
      rendering: 'off',
    })
    const fetch: FetchPage = ({ path, resource }) => {
      if (resource) return Promise.resolve({ ok: false, reason: 'unsupported' })
      if (path === target)
        return Promise.resolve({ ok: true, path, status: 404, redirects: 0, html: '' })
      return Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html: `<a href="${target}">Weiter</a>`,
      })
    }
    await processAudit(worker, samples(undefined, fetch), operationId)
    const { auditId } = await getOperation(t.app, editor, a, operationId)
    assert.ok(auditId)
    const [scope] = await t.app.read(editor, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...editor, expectedAccess: scope.stamp }
    const rule = 'http_error'
    const found = await auditFindingPages(t.app, actor, a, { audit: auditId, rule })
    assert.deepEqual(
      found.items.map((item) => item.path),
      [target],
    )
    await using server = await agentServer(t)
    const program = await server.connect('mcp')
    return await server.call(program, 'audit_preview', { view: 'recheck', auditId, rule })
  } finally {
    await worker.close()
  }
}

await test('Die Regelwahl meldet eine Parameterseite am gewählten Feld', async () => {
  const { body } = await preview('/seite?page=2')
  assert.equal(body.error, 'invalid_request')
  assert.partialDeepStrictEqual(
    body.fields,
    [{ path: 'rule', issue: 'use_link_crawl' }],
    'Bei der Auswahl über die Regel darf die Vorschau keine eingegebene URL-Liste beanstanden',
  )
})

await test('Eine Regel ohne Parameterseite lässt sich nachprüfen', async () => {
  const { status, body } = await preview('/seite')
  assert.equal(status, 200)
  assert.partialDeepStrictEqual(body.data, { pageLimit: 1 })
})
