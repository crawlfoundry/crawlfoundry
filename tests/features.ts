import assert from 'node:assert/strict'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Local } from '../tools/local.ts'
import { login } from './client.ts'

export async function featureClient(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1'
  const dashboard = async () =>
    Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie } })).json())
  const data = await dashboard()
  const call = (
    path: string,
    body?: unknown,
    site: string = t.fixture.a,
    extra?: Record<string, string>,
    method = 'POST',
  ) =>
    fetch(root + '/workspaces/' + site + '/' + path, {
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access':
          data.sites.find((row) => row.workspaceId === site)?.accessRevision ?? 'missing',
        ...extra,
      },
      ...(body === undefined ? {} : { method, body: JSON.stringify(body) }),
    })
  const callback = (args: URLSearchParams) =>
    fetch(root + '/google/callback?' + args.toString(), { headers: { cookie }, redirect: 'manual' })
  const timeline = (body: unknown, org = t.fixture.org, extra: Record<string, string> = {}) =>
    fetch(root + '/organizations/' + org + '/timeline', {
      method: 'POST',
      headers: {
        origin: t.origin,
        cookie,
        'content-type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access':
          data.directory?.organizations.find((row) => row.organizationId === org)?.accessRevision ??
          'missing',
        ...extra,
      },
      body: JSON.stringify(body),
    })
  return { call, dashboard, data, callback, timeline }
}
export async function ok(response: Response) {
  const body: unknown = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body).slice(0, 200))
  return body
}
