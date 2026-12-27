import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LinkScope, scopesFor } from '@crawlfoundry/contracts/documents'

await test('link target scopes remain available alongside the market filter schema', () => {
  const scopes: LinkScope[] = scopesFor('/')
  assert.deepEqual(scopes, ['directory', 'page'])
  assert.equal(LinkScope.parse('one_per_domain'), 'one_per_domain')
})
