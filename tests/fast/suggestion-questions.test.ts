import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SuggestionQuery } from '@crawlfoundry/contracts/keywords'
import { questionQueries } from '@crawlfoundry/core'

const base: SuggestionQuery = {
  phrase: 'Rosen schneiden',
  language: 'de',
  market: 'DE',
  vertical: 'web',
}

await test('German and English question words are bounded to six extra lookups', () => {
  const de = questionQueries(base)
  assert.deepEqual(
    de.map((query) => query.phrase),
    ['wie', 'was', 'warum', 'welche', 'wann', 'wo'].map((word) => word + ' Rosen schneiden'),
  )
  assert.ok(
    de.every((query) => query.market === 'DE' && query.language === 'de' && query.vertical === 'web'),
  )
  const en = questionQueries({ ...base, language: 'en', phrase: 'prune roses' })
  assert.deepEqual(
    en.map((query) => query.phrase),
    ['how', 'what', 'why', 'which', 'when', 'where'].map((word) => word + ' prune roses'),
  )
})

await test('a phrase that already asks is sent once and long phrases are never truncated', () => {
  for (const phrase of ['Wie Rosen schneiden', 'can roses grow', 'wer schneidet Rosen'])
    assert.deepEqual(questionQueries({ ...base, phrase }), [{ ...base, phrase }])
  // A variant that exceeds the phrase limit is skipped, not shortened.
  assert.deepEqual(
    questionQueries({ ...base, phrase: 'x'.repeat(175) }).map((query) => query.phrase.split(' ')[0]),
    ['wie', 'was', 'wann', 'wo'],
  )
})
