import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { checkGap } from '@crawlfoundry/contracts/audit-export'
import { AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import { AuditStatsQuery } from '@crawlfoundry/contracts/audit-stats'
import { Observations, Rule, fileRule } from '@crawlfoundry/contracts/evidence'
import { getAuditInsights, getAuditStats, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'
import { analyze, check } from '../../packages/core/src/rules.ts'

type Facts = Record<string, unknown>
const origin = 'https://studio.example'

// One fully measured page. Every variant takes a proof away or adds a gap.
function variants() {
  const html =
    '<html lang="de"><head><title>Garten</title><meta name="description" content="Pflege">' +
    '<meta name="viewport" content="width=device-width"><link rel="canonical" href="/a">' +
    '<link rel="alternate" hreflang="de" href="/a"><link rel="alternate" hreflang="en" href="/en">' +
    '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"A"}</script>' +
    '</head><body><main><h1>Gartenpflege</h1><p>' +
    'Garten '.repeat(400) +
    '</p><a href="/b">Beete</a><img src="/a.png" alt="Beet" width="2" height="2"></main></body></html>'
  const { facts } = analyze(html, origin, '/a')
  const full = structuredClone<object>(facts) as Facts
  const change = (edit: (f: Record<string, Facts>) => void) => {
    const next = structuredClone(full) as Record<string, Facts>
    edit(next)
    return Observations.parse(next)
  }
  const render = { why: 'all', ms: 5 }
  return [
    change(() => undefined),
    change((f) => void (f.render = { ...render })),
    ...['errors', 'blocked', 'unserved', 'hydration'].map((key) =>
      change((f) => void (f.render = { ...render, [key]: 1 })),
    ),
    change((f) => void (f.render = { ...render, incomplete: true })),
    change((f) => void (f.render = { ...render, failure: 'timeout' })),
    change((f) => void (f.content!.uncertainWords = true)),
    change((f) => void (f.content!.words = 0)),
    change((f) => void (f.technical!.invalidRefresh = true)),
    change((f) => void (f.technical!.incompleteAlternates = true)),
    change((f) => {
      f.technical!.canonical = 'unresolved'
      f.technical!.canonicalPath = null
    }),
    change((f) => void (f.structured!.malformed = 1)),
    change((f) => void Object.assign(f, { errorText: true })),
    change((f) => void Object.assign(f, { fromSitemap: true, inSitemap: true, sitemap: 'added' })),
    change((f) => void Object.assign(f, { sitemap: 'added', sitemapTargetsChecked: false })),
    change((f) => void Object.assign(f, { sitemap: 'added', sitemapTargetsChecked: true })),
    change(
      (f) =>
        void Object.assign(f, {
          sitemap: 'added',
          sitemapTargetsChecked: true,
          listing: { errors: 0, blocked: 0, files: 0, unknownPolicy: 1 },
        }),
    ),
    change(
      (f) =>
        void Object.assign(f, {
          sitemap: 'added',
          sitemapTargetsChecked: true,
          listing: { errors: 0, blocked: 0, files: 0, transport: 1 },
        }),
    ),
    change((f) => void Object.assign(f, { noindex: true })),
    change((f) => void (f.render = { ...render, rawElements: 90, elements: 120 })),
    change((f) => void (f.structured!.skipped = 1)),
  ]
}

await test('rule set 15 reads, stores and compares the new evidence', async (suite) => {
  await using t = await setup()
  await suite.test('PostgreSQL and the page checks agree on every unmeasured rule', async () => {
    const pages = variants()
    const rules = Rule.options.filter((rule) => !fileRule(rule) && rule !== 'http_error')
    const { rows } = await t.admin.query<{ rule: Rule; page: number; measured: boolean }>(
      `SELECT rule,n::int-1 AS page,data.rule_measured(rule,f) AS measured
       FROM unnest($1::text[]) rule CROSS JOIN jsonb_array_elements($2::jsonb) WITH ORDINALITY x(f,n)`,
      [rules, JSON.stringify(pages)],
    )
    assert.equal(rows.length, rules.length * pages.length)
    const issues = pages.map((facts) => check(facts).map((issue) => issue.rule))
    const wrong = rows.filter(
      ({ rule, page, measured }) =>
        // A finding is its own proof. Only its absence needs a measurement.
        !issues[page]!.includes(rule) &&
        measured !== !checkGap(rule, { status: 200, issues: issues[page]!, facts: pages[page]! }),
    )
    assert.deepEqual(
      wrong.map(({ rule, page, measured }) => `${rule} ${page} ${measured}`),
      [],
    )
  })

  const { a, owner } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...owner, expectedAccess: scope.stamp }
  const run = async (missing: string[]) => {
    const source = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        redirects: 0,
        status: path === '/empty' ? 204 : 200,
        html:
          path === '/empty'
            ? ''
            : path === '/'
              ? '<h1>Shop</h1><a href="/one">1</a><a href="/two">2</a><a href="/empty">E</a>'
              : missing.includes(path)
                ? '<main><h1>Produkt nicht gefunden</h1></main>'
                : '<main><h1>Produkt ' + path + '</h1></main>',
      }),
    )
    const job = await startAudit(t.app, owner, a, randomUUID(), { mode: 'http', pageLimit: 10 })
    await processAudit(worker, source, job.operationId)
    const { auditId } = await getOperation(t.app, owner, a, job.operationId)
    assert.ok(auditId)
    return auditId
  }
  const both = await run(['/one', '/two'])
  const one = await run(['/one'])
  const none = await run([])

  await suite.test('an empty answer is a page and the detail names its new facts', async () => {
    const target = { workspaceId: a, auditId: both }
    const list = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'inventory' }),
    )
    assert.ok(list.part === 'inventory')
    const row = (path: string) => list.rows.find((r) => r.path === path)
    const empty = row('/empty')
    assert.deepEqual([empty?.status, empty?.facts, empty?.issues], [204, null, []])
    const found = row('/one')
    assert.ok(found)
    assert.ok(found.issues.includes('soft_404'))
    // Lists stay small, only the page detail carries the evidence.
    assert.equal(found.facts?.soft404, undefined)
    const detail = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'page', focus: found.urlId }),
    )
    assert.ok(detail.part === 'page')
    assert.equal(detail.page.facts?.soft404, true)
    assert.equal(detail.page.facts?.depth, 1)
  })

  await suite.test('a private neighbour of the shown facts stays in the database', async () => {
    const { rows } = await t.admin.query<{ shown: unknown }>(
      `SELECT data.page_evidence('{"technical":{"images":1}}',
         '{"secret":1,"soft404":true,"technical":{"images":1,"secret":2,"viewportWidth":"missing"}}',true) AS shown`,
    )
    assert.deepEqual(rows[0]?.shown, {
      soft404: true,
      technical: { images: 1, viewportWidth: 'missing' },
    })
    const granted = await t.admin.query<{ ok: boolean }>(
      `SELECT has_function_privilege('cf_app','data.page_evidence(jsonb,jsonb,boolean)','EXECUTE') AS ok`,
    )
    assert.equal(granted.rows[0]?.ok, false)
  })

  await suite.test('one remaining error text does not count as fixed', async () => {
    const fixed = async (before: string, after: string) => {
      const compare = await getAuditStats(
        t.app,
        actor,
        { workspaceId: a },
        AuditStatsQuery.parse({ part: 'compare', before, after }),
      )
      assert.ok(compare.part === 'compare')
      return compare.pages?.soft_404?.fixed ?? 0
    }
    assert.equal(await fixed(both, one), 1)
    assert.equal(await fixed(both, none), 2)
  })
})
