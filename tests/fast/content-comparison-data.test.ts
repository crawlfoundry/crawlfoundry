import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ComparisonPart } from '@crawlfoundry/contracts/content-comparison'
import {
  count,
  draftText,
  gapsOf,
  lostParts,
  names,
  outline,
  ownAddress,
  placed,
  ranked,
  sameEntries,
  sourceRows,
  standing,
  suggested,
  thin,
} from '../../apps/web/src/content-comparison-data.ts'
import { resultOf } from '../browser/content-comparison-fixture.ts'

const domain = 'werkstatt-sued.example'

await test('a page nobody could read is no page without an answer', () => {
  const result = resultOf(domain, { results: 3, unread: 1, assistants: [] })
  const [topic] = result.topics
  assert.ok(topic)
  assert.equal(count(topic, placed(result)).read, 2)
  assert.ok(ranked(result, domain).every((row) => row.read === 2 && row.answered <= row.read))
  const lost = sourceRows(result, domain).find(({ host }) => host === 'kfz-meister.example')
  assert.equal(lost?.read, false)
})

await test('without Google and with one assistant at most nothing was compared', () => {
  const shape = (state: 'ready' | 'empty' | 'failed' | 'open', assistants: ('openai' | 'gemini')[]) =>
    thin(resultOf(domain, { results: 0, google: { state, unknown: [] }, assistants }))
  assert.deepEqual(
    [shape('failed', ['openai']), shape('open', []), shape('failed', [])],
    [true, true, true],
  )
  // Google without results is an answer, and two assistants can be compared.
  assert.deepEqual([shape('empty', []), shape('failed', ['openai', 'gemini'])], [false, false])
})

await test('a question counts the pages an assistant links to apart from Google', () => {
  const result = resultOf(domain, {
    results: 0,
    unread: 0,
    cited: 2,
    google: { state: 'failed', unknown: [] },
    assistants: ['openai'],
  })
  assert.ok(ranked(result, domain).every((row) => row.google.read === 0 && row.cited.read === 2))
  const rows = sourceRows(result, domain).filter((row) => !row.own)
  assert.ok(rows.length > 0)
  assert.ok(rows.every((row) => row.place === null && row.placeState === 'unknown'))
})

await test('only what was lost is offered again', () => {
  const part = { operationId: randomUUID(), provider: null, reason: null }
  const parts = ComparisonPart.array().parse([
    { ...part, kind: 'serp', state: 'failed', reason: 'no_results' },
    { ...part, kind: 'answer', provider: 'google_ai_overview', state: 'failed' },
    { ...part, kind: 'answer', provider: 'openai', state: 'failed', reason: 'provider_balance' },
    { ...part, kind: 'answer', provider: 'gemini', state: 'ready' },
    { ...part, kind: 'text', state: 'skipped' },
  ])
  assert.deepEqual(
    lostParts(parts).map(({ provider }) => provider),
    ['openai'],
  )
})

await test('only a page read as a whole can lack an answer', () => {
  const { open, mentioned, answered, unread } = standing(resultOf(domain))
  assert.deepEqual([open.length, mentioned.length, answered.length, unread.length], [2, 1, 2, 0])
  const none = standing(resultOf(domain, { own: 'no_match' }))
  assert.deepEqual([none.open.length, none.unread.length], [0, 5])
})

await test('an assistant names the website only where its answer shows it', () => {
  const result = resultOf(domain)
  const named = result.answers.filter((answer) => names(answer, result, domain))
  assert.deepEqual(
    named.map(({ provider }) => provider),
    ['gemini'],
  )
})

await test('a draft keeps every open detail marked until somebody fills it', () => {
  const [draft] = resultOf(domain).drafts
  assert.ok(draft)
  assert.equal(gapsOf(draft, {}).length, 1)
  assert.match(draftText(draft, { q1: '  ' }), /\[Was kostet eine Inspektion\?\]/)
  assert.match(draftText(draft, { q1: ' 189 Euro ' }), /bei uns 189 Euro\. Wir prüfen/)
  assert.equal(gapsOf(draft, { q1: '189 Euro' }).length, 0)
  assert.equal(outline([{ question: 'Wie lange?' }], 'Deine Antwort'), 'Wie lange?\n\n[Deine Antwort]')
  assert.ok(sameEntries({ q1: 'a ' }, { q1: 'a', q2: '' }))
})

await test('an address belongs to the website or is none', () => {
  const page = `https://${domain}/inspektion/`
  for (const typed of ['/inspektion/', 'inspektion/', domain + '/inspektion/', page])
    assert.equal(ownAddress(typed, domain), page)
  assert.equal(ownAddress('https://fremd.example/inspektion/', domain), null)
  assert.equal(ownAddress(`https://${domain}.fremd.example/`, domain), null)
  assert.equal(ownAddress('  ', domain), undefined)
})

await test('Google comes first and never more than three are chosen in advance', () => {
  assert.deepEqual(suggested(['google_ai_overview']), ['google_ai_overview'])
  assert.deepEqual(suggested(['google_ai_overview', 'perplexity', 'gemini', 'openai']), [
    ...['google_ai_overview', 'openai', 'gemini'],
  ])
})
