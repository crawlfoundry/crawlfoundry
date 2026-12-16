import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { LinkInsight, PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { auditIdeas, auditMatches, auditPaths } from '../../apps/web/src/keyword-research-audit.ts'
import { exactQuery, filters, isQuestion } from '../../apps/web/src/keyword-research-data.ts'

function page(path: string, title: string, noindex = false) {
  return PageInsight.parse({
    urlId: randomUUID(),
    path,
    status: null,
    incoming: 1,
    outgoing: 1,
    issues: [],
    graph: null,
    facts: {
      titles: 1,
      title,
      headings: 1,
      descriptions: 0,
      description: null,
      language: true,
      missingAlt: 0,
      noindex,
      canonicals: 0,
    },
  })
}
const home = page('/', 'Gärtnerei')
const guide = page('/schnitt/', 'Wann Rosen schneiden? | Gärtnerei')
const hidden = page('/intern/', 'Nicht anzeigen', true)
function link(anchor: string, target = guide, source = home) {
  return LinkInsight.parse({
    source: { urlId: source.urlId, path: source.path },
    target: { urlId: target.urlId, path: target.path },
    placement: 'content',
    status: null,
    anchor,
    flags: 0,
    requested: null,
    count: 1,
  })
}
const pages = [home, guide, hidden]
const links = [
  link('Anleitung zum Rückschnitt'),
  link('ANLEITUNG zum Rückschnitt'),
  link('Mehr erfahren'),
  link('Geheim', hidden),
  link('Falsche Seite', guide, page('/', 'Fremd')),
  link('Wann Rosen schneiden?'),
]

await test('audit research preserves exact wording, landing page, title and anchor evidence without estimating demand', () => {
  const rows = auditIdeas(pages, links)
  assert.deepEqual(
    rows.map((item) => item.phrase),
    ['Gärtnerei', 'Wann Rosen schneiden?', 'Anleitung zum Rückschnitt'],
  )
  assert.equal(rows.filter(isQuestion).length, 1)
  assert.equal(rows.filter(filters.krAuditTitle).length, 2)
  assert.equal(rows.filter(filters.krAuditLink).length, 2)
  assert.equal(rows[1]?.audit[0]?.text, guide.facts?.title)
  assert.equal(rows[2]?.audit.length, 1)
  assert.equal(rows[2]?.audit[0]?.from, '/')
  assert.equal(rows[2]?.topic, '/schnitt/')
  assert.ok(
    rows.every(
      (item) => item.volume === undefined && item.position === undefined && item.query === undefined,
    ),
  )
  assert.deepEqual(auditIdeas(pages, links, guide.urlId), rows.slice(1))
  assert.deepEqual(auditIdeas(pages, links, randomUUID()), [])
})
await test('related audit terms share an observed target and exact matching never expands the input', () => {
  const rows = auditIdeas(pages, links)
  const related = auditMatches(rows, 'schneiden ROSEN', true)
  assert.deepEqual(
    related.map((item) => item.phrase),
    ['Wann Rosen schneiden?', 'Anleitung zum Rückschnitt'],
  )
  assert.deepEqual(related[1]?.shared, { via: 'Wann Rosen schneiden?', page: '/schnitt/', count: 1 })
  assert.deepEqual(auditMatches(rows, 'Rosen', false), [])
  assert.deepEqual(auditPaths(rows, 'Wann Rosen schneiden? | Gärtnerei'), ['/schnitt/'])
  assert.deepEqual(auditPaths(rows, 'Rosen'), ['/schnitt/'])
  assert.deepEqual(auditPaths(rows, 'Geheim'), [])
  assert.deepEqual(auditMatches(rows, 'Fremd', true), [])
  assert.deepEqual(auditMatches(rows, '  WANN  Rosen schneiden? ', false), [rows[1]])
})
await test('one-time checks preserve measured zeroes and avoid conflating distinct Console queries', () => {
  const first = { name: 'Rosen', clicks: 0, impressions: 41, position: 11, previous: null }
  const second = { ...first, name: 'rosen', clicks: 4 }
  assert.equal(exactQuery([first], 'ROSEN')?.clicks, 0)
  assert.equal(exactQuery([first, second], 'ROSEN'), undefined)
  assert.equal(exactQuery([first, second], 'rosen'), second)
  assert.equal(exactQuery([first], 'Ros'), undefined)
})
