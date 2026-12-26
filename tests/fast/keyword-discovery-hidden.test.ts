import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditCandidates } from '@crawlfoundry/contracts/keyword-discovery'
import { candidateQuery, filterOf } from '../../apps/web/src/keyword-discovery-view.ts'

await test('hiding every match sends the filter without order and page', () => {
  const query = candidateQuery({ kwShow: 'easy', kwText: 'gratis', kwAsc: '1', page: 3 })
  assert.equal(query.hidden, undefined)
  const filter = filterOf(query)
  assert.deepEqual(filter, { tab: 'easy', include: ['gratis'] })
  EditCandidates.parse({ filter, hidden: true })

  // The hidden rows are a filter of their own, among all rows of the research.
  const hidden = filterOf(candidateQuery({ kwShow: 'hidden' }))
  assert.deepEqual(hidden, { tab: 'all', hidden: true })
  EditCandidates.parse({ filter: hidden, hidden: false })
})
