import { brandReport } from '@crawlfoundry/contracts/ai-tools-report'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkResult } from '@crawlfoundry/contracts/domain-check-result'

const domain = 'gartenwerk.example'
const day = '2026-12-20'
const page = (module: string, at: number, body: object, total: number | null = null, date = day) => ({
  module,
  page: at,
  day: date,
  total,
  body: { domain, date, ...body },
})
const info = {
  market: { market: 'DE', language: 'de', engine: 'google', location: 'national', device: 'desktop' },
  source: 'DataForSEO',
  delivery: 'purchase',
}
const report = (type: string, rows: object[], total = rows.length) => ({
  kind: 'linkReport',
  ...info,
  total,
  partial: total > rows.length,
  report: { type, rows },
})
const link = (n: number) => ({
  from: `https://blog${n}.example/a`,
  to: `https://${domain}/`,
  anchor: 'x',
  follow: true,
  first: null,
  lost: null,
})
const linkList = (numbers: number[], total: number) => ({
  kind: 'marketLinks',
  ...info,
  globalLinks: true,
  origin: 'snapshot',
  total,
  partial: true,
  links: numbers.map(link),
})
const answer = (engine: string, text: string | null = 'Gute Wahl.') => ({
  kind: 'liveAnswer',
  answer: { engine, answer: text, sources: [], searches: [], names: [] },
})
const check = (kind: 'links' | 'mentions' | 'brand' | 'prompt', asked = {}) => ({ kind, domain, asked })

await test('pages of a link check become one list with the size at the supplier', () => {
  const totals = page('linkTotals', 1, report('linkTotals', [{ links: 48200, domains: 1930 }]), 1)
  const row = (n: number) => ({ domain: `blog${n}.example`, links: 3 })
  const result = checkResult(check('links'), [
    // Out of order, and the list moved by one row between both pages.
    page('referrers', 2, report('referrers', [row(2), row(3)], 1930), 1930),
    page('referrers', 1, report('referrers', [row(1), row(2)], 1930), 1930, '2026-12-18'),
    totals,
  ])
  assert.ok(result?.kind === 'links')
  assert.deepEqual(
    result.data.referrers?.rows.map((r) => r.domain),
    ['blog1.example', 'blog2.example', 'blog3.example'],
  )
  assert.equal(result.data.referrers.total, 1930)
  assert.equal(result.data.date, '2026-12-18')
  // Not bought is not checked. An empty list means none.
  assert.equal(result.data.lost, undefined)
  const none = checkResult(check('links'), [
    totals,
    page('lostLinks', 1, { ...linkList([], 0), partial: false }, 0),
  ])
  assert.ok(none?.kind === 'links')
  assert.deepEqual(none.data.lost, { rows: [], total: 0 })
  const some = checkResult(check('links'), [totals, page('links', 1, linkList([1, 2], 48200), 48200)])
  assert.ok(some?.kind === 'links')
  assert.deepEqual([some.data.links?.rows.length, some.data.links?.total], [2, 48200])
  assert.equal(checkResult(check('links'), []), null)
  assert.equal(checkResult(check('links'), [{ ...totals, body: null }]), null)
})

await test('one missing engine leaves the answers of the others', () => {
  const asked = { question: 'Wo kaufe ich Stauden?', engines: ['chatgpt', 'gemini'] }
  const result = checkResult(check('prompt', asked), [
    page('promptAnswers', 1, answer('chatgpt')),
    page('promptAnswers', 2, answer('gemini', null)),
  ])
  assert.ok(result?.kind === 'prompt')
  assert.deepEqual(
    result.data.answers.map((a) => [a.engine, a.answer]),
    [
      ['chatgpt', 'Gute Wahl.'],
      ['gemini', null],
    ],
  )
  assert.deepEqual([result.data.question, result.data.brand], [asked.question, null])
  assert.equal(checkResult(check('prompt', asked), []), null)
})

await test('brand and stored answers keep what was asked and what is still open', () => {
  const questions = { known: 'Was?', facts: 'Wie viel?', tone: 'Gut?', advice: 'Wo?' }
  const asked = { brand: 'Gartenwerk', questions, facts: [], engines: ['chatgpt'], mood: true }
  const brand = checkResult(check('brand', asked), [page('brandTone', 1, answer('chatgpt'))])
  assert.ok(brand?.kind === 'brand')
  assert.equal(brand.data.answers.tone.length, 1)
  const missing = checkResult(check('brand', { ...asked, engines: ['chatgpt', 'gemini'] }), [
    page('brandTone', 1, answer('chatgpt')),
  ])
  assert.ok(missing?.kind === 'brand')
  const report = brandReport(missing.data)
  assert.deepEqual(report.engines, ['chatgpt', 'gemini'])
  assert.ok(report.matrix.every((row) => row.cells[1]?.answer === null))
  assert.deepEqual([brand.data.answers.known, brand.data.judgement, brand.data.mood], [[], null, null])
  const stored = { type: 'storedAnswers', total: 157, rows: [] }
  const mentions = checkResult(check('mentions', { topic: 'stauden' }), [
    page('storedAnswers', 1, { kind: 'storedAnswers', stored }, 157),
  ])
  assert.ok(mentions?.kind === 'mentions')
  assert.deepEqual([mentions.data.topic, mentions.data.report.total], ['stauden', 157])
})

await test('paid lists survive a missing summary without inventing totals', () => {
  const result = checkResult(check('links'), [page('links', 1, linkList([1, 2], 80), 80)])
  assert.ok(result?.kind === 'links')
  assert.equal(result.data.totals, undefined)
  assert.equal(result.data.links?.rows.length, 2)
})
