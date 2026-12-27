import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  ChangeConnection,
  ConnectionScope,
  CreateConnection,
  presetRights,
} from '@crawlfoundry/contracts/agent/connections'

await test('only an explicit selection covers future customers', () => {
  const sites = Array.from({ length: 1000 }, () => randomUUID())
  const base = { label: 'Program', rights: presetRights('view') }
  const valid = (scope: object) => ConnectionScope.safeParse({ ...base, ...scope }).success
  assert.ok(valid({ customerId: randomUUID(), sites }))
  assert.ok(valid({ selection: 'selected', sites }))
  assert.ok(valid({ selection: 'allCurrent' }))
  assert.ok(valid({ selection: 'allIncludingFuture' }))
  assert.ok(!valid({ sites }))
  assert.ok(!valid({ selection: 'selected' }))
  assert.ok(!valid({ selection: 'selected', sites: [sites[0], sites[0]] }))
  assert.ok(!valid({ selection: 'allIncludingFuture', sites }))
  assert.ok(!valid({ selection: 'allCurrent', customerId: randomUUID() }))
  assert.ok(!valid({ selection: 'selected', sites: [...sites, randomUUID()] }))
  assert.ok(
    !CreateConnection.safeParse({
      ...base,
      kind: 'api',
      lifetimeDays: null,
      requestId: randomUUID(),
      selection: 'selected',
    }).success,
  )
  assert.ok(!ChangeConnection.safeParse({ sites, removeSites: sites }).success)
})

await test('selection replacements and switches are unambiguous', () => {
  const sites = [randomUUID()]
  const customers = [randomUUID()]
  const accepts = (input: object) => ChangeConnection.safeParse(input).success
  assert.ok(accepts({ selection: 'selected', customers }))
  assert.ok(accepts({ selection: 'selected', sites, customers }))
  assert.ok(
    accepts({ selection: 'allIncludingFuture', excludedSites: sites, excludedCustomers: customers }),
  )
  assert.ok(accepts({ restoreSites: sites, restoreCustomers: customers }))
  assert.ok(!accepts({ selection: 'selected' }))
  assert.ok(!accepts({ selection: 'allIncludingFuture', customers }))
  assert.ok(!accepts({ selection: 'allCurrent', restoreSites: sites }))
  assert.ok(!accepts({ removeCustomers: customers, restoreCustomers: customers }))
  assert.ok(!accepts({ restoreSites: [...sites, ...sites] }))
  assert.ok(!accepts({ customers }))
})
