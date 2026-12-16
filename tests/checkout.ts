import assert from 'node:assert/strict'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { CheckoutBook, CheckoutResult } from '@crawlfoundry/contracts/checkout'
import type { Local } from '../tools/local.ts'
import { login } from './client.ts'
import { ok } from './features.ts'

export async function account(site: Local, profile = 'owner') {
  const cookie = await login(site, profile)
  const root = site.origin + '/api/v1/'
  const dashboard = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
  const org = site.fixture.org
  const card = dashboard.directory?.organizations.find((row) => row.organizationId === org)
  assert.ok(card)
  function call(path: string, body?: unknown, team = org, stamp = card?.accessRevision ?? '') {
    return fetch(root + 'organizations/' + team + '/' + path, {
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': dashboard.identity.session,
        'X-Crawl-Access': stamp,
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
  }
  const book = async () => CheckoutBook.parse(await ok(await call('checkouts/1')))
  const submit = async (cmd: unknown) => CheckoutResult.parse(await ok(await call('checkouts', cmd)))
  const action = async (id: string, name: string, netCents?: number) => {
    const item = (await book()).items.find((row) => row.id === id)
    assert.ok(item)
    await submit({ action: name, id, confirmed: true, version: item.version, netCents })
    const result = await book()
    assert.equal(result.reconciliation.matched, true)
    return result
  }
  return { call, book, submit, action }
}
