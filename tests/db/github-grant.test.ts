import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { RepositoryView } from '@crawlfoundry/contracts/repository'
import { digest } from '@crawlfoundry/core'
import { createApp } from '@crawlfoundry/server/app'
import { githubRuntime, mounted } from '../github-broker.ts'
import { setup } from '../setup.ts'
import { site } from './action-agent-fixture.ts'

const origin = 'https://crawl.example'
const callback = origin + '/api/v1/github/callback'
const settings = {
  installationId: 23,
  repositoryId: 45,
  owner: 'demo',
  repo: 'site',
  baseBranch: 'main',
  root: 'web',
  access: 'merge',
}
const change = { ...settings, action: 'connect', revision: 0 }

await test('GitHub return binds one interactive manager, signed selection, live permissions and version', async (ctx) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, editor, other, a, org, c } = t.fixture
  let actor = owner
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const exchanges: string[] = []
  const env = await mounted(ctx, {
    origin,
    epoch: t.epoch,
    appId: 78,
    botId: 94,
    clientId: 'Iv1test',
    clientSecret: randomUUID(),
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    repositories: [
      {
        connection: { ...settings, organizationId: org, workspaceId: a },
        previewOrigin: 'https://preview.example',
        productionOrigin: 'https://site.example',
      },
    ],
    relay: {
      origin: 'https://relay.example',
      token: randomBytes(32).toString('hex'),
      publicKey: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }),
    },
  })
  let admin = false
  let repoId = 45
  const paths: string[] = []
  const github = await githubRuntime(
    ctx,
    { origin, epoch: t.epoch, connectionKey: randomBytes(32) },
    env,
    async (req, limit) => {
      if (req.url === 'https://github.com/login/oauth/access_token') {
        assert.equal(limit, 16_384)
        const code = new URLSearchParams(await req.text()).get('code')
        assert.ok(code)
        exchanges.push(code)
        return Response.json({ access_token: 'ghu_testvalue', token_type: 'bearer', scope: '' })
      }
      const { pathname, origin } = new URL(req.url)
      assert.equal(origin, 'https://api.github.com')
      paths.push(pathname)
      const repo = { id: repoId, full_name: 'demo/site', permissions: { admin } }
      if (pathname.startsWith('/user/'))
        assert.equal(req.headers.get('authorization'), 'Bearer ghu_testvalue')
      switch (pathname) {
        case '/user/installations':
          return Response.json({ installations: [{ id: 23, app_id: 78 }] })
        case '/user/installations/23/repositories':
          return Response.json({ total_count: 1, repositories: [repo] })
        case '/app/installations/23':
          return Response.json({
            id: 23,
            app_id: 78,
            account: { login: 'demo' },
            suspended_at: null,
            repository_selection: 'selected',
            permissions: {
              metadata: 'read',
              contents: 'write',
              pull_requests: 'write',
              checks: 'read',
              statuses: 'read',
              deployments: 'read',
            },
          })
        case '/app/installations/23/access_tokens':
          assert.deepEqual(await req.json(), { repository_ids: [45], permissions: { contents: 'read' } })
          return Response.json({
            token: 'simulated',
            expires_at: new Date(Date.now() + 3500000).toISOString(),
            permissions: { metadata: 'read', contents: 'read' },
            repositories: [repo],
            repository_selection: 'selected',
          })
        case '/repos/demo/site/git/ref/heads/main':
          return Response.json({
            ref: 'refs/heads/main',
            object: { type: 'commit', sha: '1'.repeat(40) },
          })
        default:
          assert.fail('Unexpected GitHub request')
      }
    },
  )
  assert.ok(github)
  const server = await createApp({
    db: t.app,
    origin,
    github,
    auth: {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: async () => {},
      actor: () => Promise.resolve(actor),
    },
  })
  stack.defer(() => server.close())
  const access = () => site(t, actor, a, 'read', (_tx, s) => Promise.resolve(s.stamp))
  let stamp = await access()
  const request = (url: string, body?: unknown, extra: Record<string, string> = {}) =>
    server.app.request(
      new Request(url, {
        headers: {
          host: 'crawl.example',
          ...(!body
            ? {}
            : {
                origin,
                'content-type': 'application/json',
                'x-crawl-session': digest(actor.sessionId),
                'x-crawl-access': stamp,
              }),
          ...extra,
        },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      }),
    )
  const repository = origin + '/api/v1/workspaces/' + a + '/repository'
  const authorize = repository + '/authorize'
  async function begin() {
    const reply = await request(authorize, change)
    assert.equal(reply.status, 200)
    const raw = await reply.text()
    assert.doesNotMatch(raw, /ghu_|client_secret|repositoryId|installationId|userToken|code_verifier/)
    const state = new URL((JSON.parse(raw) as { url: string }).url).searchParams.get('state')
    assert.ok(state)
    return callback + '?' + new URLSearchParams({ code: randomUUID(), state }).toString()
  }
  assert.equal((await request(authorize, change, { 'x-crawl-session': '' })).status, 403)
  assert.equal((await request(authorize, change, { origin: 'https://other.example' })).status, 403)
  assert.equal((await request(authorize, { ...change, userToken: 'forged' })).status, 400)
  assert.equal((await request(authorize.replace(a, c), change)).status, 404)
  actor = editor
  stamp = await access()
  assert.equal((await request(authorize, change)).status, 403)
  actor = owner
  stamp = await access()
  const revoked = await begin()
  await t.admin.query('UPDATE app.workspace SET access_revision=access_revision+1 WHERE id=$1', [a])
  assert.equal((await request(revoked)).status, 403)
  stamp = await access()
  const url = await begin()
  const cancelled = new URL(url)
  cancelled.searchParams.delete('code')
  cancelled.searchParams.set('error', 'access_denied')
  const redirect = await request(cancelled.href, undefined, { 'sec-fetch-mode': 'navigate' })
  assert.equal(redirect.status, 303)
  assert.equal(redirect.headers.get('location'), '/?github=failed')
  assert.equal((await request(url)).status, 403)
  const active = await begin()
  actor = other
  assert.equal((await request(active)).status, 403)
  actor = { ...owner, sessionId: randomUUID() }
  assert.equal((await request(active)).status, 403)
  actor = owner
  assert.equal((await request(active, undefined, { authorization: 'Bearer forged' })).status, 403)
  assert.equal((await request(active, undefined, { host: 'other.example' })).status, 403)
  assert.equal((await request(repository, change)).status, 403)
  assert.equal(exchanges.length, 0)
  assert.equal(paths.length, 0)
  // A non-admin user, and then an admin of another repository, cannot bind it.
  assert.equal((await request(active)).status, 403)
  assert.equal((await request(active)).status, 403)
  admin = true
  repoId = 46
  assert.equal((await request(await begin())).status, 403)
  assert.equal(
    paths.some((p) => p.startsWith('/app/')),
    false,
  )
  repoId = 45
  const valid = await begin()
  const race = await Promise.all([request(valid), request(valid)])
  assert.deepEqual(race.map((r) => r.status).sort(), [303, 403])
  assert.equal(exchanges.length, 3)
  assert.equal(new Set(exchanges).size, 3)
  const reply = race.find((r) => r.status === 303)!
  assert.match(reply.headers.get('location') ?? '', /^\/o\/[^/]+\/w\/[^/]+\/actions\/setup$/)
  assert.equal(reply.headers.get('referrer-policy'), 'no-referrer')
  assert.match(reply.headers.get('cache-control') ?? '', /no-store/)
  assert.equal((await request(valid)).status, 403)
  assert.equal((await request(authorize, change)).status, 409)
  const result = await request(repository, undefined, {
    'x-crawl-session': digest(owner.sessionId),
    'x-crawl-access': stamp,
  })
  assert.deepEqual(RepositoryView.parse(await result.json()), {
    service: 'ready',
    canSetUp: false,
    workspaceId: a,
    revision: 1,
    connection: { ...settings, workspaceId: a, organizationId: org, revision: 1 },
  })
})
