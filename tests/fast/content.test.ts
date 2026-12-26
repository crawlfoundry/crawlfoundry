import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Finding, ruleVersion } from '@crawlfoundry/contracts/evidence'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import {
  assessPage,
  assessText,
  comparableClicks,
  searchPages,
} from '@crawlfoundry/contracts/content-signals'

await test('technical coverage reflects measured HTML only and keeps the first correction stable', () => {
  const title = Finding.parse({
    urlId: randomUUID(),
    path: '/garten/',
    status: null,
    from: null,
    placement: null,
    count: 0,
    excerpt: null,
    severity: 'error',
    rule: 'title_missing',
  })
  const description = Finding.parse({ ...title, severity: 'warning', rule: 'description_missing' })
  const rows = [description, title]
  const rating = assessPage(rows, 2)
  assert.equal(rating.ordered[0]?.rule, 'title_missing')
  assert.equal(rows[0]?.rule, 'description_missing')
  assert.equal(rating.passed, 5)
  assert.equal(assessPage([], 2).passed, 7)
  assert.equal(assessPage([], null).passed, null)
  const jsonld = Finding.parse({ ...description, rule: 'jsonld_malformed' })
  assert.equal(assessPage([jsonld], 3).passed, 7)
  assert.equal(assessPage([...rows, jsonld], 3).passed, 5)
  assert.equal(assessPage([], 4).passed, 7)
  assert.equal(assessPage([jsonld], 4).passed, 7)
  assert.equal(assessPage([...rows, jsonld], 4).passed, 5)
  assert.equal(assessPage([{ ...title, rule: 'http_error', status: 404 }], 4).passed, null)
  // Later rule sets check the seven HTML checks alike. Notices such as a missing
  // self-referencing canonical do not count against them, an unknown set has no score.
  const canonical = Finding.parse({ ...description, rule: 'canonical_missing' })
  assert.equal(assessPage([], 5).passed, 7)
  assert.equal(assessPage(rows, ruleVersion).passed, 5)
  assert.equal(assessPage([...rows, canonical], ruleVersion).passed, 5)
  assert.equal(assessPage([{ ...description, rule: 'canonical_multiple' }], ruleVersion).passed, 6)
  assert.equal(assessPage([], ruleVersion + 1).passed, null)
  assert.equal(assessPage([{ ...title, rule: 'http_error', status: 404 }], 2).passed, null)
})

await test('only unambiguous Search Console pages on the same host have a click count', () => {
  const values = { clicks: 0, impressions: 4, position: 9 }
  const current = { period: { from: '2026-03-01', to: '2026-03-28' }, values, days: [] }
  const previous = { ...current, period: { from: '2026-02-01', to: '2026-02-28' } }
  const page = [
    'https://garten.example/a/',
    'https://shop.garten.example/a/',
    'https://garten.example/a/?q=test',
    '/b/',
    'http://garten.example/c/',
    'https://garten.example/c/',
    'https://elsewhere.example/d/',
  ].map((name) => ({ ...values, name, previous: { ...values, clicks: 5 } }))
  const report = GoogleReport.parse({
    kind: 'search',
    current,
    previous,
    groups: { page },
    partial: true,
  })
  const matches = searchPages(report, 'garten.example')
  assert.equal(matches.get('/a/')?.clicks, 0)
  assert.equal(matches.get('/b/')?.previous?.clicks, 5)
  assert.equal(matches.get('/c/'), null)
  assert.equal(matches.get('/d/'), undefined)
  assert.equal(matches.get('/a'), undefined)
  assert.ok(comparableClicks(report))
  assert.equal(comparableClicks({ ...report, previous: null }), false)
  assert.equal(comparableClicks({ ...report, previous: current }), false)
  assert.equal(
    comparableClicks({
      ...report,
      previous: { ...previous, period: { from: '2026-02-02', to: '2026-02-28' } },
    }),
    false,
  )
})

await test('quick assessment excludes missing evidence and ignores keyword repetition', () => {
  const short = assessText('Kleine Gärten.', '', '', 'de')
  assert.equal(short.total, 0)
  const topic = assessText('Kleine Gärten. Kleine Gärten.', 'Kleine Gärten', 'kleine gärten', 'de')
  assert.equal(topic.passed, 2)
  assert.equal(topic.total, 2)
  const noSubstring = assessText('Gardeners grow fruit.', 'Gardeners', 'garden', 'en')
  assert.equal(noSubstring.passed, 0)
  const long = assessText('word '.repeat(401), '', '', 'en')
  assert.equal(long.total, 3)
  assert.equal(long.passed, 0)
  const structured = assessText(
    '## Garden\n' + ('Fruit grows here. '.repeat(20) + '\n\n').repeat(8) + '[Guide](/guide/)',
    '',
    '',
    'en',
  )
  assert.equal(structured.total, 4)
  assert.equal(structured.passed, 4)
  const unnamed = assessText('[](/guide/)', '', '', 'en')
  assert.equal(unnamed.passed, 0)
  assert.equal(unnamed.total, 1)
})
