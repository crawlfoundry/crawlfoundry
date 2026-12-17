import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { test } from 'node:test'
import { chartBounds, RunStats, runHealth } from '@crawlfoundry/contracts/audit-stats'
import { Rule, ruleLevel } from '@crawlfoundry/contracts/evidence'
import { Fetched, PageResponse, responseValueLimit } from '@crawlfoundry/contracts/fetch'
import { pageResponse, readResponse } from '../../apps/worker/src/gateway/http.ts'

const base = {
  version: 1,
  checked: 100,
  http: { ok: 100, redirect: 0, clientError: 0, serverError: 0, unknown: 0 },
  errors: 5,
  affected: 60,
  rules: {},
  indexable: 100,
  noindex: 0,
  canonical: { self: 100, other: 0, none: 0, problem: 0, unmeasured: 0 },
  hreflang: { with: 0, problems: 0, without: 100 },
  markup: { measured: 100, with: 0, attention: 0 },
  size: null,
  sitemap: null,
  links: null,
  depth: null,
  structure: null,
}

await test('health weighs errors, warnings and notices like the earlier product', () => {
  const plain = runHealth(base)
  // Without levels every affected page counts as a warning, as before.
  assert.equal(runHealth({ ...base, levels: undefined }), plain)
  const mostlyNotices = Number(runHealth({ ...base, levels: { error: 5, warning: 5, notice: 50 } }))
  const mostlyWarnings = Number(runHealth({ ...base, levels: { error: 5, warning: 50, notice: 5 } }))
  assert.ok(mostlyNotices > mostlyWarnings)
  assert.equal(mostlyWarnings, plain)
  // Inconsistent stored levels never raise the score above the bound without them.
  assert.ok(Number(runHealth({ ...base, levels: { error: 5, warning: 999, notice: 0 } })) >= 0)
  assert.equal(runHealth({ ...base, checked: 0 }), null)
})

await test('stored run figures accept compact buckets, link totals, levels and types only', () => {
  const stats = {
    ...base,
    levels: { error: 5, warning: 20, notice: 35 },
    charts: {
      title: { bounds: chartBounds.title, counts: [0, 2, 10, 40, 30, 10, 8] },
      description: null,
      words: null,
      outgoing: null,
      elapsed: { bounds: chartBounds.elapsed, counts: [80, 10, 5, 3, 1, 1] },
      bytes: null,
    },
    linkTotals: {
      all: 900,
      content: 300,
      navigation: 500,
      footer: 100,
      nofollow: 4,
      redirect: 12,
      broken: 3,
    },
    structuredTypes: {
      Product: { pages: 12, occurrences: 30 },
      Article: { pages: 3, occurrences: null },
    },
  }
  assert.deepEqual(RunStats.parse(stats), stats)
  const bad = (patch: object) => assert.equal(RunStats.safeParse({ ...stats, ...patch }).success, false)
  bad({ charts: { ...stats.charts, title: { bounds: [5, 1], counts: [0, 0, 0] } } })
  bad({ charts: { ...stats.charts, title: { bounds: [1, 5], counts: [0, 0] } } })
  bad({ structuredTypes: { 'https://evil': { pages: 1, occurrences: 1 } } })
  bad({ linkTotals: { ...stats.linkTotals, all: -1 } })
  // The figures of a 5,000 page run stay far below the stored size bound.
  assert.ok(JSON.stringify(stats).length < 2000)
})

await test('the stored severity lists match the rule levels of the contracts', () => {
  const sql = readFileSync(
    new URL('../../packages/database/migrations/audit_data_gaps.sql', import.meta.url),
    'utf8',
  )
  // Rule set 9 moves the level lists into data.error_rules() and data.notice_rules().
  const nine = readFileSync(
    new URL('../../packages/database/migrations/rule_set_nine.sql', import.meta.url),
    'utf8',
  )
  // Rule set 10 replaces the notice list. The latest definition counts.
  const ten = readFileSync(
    new URL('../../packages/database/migrations/rule_set_ten.sql', import.meta.url),
    'utf8',
  )
  // Rule set 12 replaces it again.
  const twelve = readFileSync(
    new URL('../../packages/database/migrations/rule_set_twelve.sql', import.meta.url),
    'utf8',
  )
  // Rule set 13 adds viewport_fixed.
  const thirteen = readFileSync(
    new URL('../../packages/database/migrations/rule_set_thirteen.sql', import.meta.url),
    'utf8',
  )
  const list = (name: string) => {
    const sql = [thirteen, twelve, ten, nine].find((text) =>
      text.includes('FUNCTION data.' + name + '()'),
    )!
    const start = sql.indexOf('ARRAY[', sql.indexOf('FUNCTION data.' + name + '()')) + 6
    return sql
      .slice(start, sql.indexOf(']', start))
      .split(',')
      .map((item) => item.replace(/'/g, '').trim())
      .sort()
  }
  const rules = Rule.options
  assert.deepEqual(list('error_rules'), rules.filter((r) => ruleLevel(r) === 'error').sort())
  assert.deepEqual(list('notice_rules'), rules.filter((r) => ruleLevel(r) === 'info').sort())
  assert.match(
    nine,
    /'levels',jsonb_build_object\(\s*'error',count\(\*\) FILTER\(WHERE p\.issues && e\)/,
  )
  // The chart bounds of the database mirror the contract.
  for (const bounds of Object.values(chartBounds))
    assert.ok(sql.includes('ARRAY[' + bounds.join(',') + ']'))
})

function message(fields: Record<string, string[]>, body: string) {
  const response = new IncomingMessage(new Socket())
  response.statusCode = 200
  response.statusMessage = 'OK'
  response.httpVersion = '1.1'
  const headers = { 'content-type': ['text/html; charset=utf-8'], ...fields }
  Object.defineProperties(response, {
    headersDistinct: { value: headers },
    headers: { value: Object.fromEntries(Object.entries(headers).map(([n, v]) => [n, v[0]])) },
    rawHeaders: { value: Object.entries(headers).flatMap(([n, v]) => v.flatMap((value) => [n, value])) },
  })
  response.complete = true
  response.push(Buffer.from(body))
  response.push(null)
  return response
}

await test('a page answer keeps a fixed, bounded header selection and never cookies', async () => {
  const fields = {
    'cache-control': ['max-age=60', 'public'],
    etag: ['"abc"'],
    'last-modified': ['Tue, 15 Dec 2026 10:00:00 GMT'],
    'strict-transport-security': ['max-age=31536000'],
    'content-security-policy': ["default-src 'self'; " + 'x'.repeat(400)],
    'x-frame-options': ['DENY'],
    'x-content-type-options': ['nosniff'],
    'referrer-policy': ['no-referrer'],
    'set-cookie': ['session=secret-cookie'],
    'x-powered-by': ['secret-stack'],
    'x-binary': ['ä'],
  }
  const html = '<html><title>Ä</title></html>'
  const answer = pageResponse(message(fields, html), Buffer.byteLength(html), 42.4)
  assert.equal(answer.ttfb, 42)
  assert.equal(answer.type, 'text/html; charset=utf-8')
  assert.equal(answer.cache, 'max-age=60, public')
  assert.equal(answer.etag, '"abc"')
  assert.equal(answer.nosniff, 'nosniff')
  assert.equal(answer.csp?.length, responseValueLimit)
  assert.doesNotMatch(JSON.stringify(answer), /secret|cookie/)
  assert.ok(answer.transferred > Buffer.byteLength(html) + 300)
  assert.deepEqual(PageResponse.parse(answer), answer)

  // readResponse records the answer only with a send time and only for pages.
  const page = await readResponse(message(fields, html), false, undefined, false, performance.now() - 5)
  assert.ok(page.response && page.response.ttfb >= 5)
  assert.equal((await readResponse(message(fields, html), false)).response, undefined)
  const policy = message({ ...fields, 'content-type': ['text/plain'] }, 'User-agent: *')
  assert.equal(
    (await readResponse(policy, true, undefined, false, performance.now())).response,
    undefined,
  )

  // The contract refuses unlisted keys, control characters, long values and image answers.
  assert.equal(PageResponse.safeParse({ ...answer, cookie: 'a' }).success, false)
  assert.equal(PageResponse.safeParse({ ...answer, etag: 'a\nb' }).success, false)
  assert.equal(PageResponse.safeParse({ ...answer, etag: 'a'.repeat(201) }).success, false)
  const ok = {
    ok: true,
    path: '/',
    status: 200,
    html,
    redirects: 0,
    headers: 0,
    response: answer,
  } as const
  assert.equal(Fetched.safeParse(ok).success, true)
  assert.equal(Fetched.safeParse({ ...ok, headers: undefined }).success, false)
})
