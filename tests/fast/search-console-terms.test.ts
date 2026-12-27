import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { searchConsole } from '@crawlfoundry/core/providers'

const domain = 'garten.example'
const target = 'sc-domain:' + domain
const now = Date.parse('2026-12-24T12:00:00Z')
const row = (date: string, query: string, clicks: number) => ({
  ...{ keys: [date, query], clicks, impressions: clicks * 10, position: 3 },
})
type Body = {
  startDate: string
  endDate: string
  startRow?: number
  dimensionFilterGroups: { filters: { dimension: string; operator: string; expression: string }[] }[]
}
function google(answer: (body: Body) => unknown[]) {
  const bodies: Body[] = []
  const client = searchConsole('synthetic-access', (item) => {
    if (item.url.endsWith('/sites'))
      return Promise.resolve(
        JSON.stringify({ siteEntry: [{ siteUrl: target, permissionLevel: 'siteOwner' }] }),
      )
    const body = JSON.parse(item.body ?? '{}') as Body
    bodies.push(body)
    return Promise.resolve(JSON.stringify({ rows: answer(body) }))
  })
  return { client, bodies }
}
const expression = (body: Body) =>
  body.dimensionFilterGroups[0]?.filters.find((filter) => filter.dimension === 'query')?.expression ?? ''

await test('daily clicks of chosen terms stay on the website, exact and within the delivered days', async () => {
  const through = '2026-12-23'
  const terms = ['c++ kurs (köln)', 'rosen']
  const { client, bodies } = google(() => [
    row('2026-12-20', 'rosen', 2),
    row('2026-12-20', 'c++ kurs (köln)', 1),
    row('2026-12-21', 'Rosen', 3),
  ])
  const found = await client.termDays(target, domain, { through, terms }, now)
  const from = shiftDay(through, -364)
  // 21 December is the last final day, two days before the end of the report.
  assert.deepEqual([found.from, found.to], [from, '2026-12-21'])
  assert.deepEqual(found.terms, [
    { term: 'c++ kurs (köln)', days: [[361, 1, 10]] },
    {
      term: 'rosen',
      days: [
        [361, 2, 20],
        [362, 3, 30],
      ],
    },
  ])
  assert.equal(bodies.length, 1)
  const [body] = bodies
  assert.ok(body)
  assert.deepEqual([body.startDate, body.endDate], [from, '2026-12-21'])
  assert.equal(body.dimensionFilterGroups[0]?.filters[0]?.dimension, 'page')
  const pattern = new RegExp(expression(body))
  assert.ok(terms.every((term) => pattern.test(term)))
  assert.ok(!pattern.test('rosen schneiden') && !pattern.test('ccc kurs köln'))
})

await test('many terms are split into short filters and full answers are continued', async () => {
  const terms = Array.from({ length: 100 }, (_, i) => `${'gartenschere '.repeat(4)}${i}`)
  const { client, bodies } = google((body) =>
    body.startRow
      ? []
      : Array.from({ length: 5000 }, (_, i) =>
          row(shiftDay('2025-12-24', i % 300), terms[Math.floor(i / 300)] ?? '', 1),
        ),
  )
  const found = await client.termDays(target, domain, { through: '2026-12-20', terms }, now)
  const filters = new Set(bodies.map(expression))
  assert.ok(filters.size > 1 && [...filters].every((text) => text.length < 4096))
  assert.equal(bodies.length, filters.size * 2)
  assert.equal(found.terms[0]?.days.length, 300)
  // An answer that never ends is no reading.
  const endless = google(() => Array.from({ length: 5000 }, () => row('2026-01-01', 'rosen', 1)))
  const input = { through: '2026-12-20', terms: ['rosen'] }
  await assert.rejects(endless.client.termDays(target, domain, input, now), { issue: 'invalid' })
  assert.equal(endless.bodies.length, 1)
  await assert.rejects(client.termDays(target, 'other.example', input, now), { issue: 'mismatch' })
})
