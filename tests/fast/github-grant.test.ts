import assert from 'node:assert/strict'
import { createHash, createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import { exchange } from '../../apps/server/src/github-runtime-http.ts'
import { createGithubGrants } from '../../apps/server/src/github-grant.ts'

const origin = 'https://crawl.example'
const callback = origin + '/api/v1/github/callback'
const session = {
  kind: 'session' as const,
  subject: randomUUID(),
  name: 'Tester',
  sessionId: randomUUID(),
}
const binding = {
  installationId: 23,
  repositoryId: 45,
  owner: 'demo',
  repo: 'site',
  baseBranch: 'main',
  root: 'web',
  access: 'merge' as const,
}
const target = {
  input: { ...binding, action: 'connect' as const, revision: 3 },
  actorId: session.subject,
  stamp: randomUUID(),
  connection: RepositoryConnection.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    ...binding,
    revision: 4,
  }),
}
const token = { access_token: 'ghu_simulated', token_type: 'bearer', scope: '' }
const denied = { code: 'forbidden' }
function fixture(reply = () => Response.json(token)) {
  const calls: Request[] = []
  let time = Date.now()
  const config = {
    origin,
    clientId: 'Iv1.test',
    clientSecret: randomUUID(),
    stateKey: createSecretKey(randomBytes(32)),
    now: () => time,
    transport: (req: Request) => {
      calls.push(req)
      return Promise.resolve(reply())
    },
  }
  const verify: Parameters<typeof createGithubGrants>[0]['verify'] = async (pending, code) => ({
    userToken: await exchange(config, pending, code),
    state: pending.state,
    actorId: pending.actorId,
  })
  const grants = createGithubGrants({ ...config, verify })
  function begin() {
    const url = new URL(grants.begin(target, session).url)
    const state = url.searchParams.get('state')
    assert.ok(state)
    return { url, args: new URLSearchParams({ state, code: randomUUID() }) }
  }
  return {
    config: { ...config, verify },
    calls,
    grants,
    begin,
    expire: () => {
      time += 600_000
    },
  }
}

await test('private state and S256 verifier bind the exact connection to one grant and one session', async () => {
  const { config, calls, grants, begin } = fixture()
  const { url, args } = begin()
  assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize')
  assert.equal(url.searchParams.get('client_id'), config.clientId)
  assert.equal(url.searchParams.get('redirect_uri'), callback)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.match(args.get('state')!, /^[A-Za-z0-9_-]{43}$/)
  for (const value of [
    session.sessionId,
    session.subject,
    target.stamp,
    target.connection.workspaceId,
    config.clientSecret,
  ])
    assert.ok(!url.href.includes(value))
  const wrongOrigin = createGithubGrants({ ...config, origin: 'https://other.example' })
  assert.throws(() => wrongOrigin.redeem(args, session), denied)
  assert.throws(() => grants.redeem(args, { ...session, sessionId: randomUUID() }), denied)
  assert.throws(() => grants.redeem(args, { ...session, subject: randomUUID() }), denied)
  const altered = new URLSearchParams(args)
  altered.set('state', args.get('state') + 'x')
  assert.throws(() => grants.redeem(altered, session), denied)
  const returned = grants.redeem(args, session)
  assert.throws(() => grants.redeem(args, session), denied)
  assert.equal(returned.expectedAccess, target.stamp)
  assert.equal(returned.change.revision, 3)
  const { connection, actorId } = target
  await assert.rejects(grants.grantInstallation(connection, actorId), denied)
  await assert.rejects(returned.grantInstallation(connection, randomUUID()), denied)
  for (const patch of [
    { installationId: 99 },
    { repositoryId: 46 },
    { revision: 5 },
    { workspaceId: randomUUID() },
    { root: 'src' },
  ])
    await assert.rejects(
      returned.grantInstallation(RepositoryConnection.parse({ ...connection, ...patch }), actorId),
      denied,
    )
  assert.equal(calls.length, 0)
  const grant = await returned.grantInstallation(connection, actorId)
  assert.equal(grant.userToken, token.access_token)
  assert.notEqual(grant.state, args.get('state'))
  await assert.rejects(returned.grantInstallation(connection, actorId), denied)
  assert.equal(calls.length, 1)
  const request = calls[0]!
  assert.equal(request.url, 'https://github.com/login/oauth/access_token')
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers.get('accept'), 'application/json')
  assert.equal(request.headers.get('content-type'), 'application/x-www-form-urlencoded')
  const body = new URLSearchParams(await request.text())
  assert.equal(body.get('client_secret'), config.clientSecret)
  assert.equal(body.get('code'), args.get('code'))
  assert.equal(body.get('redirect_uri'), callback)
  assert.equal(body.get('repository_id'), '45')
  const verifier = body.get('code_verifier')!
  assert.ok(!url.href.includes(verifier))
  assert.equal(
    createHash('sha256').update(verifier).digest('base64url'),
    url.searchParams.get('code_challenge'),
  )
})

await test('replacement, cancellation, forged callback parameters and expiration fail before exchange', async () => {
  const { config, calls, grants, begin, expire } = fixture()
  for (const origin of [
    'http://public.example',
    'https://user:pass@crawl.example',
    'https://crawl.example/path',
  ])
    assert.throws(() => createGithubGrants({ ...config, origin }), { code: 'unavailable' })
  const previous = begin()
  const current = begin()
  assert.throws(() => grants.redeem(previous.args, session), denied)
  current.args.delete('code')
  current.args.set('error', 'access_denied')
  assert.throws(() => grants.redeem(current.args, session), denied)
  const issuer = 'https://github.com/login/oauth'
  for (const extra of [
    'code=untrusted',
    'error=access_denied',
    'iss=https://other.example',
    `iss=${issuer}&iss=${issuer}`,
  ]) {
    const { args } = begin()
    const original = new URLSearchParams(args)
    for (const [name, value] of new URLSearchParams(extra)) args.append(name, value)
    assert.throws(() => grants.redeem(args, session), denied)
    assert.throws(() => grants.redeem(original, session), denied)
  }
  // GitHub names itself and may add more. That counts for nothing and stops nobody.
  const { args } = begin()
  args.set('iss', issuer)
  args.set('installation_id', '99')
  const grant = grants.redeem(args, session)
  assert.deepEqual(grant.change, target.input)
  const old = begin()
  expire()
  assert.throws(() => grants.redeem(old.args, session), denied)
  await assert.rejects(grant.grantInstallation(target.connection, target.actorId), denied)
  assert.equal(calls.length, 0)
})

await test('redirects, ambiguous token exchange, scope escalation and oversized replies are never retried or exposed', async () => {
  for (const reply of [
    () => Response.redirect('https://other.example'),
    () => Response.json({ ...token, error: 'secret' }),
    () => Response.json({ ...token, scope: 'repo' }),
    () => Response.json({ ...token, access_token: 'ghp_simulated' }),
    () => Response.json({ ...token, detail: 'x'.repeat(16384) }),
    () => {
      throw new Error('confidential transport message')
    },
  ]) {
    const { grants, begin, calls } = fixture(reply)
    const { grantInstallation } = grants.redeem(begin().args, session)
    await assert.rejects(grantInstallation(target.connection, target.actorId), {
      code: 'unavailable',
      message: 'unavailable',
    })
    await assert.rejects(grantInstallation(target.connection, target.actorId), denied)
    assert.equal(calls.length, 1)
  }
})
