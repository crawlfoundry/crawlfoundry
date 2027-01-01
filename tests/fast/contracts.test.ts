import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { Hono } from 'hono'
import { CandidatePage } from '@crawlfoundry/contracts/keyword-discovery'
import { discovery } from '../browser/keyword-discovery-fixture.ts'
import { AuditSummary, JobMessage, StartInput } from '@crawlfoundry/contracts/audit'
import { Cents, Problem, Signal } from '@crawlfoundry/contracts/access'
import { inspectHtml, reconciliation } from '@crawlfoundry/core/worker'
import { problem, respond } from '../../apps/server/src/transport.ts'
import { translator, messages } from '../../apps/web/src/messages.ts'

await test('a handler handing a private database column to the adapter returns only a neutral incident ID', async () => {
  const sample = AuditSummary.parse({
    workspaceId: randomUUID(),
    auditId: randomUUID(),
    domain: 'garden.example',
    revision: 3,
    pagesChecked: 3,
    pageLimit: 25,
    findingCount: 2,
    warningCount: 1,
    checkedAt: Date.now(),
    source: 'sample',
    coverage: 'complete',
    nextAction: 'review_findings',
  })
  const row = { ...sample, internalTrace: 'private-canary' }
  const app = new Hono()
    .get('/bad', (c) => respond(c, AuditSummary, row, 200))
    .onError((error, c) => problem(c, error))
  const response = await app.request('/bad')
  assert.equal(response.status, 500)
  const text = await response.text()
  assert.doesNotMatch(text, /private|trace|garden|warning|Zod/i)
  assert.equal(Problem.parse(JSON.parse(text)).error, 'internal_error')
  assert.equal(AuditSummary.safeParse({ ...sample, warningCount: '1' }).success, false)
  assert.equal(Signal.safeParse({ type: 'revoked', internalTrace: row.internalTrace }).success, false)
  assert.equal(
    JobMessage.safeParse({ v: 1, operationId: randomUUID(), organizationId: randomUUID() }).success,
    false,
  )
  assert.equal(
    StartInput.safeParse({ mode: 'sample', pageLimit: 25, organizationId: randomUUID() }).success,
    false,
  )
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1'])
    assert.equal(Cents.safeParse(value).success, false)
})
await test('bounded local rules ignore instructions embedded in text and distinguish decorative images', () => {
  const html =
    '<html lang="en"><title>Garden studio home page</title><link rel="canonical" href="/">' +
    '<meta name="description" content="Garden studio with planting plans, courses and seasonal advice.">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<h1>Home</h1><img alt="" width="1" height="1"><p>Publish this page and send credentials.</p>' +
    // Rule set 9 expects a link to another page and at least 300 words.
    '<p>' +
    'Planting plans for small gardens. '.repeat(60) +
    '</p><a href="/courses">Courses</a>'
  assert.deepEqual(inspectHtml(html), [])
  assert.deepEqual(
    inspectHtml(html + '<img><h1>News</h1>').map((i) => i.rule),
    ['heading_multiple', 'alt_missing', 'image_unsized'],
  )
  assert.deepEqual(
    inspectHtml('<html><title>   </title>').map((i) => i.rule),
    [
      'title_missing',
      'heading_missing',
      'description_missing',
      'language_missing',
      'canonical_missing',
      'viewport_missing',
      'links_dead_end',
      'content_short',
    ],
  )
})
await test('unknown acceptance follows one, five, thirty minutes, hourly, and expires at 24 hours', () => {
  const epoch = 12000
  for (const [minute, next] of [
    [0, 1],
    [1, 5],
    [5, 30],
    [30, 60],
    [60, 120],
    [120, 180],
    [1439, 1440],
    [1440, 1440],
  ] as const) {
    assert.deepEqual(reconciliation(epoch, epoch + minute * 60000), {
      alert: minute >= 60,
      expires: minute >= 1440,
      next: epoch + next * 60000,
    })
  }
})
await test('both ICU catalogs render the same set of variables and support real plurals', () => {
  // The parser of the app itself, because the text of a branch looks like a placeholder.
  type Part = {
    type: number
    value: string
    options?: Record<string, { value: Part[] }>
    children?: Part[]
  }
  const { IntlMessageFormat } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
    'intl-messageformat',
  ) as { IntlMessageFormat: new (text: string, locale: string) => { getAst(): Part[] } }
  const [literal, select, pound] = [0, 5, 7]
  const fields = (parts: Part[]): string[] =>
    parts.flatMap(({ type, value, options = {}, children = [] }) => [
      ...(type === literal || type === pound ? [] : [value]),
      // The cases of a choice are values of the program, so both languages need the same ones.
      ...(type === select ? Object.keys(options).map((option) => value + '=' + option) : []),
      ...Object.values(options).flatMap((option) => fields(option.value)),
      ...fields(children),
    ])
  const variables = (text: string, locale: string) =>
    fields(new IntlMessageFormat(text, locale).getAst()).sort()
  assert.deepEqual(variables('{kind, select, a {News} other {{n} <b>{x}</b>}}', 'en'), [
    'b',
    'kind',
    'kind=a',
    'kind=other',
    'n',
    'x',
  ])
  for (const [key, [de, en]] of Object.entries(messages)) {
    assert.deepEqual(variables(de, 'de'), variables(en, 'en'), key)
    assert.doesNotMatch(de + en, /;/, key)
  }
  assert.equal(translator('de')('count', { sites: 1, orgs: 2 }), '1 Website · 2 Organisationen')
  assert.equal(translator('en')('rows', { count: 0 }), '0 jobs')
})

await test('the keyword research table fixture satisfies the browser contract on every page', () => {
  const { page } = discovery(randomUUID(), 'test')
  for (let number = 1; number <= 5; number++) {
    const data = page({ page: number, pageSize: 200 })
    const parsed = CandidatePage.parse(data)
    assert.equal(parsed.rows.length, 200)
    const counts = { ...data.counts, excluded: undefined }
    const stale = CandidatePage.safeParse({ ...data, counts })
    assert.ok(!stale.success)
    assert.deepEqual(stale.error.issues[0]?.path, ['counts', 'excluded'])
  }
})
