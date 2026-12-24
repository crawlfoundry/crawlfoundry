import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Issued, Readers, Settings } from '@crawlfoundry/contracts/settings'
import { local } from '../../tools/local.ts'
import { connect, legacy, modern, login, readHeaders } from '../client.ts'

await test('settings and interactive read access stay bound to the named owner, site and session', async () => {
  await using t = await local({ worker: false })
  const { a, b, c, owner } = t.fixture
  const root = t.origin + '/api/v1'
  const path = (site: string) => root + '/workspaces/' + site + '/settings'
  async function session(profile: string) {
    const cookie = await login(t, profile)
    const data = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const headers = (site: string = a) => ({
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': data.identity.session,
      'X-Crawl-Access': data.sites.find((row) => row.workspaceId === site)?.accessRevision ?? 'missing',
    })
    const read = (site: string = a, suffix = '') =>
      fetch(path(site) + suffix, { headers: headers(site) })
    const post = (body: unknown, site: string = a, suffix = '', extra: Record<string, string> = {}) =>
      fetch(path(site) + suffix, {
        method: 'POST',
        headers: { ...headers(site), ...extra },
        body: JSON.stringify(body),
      })
    return { read, post, data, headers }
  }
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const operator = await session('owner')
  const editor = await session('editor')
  const viewer = await session('reader')
  const preferences = Settings.parse(await (await operator.read()).json())
  assert.equal(preferences.owner, true)
  assert.equal(Settings.parse(await (await viewer.read()).json()).canManage, false)
  const update = {
    revision: preferences.revision,
    name: 'Blüten',
    market: 'AT',
    language: 'de',
    pageLimit: 12,
    crawl: { rendering: 'off', maxDepth: 3, exclude: ['/warenkorb'] },
  }
  assert.equal((await viewer.post(update)).status, 403)
  assert.equal((await editor.post(update)).status, 403)
  assert.equal((await operator.post({ ...update, domain: 'other.example' })).status, 400)
  assert.equal((await operator.post({ ...update, pageLimit: 5001 })).status, 400)
  for (const crawl of [{ maxDepth: 25 }, { exclude: ['/'] }, { exclude: ['https://garten.example/a'] }])
    assert.equal((await operator.post({ ...update, crawl: { ...update.crawl, ...crawl } })).status, 400)
  assert.equal((await operator.post(update, c)).status, 404)
  assert.equal(
    (await operator.post(update, a, '', { 'X-Crawl-Session': editor.headers()['X-Crawl-Session'] }))
      .status,
    403,
  )
  assert.deepEqual(
    (await Promise.all([operator.post(update), operator.post(update)])).map((r) => r.status).sort(),
    [200, 409],
  )
  const latest = Settings.parse(await (await operator.read()).json())
  assert.equal(latest.revision, 1)
  assert.equal(latest.name, 'Blüten')
  assert.equal(latest.pageLimit, 12)
  assert.deepEqual(latest.crawl, update.crawl)
  assert.equal(Settings.parse(await (await operator.read(b)).json()).revision, 0)
  const request = {
    requestId: crypto.randomUUID(),
    client: 'audit-reader',
    domain: operator.data.sites.find((row) => row.workspaceId === a)?.domain,
    scope: 'audit:read',
    kind: 'mcp',
    confirmed: true,
  }
  const keys = '/readers'
  for (const other of [viewer, editor]) {
    assert.equal((await other.read(a, keys)).status, 403)
    assert.equal((await other.post(request, a, keys)).status, 403)
  }
  for (const patch of [
    { confirmed: false },
    { maximumCents: 1 },
    { expires: 1 },
    { scope: 'audit:start' },
    { client: 'client?token' },
    { resource: t.origin },
  ]) {
    assert.equal((await operator.post({ ...request, ...patch }, a, keys)).status, 400)
  }
  assert.equal((await operator.post(request, b, keys)).status, 409)
  assert.equal((await operator.post(request, a, keys, { 'X-Crawl-Access': '' })).status, 403)
  const issues = await Promise.all([operator.post(request, a, keys), operator.post(request, a, keys)])
  assert.deepEqual(issues.map((r) => r.status).sort(), [200, 409])
  const success = issues.find((r) => r.ok)
  assert.ok(success)
  assert.match(success.headers.get('cache-control') ?? '', /no-store/)
  const value = Issued.parse(await success.json())
  const grant = { token: value.token, identity: { client: value.client } }
  assert.equal(value.resource, t.origin + '/mcp')
  assert.equal(value.workspaceId, a)
  assert.equal(value.maximumCents, 0)
  assert.equal(value.expires, null)
  assert.match(value.token, /^cfk_[a-f0-9]{64}$/)
  const raw = await (await operator.read(a, keys)).text()
  assert.ok(!raw.includes(value.token) && !raw.includes('hash'))
  assert.deepEqual(
    Readers.parse(JSON.parse(raw)).readers.map((item) => item.id),
    [value.id],
  )
  assert.equal((await fetch(path(a), { headers: readHeaders(grant) })).status, 403)
  for (const version of [legacy, modern] as const) {
    const client = await connect(t, version, grant)
    try {
      assert.ok((await client.listTools()).tools.length > 0)
      const other = await client.callTool({ name: 'website_context', arguments: { workspaceId: b } })
      assert.equal(other.isError, true)
    } finally {
      await client.close()
    }
  }
  const revoke = { id: value.id }
  assert.equal((await operator.post(revoke, b, keys + '/revoke')).status, 404)
  assert.equal((await viewer.post(revoke, a, keys + '/revoke')).status, 403)
  for (let i = 0; i < 2; i++)
    assert.equal((await operator.post(revoke, a, keys + '/revoke')).status, 200)
  await assert.rejects(connect(t, legacy, grant))
  assert.equal((await operator.post(request, a, keys)).status, 409)
  assert.equal(Readers.parse(await (await operator.read(a, keys)).json()).readers.length, 0)
  const api = Issued.parse(
    await (
      await operator.post({ ...request, requestId: crypto.randomUUID(), kind: 'api' }, a, keys)
    ).json(),
  )
  const headers = readHeaders({ token: api.token, identity: { client: api.client } })
  const context = root + '/workspaces/' + a + '/context'
  assert.equal((await fetch(context, { headers })).status, 200)
  assert.equal((await fetch(path(a) + keys, { headers })).status, 403)
  assert.equal(
    (await fetch(context, { headers: { ...headers, 'X-Crawl-Client': 'other' } })).status,
    401,
  )
  await admin.query('BEGIN')
  try {
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
    const pending = operator.post(
      { ...request, requestId: crypto.randomUUID(), client: 'during.wait' },
      a,
      keys,
    )
    let waiting = false
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && !waiting) {
      await admin.query('SELECT pg_stat_clear_snapshot()')
      waiting = Boolean(
        (
          await admin.query(
            'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
          )
        ).rowCount,
      )
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.equal(waiting, true)
    await admin.query('COMMIT')
    assert.ok([403, 404].includes((await pending).status))
  } finally {
    await admin.query('ROLLBACK')
  }
  await admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [owner.subject])
  assert.equal((await fetch(context, { headers })).status, 401)
  assert.equal(
    (await admin.query("SELECT FROM app.access_grant WHERE client='during.wait' AND NOT revoked"))
      .rowCount,
    0,
  )
})
