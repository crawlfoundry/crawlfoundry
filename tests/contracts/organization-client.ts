import assert from 'node:assert/strict'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Local } from '../../tools/local.ts'
import { login } from '../client.ts'

// Signed requests of one person to the routes of an organization.
export async function organizationClient(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1'
  const page = await fetch(root + '/dashboard', { headers: { cookie } })
  assert.equal(page.status, 200)
  const { identity, directory } = Dashboard.parse(await page.json())
  return (
    path: string,
    body: unknown,
    org: string = t.fixture.org,
    extra: Record<string, string> = {},
  ) =>
    fetch(root + '/organizations/' + org + path, {
      method: 'POST',
      headers: {
        origin: t.origin,
        cookie,
        'content-type': 'application/json',
        'X-Crawl-Session': identity.session,
        'X-Crawl-Access':
          directory?.organizations.find((row) => row.organizationId === org)?.accessRevision ??
          'missing',
        ...extra,
      },
      body: JSON.stringify(body),
    })
}
