import assert from 'node:assert/strict'
import dns, { lookup } from 'node:dns/promises'
import https, { request } from 'node:https'
import { test } from 'node:test'
import { liveSupplier } from '../live-supplier.ts'

await test('the supplier leaves named HTTPS and DNS imports intact for the next suite', async (t) => {
  const before = { request, lookup }
  await t.test('install the supplier', (child) => {
    liveSupplier(child, () => assert.fail('Unexpected request'))
    assert.notEqual(https.request, before.request)
    assert.notEqual(lookup, before.lookup)
  })
  assert.equal(https.request, before.request)
  assert.equal(request, before.request)
  assert.equal(dns.lookup, before.lookup)
  assert.equal(lookup, before.lookup)
})
