import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrgView, type OrganizationChange } from '@crawlfoundry/contracts/organization'
import { addWebsite, type SiteDraft } from '../../apps/web/src/new-site-steps.ts'

// An organization that answers like the server: every command needs the revision
// of the last read, and a chosen command can fail before or after it took effect.
function studio(clients: string[] = []) {
  const state = {
    revision: 0,
    customers: clients.map((name) => ({ id: randomUUID(), name })),
    sites: [] as { workspaceId: string; domain: string; customerId: string | null }[],
  }
  const log: string[] = []
  let broken: { action: string; done: boolean; reads?: boolean } | undefined
  let offline = false
  const view = () => {
    if (offline) return Promise.reject(new Error('offline'))
    return Promise.resolve(
      OrgView.parse({
        organization: {
          organizationId: '019ff000-0000-7000-8000-000000000001',
          name: 'Studio',
          accessRevision: 'a'.repeat(64),
          revision: state.revision,
          role: 'owner',
          scope: 'all',
          level: 'manage',
          billing: true,
          solo: true,
        },
        customers: state.customers,
        sites: state.sites,
      }),
    )
  }
  function run(command: OrganizationChange) {
    if (command.action === 'addCustomer') state.customers.push({ id: randomUUID(), name: command.name })
    else if (command.action === 'addSite')
      state.sites.push({ workspaceId: randomUUID(), domain: command.domain, customerId: null })
    else if (command.action === 'assign') {
      const site = state.sites.find((s) => s.workspaceId === command.workspaceId)
      assert.ok(site)
      site.customerId = command.customerId
    }
    state.revision++
  }
  return {
    state,
    log,
    fail: (action: string, done: boolean, reads = false) => (broken = { action, done, reads }),
    online: () => (offline = false),
    steps: {
      view,
      change(from: OrgView, command: OrganizationChange) {
        assert.equal(from.organization.revision, state.revision, 'a stale revision is a conflict')
        log.push(command.action)
        const fault = broken?.action === command.action ? broken : undefined
        if (fault) broken = undefined
        if (!fault || fault.done) run(command)
        if (fault?.reads) offline = true
        return fault
          ? Promise.reject(new Error('lost'))
          : Promise.resolve({ organizationId: from.organization.organizationId } as never)
      },
    },
  }
}
const draft: SiteDraft = { domain: 'hotel.example', client: { name: 'Hotel Seeblick' } }

await test('a website, its new client and the assignment are created once', async () => {
  const org = studio()
  const { site } = await addWebsite(org.steps, draft)
  assert.deepEqual(org.log, ['addCustomer', 'addSite', 'assign'])
  assert.equal(org.state.sites[0]?.customerId, org.state.customers[0]?.id)
  assert.equal(site?.domain, 'hotel.example')
})
await test('an own website and an existing client need no further client', async () => {
  const org = studio(['Weingut'])
  await addWebsite(org.steps, { domain: 'eigene.example', client: '' })
  await addWebsite(org.steps, { domain: 'wein.example', client: org.state.customers[0]!.id })
  assert.deepEqual(org.log, ['addSite', 'addSite', 'assign'])
  assert.equal(org.state.customers.length, 1)
})
await test('whatever step fails, a second attempt continues and adds nothing twice', async () => {
  for (const action of ['addCustomer', 'addSite', 'assign'])
    for (const done of [false, true]) {
      const org = studio()
      org.fail(action, done)
      const first = await addWebsite(org.steps, draft)
      if (action === 'assign') {
        // The website stays. Only the client may still be open, and it is named.
        assert.ok(first.site)
        assert.equal('missing' in first && first.missing?.name, done ? false : 'Hotel Seeblick')
      } else if (!first.site) assert.equal(!!first.client, action === 'addSite' || done, action)
      await addWebsite(org.steps, draft)
      assert.equal(org.state.customers.length, 1, action)
      assert.equal(org.state.sites.length, 1, action)
      assert.equal(org.state.sites[0]?.customerId, org.state.customers[0]?.id)
    }
})
await test('without a readable answer the outcome stays unknown instead of claiming nothing exists', async () => {
  const org = studio()
  org.fail('addSite', true, true)
  const first = await addWebsite(org.steps, draft)
  assert.equal(first.site, undefined)
  assert.equal(!first.site && first.view, undefined)
  org.online()
  await addWebsite(org.steps, draft)
  assert.equal(org.state.sites.length, 1)
  assert.equal(org.state.customers.length, 1)
})
