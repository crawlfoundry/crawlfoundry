import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import { directSiteCheck } from '../../apps/server/src/github-site-direct.ts'
import { deployment } from '../../packages/core/src/github-repository.ts'

const connection = {
  organizationId: OrganizationId.parse(randomUUID()),
  workspaceId: WorkspaceId.parse(randomUUID()),
  installationId: 23,
  repositoryId: 45,
  owner: 'studio',
  repo: 'site',
  baseBranch: 'main',
  root: '',
  access: 'pull_request' as const,
  revision: 1,
}

await test('a corrected link counts as live once the old target is gone', async () => {
  let links = ''
  const check = directSiteCheck(
    () => connection,
    () =>
      Promise.resolve(
        new Response(
          '<!doctype html><html><head><title>Garten</title></head><body>' + links + '</body></html>',
          { headers: { 'content-type': 'text/html' } },
        ),
      ),
  )
  const look = (before: string | undefined, after: string, body: string) => {
    links = body
    return check({
      connection,
      domain: 'garten.example',
      purpose: 'production',
      packageId: PackageId.parse(randomUUID()),
      proposalId: ProposalId.parse(randomUUID()),
      instruction: { steps: ['x'], pages: [{ url: 'https://garten.example/', before, after }] },
      deployment: null,
    })
  }
  const [old, next] = ['<a href="/alt">Druck</a>', '<a href="/neu">Druck</a>']
  assert.equal(await look('/alt', '/neu', next), true)
  assert.equal(await look('/alt', 'https://garten.example/neu', next), true)
  // The old link is still there, alone or next to the new one.
  assert.equal(await look('/alt', '/neu', old), false)
  assert.equal(await look('/alt', '/neu', old + next), false)
  assert.equal(await look('/alt', '/neu', ''), false)
  // Another website is no target of this website, so nothing is confirmed.
  assert.equal(
    await look('/alt', 'https://elsewhere.example/', '<a href="https://elsewhere.example/">x</a>'),
    false,
  )
  // Texts are compared as before.
  assert.equal(await look('Alt', 'Garten', ''), true)
  assert.equal(await look('Alt', 'Neu', next), false)
})

await test('production is recognized by its name when the flag is missing', async () => {
  const head = 'a'.repeat(40)
  const seen = (production: boolean, environment: string, flag = false) =>
    deployment(
      (path) =>
        Promise.resolve(
          path.includes('/statuses')
            ? [{ state: 'success', environment, environment_url: 'https://site-x1.example' }]
            : [{ id: 7, sha: head, environment, production_environment: flag }],
        ),
      head,
      production,
    ).then((found) => found !== null)
  for (const name of ['Production', 'Production – site', 'production']) {
    assert.equal(await seen(true, name), true, name)
    assert.equal(await seen(false, name), false, name)
  }
  assert.equal(await seen(true, 'live', true), true)
  for (const name of ['Preview', 'Preview – site', 'production-test', 'Pre-Production']) {
    assert.equal(await seen(true, name), false, name)
    assert.equal(await seen(false, name), true, name)
  }
})
