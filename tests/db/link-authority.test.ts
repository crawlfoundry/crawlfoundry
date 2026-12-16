import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { auditInsights, bind, listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('reach weights links by placement, nofollow group and repetition and lists eligible pages', async () => {
  await using t = await setup()
  const { a, b, editor, reader } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)
  const nav = '<nav><a href="/a">A</a><a href="/b">B</a></nav>'
  const html = new Map([
    [
      '/',
      nav +
        '<main>' +
        '<a href="/a">Read</a>'.repeat(4) +
        '<a href="/b" rel="nofollow">N</a><a href="/b">F</a><a href="/b" rel="nofollow">N</a>' +
        '<a href="/gone">Gone</a><a href="/">Self</a></main><footer><a href="/c">C</a></footer>',
    ],
    ['/a', nav],
    ['/b', nav + '<main><a href="/c">More</a></main>'],
    ['/c', '<main><a href="/">Home</a></main>'],
  ])
  const source = samples(undefined, ({ path }) =>
    Promise.resolve(
      path === '/gone'
        ? { ok: true, path, redirects: 0, status: 404, html: '' }
        : {
            ok: true,
            path,
            redirects: 0,
            status: 200,
            html: '<html lang="en"><title>T</title><h1>T</h1>' + (html.get(path) ?? ''),
          },
    ),
  )
  const job = await startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  await processAudit(worker, source, job.operationId)
  const { auditId } = await getOperation(t.app, reader, a, job.operationId)
  assert.ok(auditId)
  const ordinals = await t.admin.query<{ path: string; ordinal: number }>(
    'SELECT u.path,p.ordinal FROM data.audit_page p JOIN data.url_ref u ON u.id=p.url_id WHERE p.audit_id=$1',
    [auditId],
  )
  const at = new Map(ordinals.rows.map((r) => [r.path, r.ordinal]))
  const name = new Map(ordinals.rows.map((r) => [r.ordinal, r.path]))
  assert.equal(at.size, 5)
  // A noindex page and an earlier count-only edge without flags.
  await t.admin.query(
    `UPDATE data.audit_page SET facts=jsonb_set(facts,'{noindex}','true') WHERE audit_id=$1 AND ordinal=$2`,
    [auditId, at.get('/c')],
  )
  await t.admin.query(
    `INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount) VALUES($1,$2,$3,$4,'content',8)`,
    [a, auditId, at.get('/c'), at.get('/a')],
  )
  const [scope] = await t.app.read(reader, (tx) => listScopes(tx, a))
  assert.ok(scope)
  // Like workspaceQuery, bind the authorized scope for reading first.
  const read = (site = scope.site) =>
    t.app.read(reader, async (tx) => {
      await bind(tx, scope, 'read')
      return auditInsights.reach(tx, { ...scope, site }, auditId)
    })
  const value = await read()
  assert.ok(value)
  const sorted = (list: number[]) => list.every((n, i) => !i || (list[i - 1] ?? n) < n)
  assert.ok(sorted(value.links.map(([src]) => src)))
  assert.ok(value.links.every(([, targets]) => sorted(targets)))
  const pairs = Object.fromEntries(
    value.links.flatMap(([src, targets, content, weights]) =>
      targets.map((dst, i) => [
        name.get(src) + ' ' + name.get(dst),
        [weights[i], content.includes(dst)],
      ]),
    ),
  )
  assert.deepEqual(pairs, {
    // Four equal content links 1.2 plus navigation 0.35.
    '/ /a': [1.55, true],
    // Content: one followed 1 and two nofollow 0.2*1.1, plus navigation.
    '/ /b': [1.57, true],
    '/ /gone': [1, true],
    '/ /c': [0.2, false],
    '/a /b': [0.35, false],
    '/b /a': [0.35, false],
    '/b /c': [1, true],
    '/c /': [1, true],
    // Eight count-only occurrences keep the head flags: 1+0.1*log2(8).
    '/c /a': [1.3, true],
  })
  assert.deepEqual(
    value.eligible,
    ['/', '/a', '/b'].map((path) => at.get(path)).sort((x = 0, y = 0) => x - y),
  )

  // A render failure is no successful measurement.
  await t.admin.query(
    `UPDATE data.audit_page SET facts=facts||'{"renderFailure":"timeout"}' WHERE audit_id=$1 AND ordinal=$2`,
    [auditId, at.get('/b')],
  )
  assert.deepEqual(
    (await read())?.eligible,
    ['/', '/a'].map((path) => at.get(path)).sort((x = 0, y = 0) => x - y),
  )

  // Another workspace and direct callers outside an app session read nothing.
  assert.equal(await read(b), undefined)
  // Without the bound read action the same session reads nothing.
  assert.equal(await t.app.read(reader, (tx) => auditInsights.reach(tx, scope, auditId)), undefined)
  const direct = await t.admin.query<{ value: unknown }>('SELECT data.insight_reach($1,$2) AS value', [
    a,
    auditId,
  ])
  assert.equal(direct.rows[0]?.value, null)
})
