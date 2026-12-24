import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { OrganizationChange, OrganizationResult } from '@crawlfoundry/contracts/organization'

// Clients of an organization, added as the person signed in on this page.
export async function addClient(page: Page, origin: string, org: string, name: string, sites: string[]) {
  async function change(command: Record<string, string>) {
    const data = Dashboard.parse(await (await page.request.get(origin + '/api/v1/dashboard')).json())
    const current = data.directory?.organizations.find((row) => row.organizationId === org)
    assert.ok(current)
    const result = await page.request.post(origin + '/api/v1/organizations/' + org + '/change', {
      headers: {
        origin,
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': current.accessRevision,
      },
      data: { revision: current.revision, change: OrganizationChange.parse(command) },
    })
    assert.equal(result.status(), 200)
    return OrganizationResult.parse(await result.json())
  }
  const { customerId } = await change({ action: 'addCustomer', name })
  assert.ok(customerId)
  for (const workspaceId of sites) await change({ action: 'assign', workspaceId, customerId })
  return customerId
}
