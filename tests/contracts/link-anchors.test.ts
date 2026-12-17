import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy, startAudit, getOperation } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { local } from '../../tools/local.ts'
import { login, expectProblem } from '../client.ts'

await test('link labels summarize the complete filtered selection without leaking hidden text', async (suite) => {
  await using t = await local({ worker: false })
  const { a, b, owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(t, admin, worker)
  // Every page repeats the same menu, so all but one source are stored as templates.
  const nav = '<nav><a href="/">Start</a><a href="/kontakt/">Kontakt</a></nav>'
  const page = (title: string, body: string) =>
    '<html lang="de"><title>' + title + '</title>' + nav + '<main>' + body + '</main>'
  const products = Array.from({ length: 18 }, (_, i) => '/p/' + String(i + 1).padStart(2, '0') + '/')
  const topics = [1, 2, 3, 4, 5].map((i) => '<a href="' + products[i - 1] + '">Thema ' + i + '</a>')
  const contact = (accessory: string) =>
    page('Kontakt', '<a href="/">start</a>' + topics.join('') + '<a href="/p/10/">' + accessory + '</a>')
  const html = new Map<string, string>([
    [
      '/',
      page(
        'Start',
        products.map((p) => '<a href="' + p + '">Mehr erfahren</a>').join('') +
          '<a href="/p/01/">Mehr erfahren</a>' +
          '<a href="/kontakt/"></a><a href="/kontakt/">  </a>' +
          '<a href="/kontakt/">private@example.test</a><a href="/kontakt/" aria-label="private-value"></a>',
      ),
    ],
    ['/kontakt/', contact('Zubehör')],
    ...products.map((p): [string, string] => [p, page('Produkt', '<a href="/">Startseite</a>')]),
  ])
  const adapter = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      html: html.get(path) ?? '',
      status: html.has(path) ? 200 : 404,
      redirects: 0,
    }),
  )
  const run = async () => {
    const { operationId } = await startAudit(t.db, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, adapter, operationId)
    const result = await getOperation(t.db, owner, a, operationId)
    assert.ok(result.auditId)
    return result.auditId
  }
  const auditId = await run()
  const root = t.origin + '/api/v1'
  const headersFor = async (profile: string, id: string) => {
    const cookie = await login(t, profile)
    const dashboard = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const site = dashboard.sites.find((s) => s.workspaceId === id)
    assert.ok(site)
    return {
      cookie,
      'X-Crawl-Session': dashboard.identity.session,
      'X-Crawl-Access': site.accessRevision,
    }
  }
  const path = (site: string, id: string) =>
    root + '/workspaces/' + site + '/audits/' + id + '/insights?'
  const headers = await headersFor('owner', a)
  const links = async (query = '', id = auditId) => {
    const response = await fetch(path(a, id) + 'part=links' + query, { headers })
    const raw = await response.text()
    assert.equal(response.status, 200, raw.slice(0, 200))
    assert.doesNotMatch(raw, /private-value|private@example/)
    const result = AuditInsights.parse(JSON.parse(raw))
    assert.ok(result.part === 'links' && result.anchors)
    return { ...result, anchors: result.anchors }
  }
  const label = (text: string, occurrences: number, sources: number, targets: number) => ({
    text,
    occurrences,
    sources,
    targets,
  })
  const single = (text: string) => label(text, 1, 1, 1)
  const themes = [1, 2, 3, 4, 5].map((i) => single('Thema ' + i))

  await suite.test('duplicates, templates and byte order across the whole run', async () => {
    const all = await links()
    assert.ok(all.total > 20)
    // Ten known labels. The eleventh, lowercase "start", follows every uppercase label in byte order.
    assert.deepEqual(all.anchors, {
      top: [
        label('Kontakt', 20, 20, 1),
        label('Start', 20, 20, 1),
        label('Mehr erfahren', 19, 1, 18),
        label('Startseite', 18, 18, 1),
        ...themes,
        single('Zubehör'),
      ],
      distinct: 11,
      empty: 2,
      unlabelled: 2,
    })
    // Labelled, confirmed empty and unlabelled occurrences partition the selection.
    assert.equal(all.occurrences, 20 + 20 + 19 + 18 + 5 + 1 + 1 + 2 + 2)
  })

  await suite.test('the summary follows every filter and stays stable across pages', async () => {
    const content = await links('&area=content')
    assert.ok(content.total > 20 && content.rows.length === 20)
    const expected = {
      top: [
        label('Mehr erfahren', 19, 1, 18),
        label('Startseite', 18, 18, 1),
        ...themes,
        single('Zubehör'),
        single('start'),
      ],
      distinct: 9,
      empty: 2,
      unlabelled: 2,
    }
    assert.deepEqual(content.anchors, expected)
    const second = await links('&area=content&page=2')
    assert.deepEqual(second.anchors, expected)
    assert.equal(second.total, content.total)
    assert.notDeepEqual(second.rows[0], content.rows[0])

    const menu = await links('&area=navigation&page=2')
    assert.ok(menu.total > 20)
    assert.deepEqual(menu.anchors, {
      top: [label('Kontakt', 20, 20, 1), label('Start', 20, 20, 1)],
      distinct: 2,
      empty: 0,
      unlabelled: 0,
    })

    const empty = await links('&rel=empty')
    assert.deepEqual(empty.anchors, { top: [], distinct: 0, empty: 2, unlabelled: 0 })

    const term = await links('&term=THEMA')
    assert.deepEqual(term.anchors, { top: themes, distinct: 5, empty: 0, unlabelled: 0 })

    const start = content.rows[0]?.source
    assert.ok(start?.path === '/')
    const outgoing = await links('&side=out&focus=' + start.urlId)
    assert.deepEqual(outgoing.anchors, {
      top: [label('Mehr erfahren', 19, 1, 18), single('Kontakt'), single('Start')],
      distinct: 3,
      empty: 2,
      unlabelled: 2,
    })
  })

  await suite.test('labels never cross runs or workspaces', async () => {
    html.set('/kontakt/', contact('Neu'))
    const later = await run()
    const current = await links('&term=/p/10/', later)
    assert.ok(current.anchors.top.some((row) => row.text === 'Neu'))
    assert.ok(!current.anchors.top.some((row) => row.text === 'Zubehör'))
    const earlier = await links('&term=/p/10/')
    assert.ok(earlier.anchors.top.some((row) => row.text === 'Zubehör'))
    assert.ok(!earlier.anchors.top.some((row) => row.text === 'Neu'))
    await expectProblem(
      await fetch(path(b, auditId) + 'part=links', { headers: await headersFor('owner', b) }),
      404,
    )
  })

  await suite.test('a historical run keeps its labels but cannot confirm empty ones', async () => {
    await admin.query('UPDATE data.audit SET rule_version=2 WHERE id=$1', [auditId])
    // A rule set 2 run predates stored link metrics and is read per request.
    await admin.query('DELETE FROM data.audit_link_page WHERE audit_id=$1', [auditId])
    await admin.query('DELETE FROM data.audit_link_run WHERE audit_id=$1', [auditId])
    const old = await links()
    assert.equal(old.distribution?.empty, null)
    assert.equal(old.anchors.empty, null)
    // Without confirmation, empty and hidden labels are both unlabelled, never empty.
    assert.equal(old.anchors.unlabelled, 4)
    assert.equal(old.anchors.distinct, 11)
    assert.deepEqual(old.anchors.top[0], label('Kontakt', 20, 20, 1))
  })
})
