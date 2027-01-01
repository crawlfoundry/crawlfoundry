import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import { EventEmitter, once } from 'node:events'
import { link } from 'node:fs/promises'
import https from 'node:https'
import { createConnection } from 'node:net'
import { githubRuntime, listen, mounted as mount } from '../github-broker.ts'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { PackageId } from '@crawlfoundry/contracts/access'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import { digest } from '@crawlfoundry/core'
import { Refused } from '@crawlfoundry/core/github-forge'
import { frame } from '@crawlfoundry/core/socket-frame'
import { Profile, Prompt } from '../../apps/server/src/github-protocol.ts'
import {
  githubClient,
  githubRuntime as applicationRuntime,
  githubStoreClient,
} from '../../apps/server/src/github-runtime.ts'
import { githubServer } from '../../apps/server/src/github-broker.ts'
import {
  boundedBytes,
  githubTransport,
  pinnedHttps,
  type Exchange,
} from '../../apps/server/src/github-runtime-http.ts'
import { createDeploymentRelay, signDeploymentPage } from '../../apps/server/src/github-runtime-relay.ts'

const context = { origin: 'https://app.example', epoch: randomUUID(), connectionKey: randomBytes(32) }
const session = {
  kind: 'session' as const,
  subject: randomUUID(),
  name: 'Tester',
  sessionId: randomUUID(),
}
const source = {
  installationId: 23,
  repositoryId: 45,
  owner: 'demo',
  repo: 'site',
  baseBranch: 'main',
  root: 'web',
  access: 'merge' as const,
}
const scope = { ...source, organizationId: randomUUID(), workspaceId: randomUUID() }
const connection = RepositoryConnection.parse({ ...scope, revision: 1 })
const target = {
  input: { ...source, action: 'connect' as const, revision: 0 },
  actorId: session.subject,
  stamp: randomUUID(),
  connection,
}
const binding = {
  connection: scope,
  previewOrigin: 'https://preview.example',
  productionOrigin: 'https://site.example',
}
const edge = generateKeyPairSync('ed25519')
const relay = generateKeyPairSync('ed25519')
const application = generateKeyPairSync('rsa', { modulusLength: 2048 })
const authority = { origin: 'https://relay.example', token: randomBytes(32).toString('hex') }
const setup = {
  origin: context.origin,
  epoch: context.epoch,
  appId: 78,
  botId: 79,
  clientId: 'Iv1.test',
  clientSecret: randomBytes(32).toString('hex'),
  privateKey: application.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  repositories: [binding],
  relay: { ...authority, publicKey: relay.publicKey.export({ type: 'spki', format: 'pem' }) },
}
const operator = {
  ...authority,
  privateKey: relay.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  repositories: [{ ...binding, edgePublicKey: edge.publicKey.export({ type: 'spki', format: 'pem' }) }],
}
const head = 'a'.repeat(40)
const path = 'web/page.html'
const unavailable = { code: 'unavailable' }
const forbidden = { code: 'forbidden' }
const invalid = { message: 'Invalid GitHub App configuration' }
const blocked: Exchange = () => Promise.reject(new Error('Unexpected request'))
const mounted = (t: TestContext, config: unknown = setup) => mount(t, config)
await test('opt in is explicit and startup rejects incomplete or ambiguous trust material without leaking secrets', async (t) => {
  const env = await mounted(t)
  await assert.rejects(applicationRuntime(context, env), invalid)
  await assert.rejects(githubRuntime(t, context, { ...env, CF_SECRET_DIR: '.' }, blocked), invalid)
  const linked = await mounted(t)
  await link(join(linked.CF_SECRET_DIR, 'github-app'), join(linked.CF_SECRET_DIR, 'duplicate'))
  await assert.rejects(githubRuntime(t, context, linked, blocked), invalid)
  assert.equal(await githubRuntime(t, context, { CF_SECRET_DIR: env.CF_SECRET_DIR }, blocked), undefined)
  await assert.rejects(githubRuntime(t, context, { CF_GITHUB_QUARANTINE: '1' }, blocked), invalid)
  await assert.rejects(githubRuntime(t, context, { ...env, CF_GITHUB_APP: 'true' }, blocked), invalid)
  await assert.rejects(githubRuntime(t, { ...context, epoch: randomUUID() }, env, blocked), invalid)
  await assert.rejects(
    githubRuntime(t, { ...context, origin: 'https://other.example' }, env, blocked),
    invalid,
  )
  for (const change of [
    { privateKey: 'unparseable ' + setup.clientSecret },
    { privateKey: operator.privateKey },
    { clientSecret: 'bad' },
    { clientSecret: authority.token },
    { relay: undefined },
    { relay: { ...setup.relay, origin: binding.productionOrigin } },
    { relay: { ...setup.relay, origin: 'https://127.0.0.1' } },
    { repositories: [binding, binding] },
    {
      repositories: [
        binding,
        {
          connection: {
            ...scope,
            workspaceId: randomUUID(),
            organizationId: randomUUID(),
            access: 'read',
          },
        },
      ],
    },
    { repositories: [{ ...binding, previewOrigin: binding.productionOrigin }] },
    { repositories: [{ ...binding, previewOrigin: 'https://preview.example/' }] },
  ])
    await assert.rejects(
      githubRuntime(t, context, await mounted(t, { ...setup, ...change }), blocked),
      invalid,
    )
  assert.throws(
    () =>
      createDeploymentRelay({
        ...operator,
        privateKey: edge.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
    { message: 'Invalid deployment relay configuration' },
  )
  const readOnly = {
    ...setup,
    relay: undefined,
    repositories: [{ connection: { ...scope, access: 'read' } }],
  }
  assert.ok(await githubRuntime(t, context, await mounted(t, readOnly), blocked))
  const lab = { ...env, CF_GITHUB_READ_ONLY: '1' }
  await assert.rejects(githubRuntime(t, context, lab, blocked), invalid)
  const isolated = await githubRuntime(
    t,
    context,
    { ...(await mounted(t, readOnly)), CF_GITHUB_READ_ONLY: '1' },
    blocked,
  )
  assert.ok(isolated)
  await assert.rejects(
    isolated.integration.forge.readPreview({ ...connection, access: 'read' }, head),
    forbidden,
  )
})

const profile = Profile.parse({
  origin: context.origin,
  epoch: context.epoch,
  appId: setup.appId,
  clientId: setup.clientId,
  repositories: setup.repositories,
})
const change = {
  action: 'draft' as const,
  runId: randomUUID(),
  operationKey: randomUUID(),
  expiresAt: Date.now() + 60_000,
  base: 'b'.repeat(40),
  head,
  diffDigest: 'd'.repeat(64),
}
const command = { op: 'apply', connection, change }
const request = { profile: digest(JSON.stringify(profile)), command }
const effect = { status: 'applied', pullNumber: 14, mergeCommit: null }
await test('inspection works across a rolling broker upgrade in either order', async (t) => {
  const cmd = { op: 'inspect', connection, runId: change.runId }
  const legacy = {
    base: change.base,
    head,
    diffDigest: change.diffDigest,
    pullNumber: null,
    pullStatus: 'absent',
    mergeCommit: null,
    checks: 'passed',
  }
  const current = { ...legacy, files: [], before: [] }
  const path = await listen(t, githubServer({ profile, perform: () => Promise.resolve(current) }))
  const socket = createConnection(path)
  socket.write(JSON.stringify({ ...request, command: cmd }) + '\n')
  const reply = await frame(socket, AbortSignal.timeout(5000))
  socket.destroy()
  assert.deepEqual(JSON.parse(reply), { result: legacy })
  const inspect = async (endpoint: string) =>
    (await githubClient(context, endpoint)).integration.forge.inspectResult(
      connection,
      change.runId,
      undefined,
    )
  assert.deepEqual(await inspect(path), current)
  const calls: string[] = []
  const old = githubServer({
    profile,
    perform(command) {
      calls.push(command.op)
      if ('versions' in command) return Promise.reject(new Error('Unsupported request'))
      return Promise.resolve(legacy)
    },
  })
  assert.deepEqual(await inspect(await listen(t, old)), legacy)
  assert.deepEqual(calls, ['inspect', 'inspect'])
})

await test('broker asks separately for each effect, never retries a lost reply and keeps recovery read-only', async (t) => {
  let writes = 0,
    recoveries = 0,
    approvals = 0
  const server = githubServer({
    profile,
    async perform(cmd, authorize) {
      if (cmd.op === 'recover') {
        recoveries++
        return effect
      }
      if (cmd.op !== 'apply') throw new Error('Unexpected request')
      if (!(await authorize())) return { ...effect, status: 'blocked' }
      writes++
      if (!(await authorize())) return { ...effect, status: 'acceptance_unknown' }
      writes++
      throw new Error('private upstream failure')
    },
  })
  const path = await listen(t, server)
  await assert.rejects(githubClient({ ...context, epoch: randomUUID() }, path), forbidden)
  const {
    integration: { forge },
  } = await githubClient(context, path)
  const apply = () => forge.applyApproved(connection, change, () => Promise.resolve(++approvals !== 2))
  assert.equal((await apply()).status, 'acceptance_unknown')
  assert.equal(writes, 1)
  await assert.rejects(apply(), { ...unavailable, message: 'unavailable' })
  assert.equal(writes, 3)
  assert.deepEqual(await forge.reconcile(connection, change), effect)
  assert.equal(recoveries, 1)
  assert.equal(approvals, 4)
  assert.equal(writes, 3)
})

await test('a page view that asks for the profile again never breaks a command next to it', async (t) => {
  const server = githubServer({
    profile: { origin: context.origin, epoch: context.epoch, app: null },
    perform: () => Promise.resolve(head),
  })
  const client = githubStoreClient(context, await listen(t, server))
  const read = () => client.integration.forge.readVersion(connection)
  // Several callers right after the start, then beside a running page view.
  assert.deepEqual(await Promise.all([read(), read(), read()]), [head, head, head])
  const view = client.connect?.service()
  assert.equal(await read(), head)
  await view
})

await test('unexpected inputs, wrong profile, unrequested replies, disconnects and stale authorizations fail before effects', async (t) => {
  let dispatched = 0,
    writes = 0
  const server = githubServer({
    profile,
    async perform(_cmd, authorize) {
      dispatched++
      if (await authorize()) writes++
      return effect
    },
  })
  const path = await listen(t, server)
  const send = (input: unknown) => {
    const socket = createConnection(path)
    socket.write(JSON.stringify(input) + '\n')
    return socket
  }
  const timeout = AbortSignal.timeout(5000)
  for (const input of [
    { ...request, profile: 'f'.repeat(64) },
    { ...request, command: { ...command, method: 'POST' } },
    { ...request, command: { ...command, change: { ...change, url: 'https://other.example' } } },
    { ...request, command: { op: 'files', connection, commit: head, paths: ['web/.env'] } },
    { ...request, command: { op: 'token', connection } },
  ]) {
    const socket = send(input)
    const result = await frame(socket, timeout)
    socket.destroy()
    assert.match(result, /^\{"error":"(forbidden|unavailable)"\}$/)
  }
  assert.equal(dispatched, 0)
  for (const kind of ['closed', 'stale', 'extra', 'trailing', 'fin']) {
    const socket = send(request)
    const { authorize: nonce } = Prompt.parse(JSON.parse(await frame(socket, timeout)))
    const end = once(socket, 'close', { signal: timeout })
    socket.resume()
    const ack =
      JSON.stringify({
        nonce: kind === 'stale' ? randomUUID() : nonce,
        allowed: true,
        ...(kind === 'extra' && { url: 'https://other.example' }),
      }) + '\n'
    if (kind === 'closed') socket.destroy()
    else if (kind === 'fin') {
      // Windows named pipes have no TCP-style half-close. Disconnect explicitly
      // when the acknowledgement is flushed. Unix sockets use a real FIN.
      if (process.platform === 'win32') socket.write(ack, () => socket.destroy())
      else socket.end(ack)
    } else socket.write(ack + (kind === 'trailing' ? ack : ''))
    await end
    assert.equal(writes, 0, kind)
  }
  assert.equal(dispatched, 5)
  assert.equal(writes, 0)
})

await test('OAuth and REST exchanges reject mixed endpoints, extra headers, redirects and aborts before dispatch', async () => {
  const endpoint = 'https://github.com/login/oauth/access_token'
  const headers = {
    accept: 'application/json',
    'content-type': 'application/x-www-form-urlencoded',
    'user-agent': 'Crawl-Foundry',
  }
  const form = { method: 'POST', redirect: 'error' as const, headers }
  let calls = 0
  const send: Exchange = () => {
    calls++
    return Promise.resolve(Response.redirect('https://other.example'))
  }
  const oauth = githubTransport('oauth', send)
  for (const req of [
    new Request(endpoint + '?redirect=x', form),
    new Request('https://api.github.com/user', form),
    new Request(endpoint, { ...form, redirect: 'follow' }),
    new Request(endpoint, { ...form, headers: { ...headers, cookie: 'sensitive' } }),
    new Request(endpoint, { ...form, signal: AbortSignal.abort() }),
  ])
    await assert.rejects(oauth(req), unavailable)
  await assert.rejects(githubTransport('api', send)(new Request(endpoint, form)), unavailable)
  assert.equal(calls, 0)
  await assert.rejects(oauth(new Request(endpoint, form)), unavailable)
  assert.equal(calls, 1)
  await assert.rejects(boundedBytes(new Response('abcd'), 3), unavailable)
})

await test('HTTPS pins a public address, rejects mixed DNS, preserves TLS identity and bounds raw responses', async (t) => {
  const address = '93.184.216.34'
  let answers = [address],
    statusCode = 200,
    encoding = 'identity',
    complete = true
  const options: https.RequestOptions[] = []
  t.mock.method(
    https,
    'request',
    (config: https.RequestOptions, reply: (response: Readable) => void) => {
      options.push(config)
      return Object.assign(new EventEmitter(), {
        end() {
          reply(
            Object.assign(Readable.from([Buffer.from('{}')]), {
              statusCode,
              complete,
              headers: {
                'content-type': 'application/json',
                'content-encoding': encoding,
                'set-cookie': 'private',
              },
            }),
          )
        },
      })
    },
  )
  const lookup = t.mock.method(dns, 'lookup', () =>
    Promise.resolve(answers.map((address) => ({ address }))),
  )
  const request = () => new Request('https://transport.example/check?a=b', { redirect: 'error' })
  for (answers of [
    [],
    [address, '127.0.0.1'],
    ['::1'],
    ['169.254.169.254'],
    Array<string>(33).fill(address),
  ]) {
    await assert.rejects(pinnedHttps(request(), 128), unavailable)
  }
  assert.equal(options.length, 0)
  answers = [address]
  const response = await pinnedHttps(request(), 128)
  assert.equal(await response.text(), '{}')
  assert.equal(response.headers.has('set-cookie'), false)
  assert.equal(options[0]?.hostname, address)
  assert.equal(options[0]?.servername, 'transport.example')
  assert.equal(options[0]?.path, '/check?a=b')
  assert.equal(options[0]?.rejectUnauthorized, true)
  assert.equal(options[0]?.agent, false)
  assert.deepEqual(options[0]?.headers, { host: 'transport.example', 'accept-encoding': 'identity' })
  assert.equal(lookup.mock.callCount(), 6)
  await assert.rejects(pinnedHttps(request(), 1), unavailable)
  statusCode = 302
  await assert.rejects(pinnedHttps(request(), 128), unavailable)
  // Only a clear no of the other side says that nothing happened there.
  for (statusCode of [302, 408, 422, 502])
    await assert.rejects(pinnedHttps(request(), 128), (error) => {
      assert.equal(error instanceof Refused, statusCode === 422)
      return true
    })
  statusCode = 200
  encoding = 'gzip'
  await assert.rejects(pinnedHttps(request(), 128), unavailable)
  encoding = 'identity'
  complete = false
  await assert.rejects(pinnedHttps(request(), 128), unavailable)
})

await test('the broker verifies the installation before issuing a one-shot receipt, file access stays scoped to the pinned workspace', async (t) => {
  const calls: string[] = []
  const repo = { id: 45, full_name: 'demo/site', permissions: { admin: true } }
  const installation = {
    id: 23,
    app_id: 78,
    account: { login: 'demo' },
    suspended_at: null,
    repository_selection: 'selected',
    permissions: { metadata: 'read', contents: 'read' },
  }
  const tree = 'b'.repeat(40),
    blob = 'c'.repeat(40)
  const send: Exchange = async (request, limit) => {
    const url = new URL(request.url)
    calls.push(url.pathname)
    assert.equal(request.redirect, 'error')
    if (url.origin === 'https://github.com') {
      assert.equal(limit, 16_384)
      const body = new URLSearchParams(await request.text())
      assert.equal(body.get('client_secret'), setup.clientSecret)
      assert.equal(body.get('repository_id'), '45')
      return Response.json({ access_token: 'ghu_simulated', token_type: 'bearer', scope: '' })
    }
    assert.equal(url.origin, 'https://api.github.com')
    assert.equal(limit, 8_388_608)
    assert.ok(request.headers.get('authorization')?.startsWith('Bearer '))
    switch (url.pathname) {
      case '/user/installations':
        return Response.json({ installations: [installation] })
      case '/user/installations/23/repositories':
        return Response.json({ total_count: 1, repositories: [repo] })
      case '/app/installations/23':
        return Response.json(installation)
      case '/app/installations/23/access_tokens':
        assert.deepEqual(await request.json(), {
          repository_ids: [45],
          permissions: { contents: 'read' },
        })
        return Response.json({
          token: 'simulated',
          expires_at: new Date(Date.now() + 300_000).toISOString(),
          permissions: { contents: 'read' },
          repositories: [repo],
          repository_selection: 'selected',
        })
      case '/repos/demo/site/git/ref/heads/main':
        return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } })
      case '/repos/demo/site/git/commits/' + head:
        return Response.json({ sha: head, tree: { sha: tree }, parents: [] })
      case '/repos/demo/site/git/trees/' + tree:
        return Response.json({
          sha: tree,
          truncated: false,
          tree: [{ path, sha: blob, mode: '100644', type: 'blob', size: 3 }],
        })
      case '/repos/demo/site/git/blobs/' + blob:
        return Response.json({ sha: blob, size: 3, encoding: 'base64', content: 'YWJj' })
      default:
        assert.fail('Unexpected GitHub route')
    }
  }
  const runtime = await githubRuntime(t, context, await mounted(t), send)
  assert.ok(runtime)
  const { grants, integration, reader } = runtime
  assert.ok(grants)
  assert.equal('readFiles' in integration.forge, false)
  for (const change of [
    { workspaceId: randomUUID() },
    { organizationId: randomUUID() },
    { repositoryId: 46 },
    { installationId: 24 },
    { root: '' },
    { access: 'read' },
    { baseBranch: 'dev' },
  ]) {
    const other = RepositoryConnection.parse({ ...connection, ...change })
    assert.throws(() => grants.begin({ ...target, connection: other }, session), forbidden)
    await assert.rejects(reader.readFiles(other, head, [path]), forbidden)
    await assert.rejects(integration.forge.readVersion(other), forbidden)
  }
  await assert.rejects(integration.grantInstallation(connection, session.subject), forbidden)
  assert.equal(calls.length, 0)
  const state = new URL(grants.begin(target, session).url).searchParams.get('state')
  assert.ok(state)
  const exchange = grants.redeem(new URLSearchParams({ state, code: randomUUID() }), session)
  const grant = await exchange.grantInstallation(connection, session.subject)
  assert.equal(grant.userToken, '')
  await assert.rejects(integration.forge.verifyInstallation(connection, { ...grant }), forbidden)
  await assert.rejects(exchange.grantInstallation(connection, session.subject), forbidden)
  await assert.rejects(
    integration.forge.verifyInstallation({ ...connection, revision: 2 }, grant),
    forbidden,
  )
  await integration.forge.verifyInstallation(connection, grant)
  await assert.rejects(integration.forge.verifyInstallation(connection, grant), forbidden)
  assert.deepEqual(await reader.readFiles(connection, head, [path]), [
    { path, mode: '100644', type: 'blob', content: 'abc' },
  ])
  assert.equal(calls.filter((p) => p.endsWith('/heads/main')).length, 2)
})

const pages = [
  { url: 'https://site.example/', before: 'Previous', after: 'New title' },
  { url: '/second', after: 'Revised heading' },
]
function inspection(purpose: 'preview' | 'production' = 'preview') {
  return {
    purpose,
    connection,
    domain: 'site.example',
    packageId: PackageId.parse(randomUUID()),
    proposalId: ProposalId.parse(randomUUID()),
    instruction: { steps: ['Update copy'], pages },
    deployment: {
      head,
      deploymentId: 51,
      url: (purpose === 'preview' ? binding.previewOrigin : binding.productionOrigin) + '/',
    },
  }
}

function served(req: Request, alteration = '') {
  const { url, headers } = req
  const { origin, pathname } = new URL(url)
  const home = pathname === '/'
  if (!home && alteration === 'redirect') return Response.redirect('https://other.example')
  const html = home
    ? '<title>New   title</title>'
    : alteration === 'incomplete'
      ? '<!-- Revised heading --><h1>Incorrect</h1>'
      : '<h1>Revised heading</h1>'
  const body = Buffer.from(
    html +
      (alteration === 'refresh' ? '<meta http-equiv="refresh" content="0;url=/elsewhere">' : '') +
      (alteration === 'duplicate' ? '<title>Another title</title>' : ''),
  )
  const nonce = headers.get('x-crawl-foundry-challenge')
  assert.ok(nonce)
  const signature = signDeploymentPage(edge.privateKey, {
    purpose: origin === binding.previewOrigin ? 'preview' : 'production',
    url: alteration === 'path' ? url + 'changed' : url,
    nonce: alteration === 'nonce' ? randomUUID() : nonce,
    head: alteration === 'head' ? 'b'.repeat(40) : head,
    deploymentId: alteration === 'deployment' ? 52 : 51,
    body,
  })
  return new Response(alteration === 'body' ? html + ' ' : body, {
    headers: {
      'content-type': alteration === 'mime' ? 'application/json' : 'text/html; charset=UTF-8',
      'x-crawl-foundry-deployment': alteration === 'unsigned' ? '' : signature,
    },
  })
}

await test('operator relay sees only pinned page requests, proves both deployments and fails on stale or incomplete evidence', async (t) => {
  const urls: string[] = []
  let alteration = ''
  const check = createDeploymentRelay(operator, (request, limit) => {
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.has('authorization'), false)
    assert.equal(request.headers.has('cookie'), false)
    assert.equal(limit, 1_048_576)
    urls.push(request.url)
    return Promise.resolve(served(request, alteration))
  })
  let replay: Response | undefined
  const exchange: Exchange = async (request, limit) => {
    assert.equal(request.url, authority.origin + '/v1/check-deployment')
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    assert.equal(limit, 65_536)
    assert.doesNotMatch(await request.clone().text(), /Previous|New title|Revised heading|Update copy/)
    if (alteration === 'replay' && replay) return replay
    const response = await check(request)
    if (alteration === 'evidence')
      return new Response((await response.text()) + ' ', { headers: response.headers })
    if (!replay) replay = response.clone()
    return response
  }
  const app = await githubRuntime(t, context, await mounted(t), exchange)
  assert.ok(app)
  const { previewOrigin, checkSite } = app.integration
  assert.equal(previewOrigin(connection), binding.previewOrigin)
  const preview = inspection()
  assert.equal(await checkSite(preview), true)
  assert.equal(await checkSite(inspection('production')), true)
  assert.deepEqual(urls, [
    'https://preview.example/',
    'https://preview.example/second',
    'https://site.example/',
    'https://site.example/second',
  ])
  for (alteration of [
    'replay',
    'unsigned',
    'deployment',
    'head',
    'path',
    'nonce',
    'mime',
    'refresh',
    'duplicate',
    'body',
    'redirect',
    'incomplete',
    'evidence',
  ]) {
    assert.equal(await checkSite(preview), false, alteration)
  }
  alteration = ''
  const wrongKey = await githubRuntime(
    t,
    context,
    await mounted(t, {
      ...setup,
      relay: { ...setup.relay, publicKey: operator.repositories[0]?.edgePublicKey },
    }),
    exchange,
  )
  assert.equal(await wrongKey?.integration.checkSite(preview), false)
})

await test('app and relay each enforce site, tenant and input constraints before any site request', async (t) => {
  let relayed = 0
  const exchange: Exchange = () => {
    relayed++
    return Promise.resolve(new Response(null, { status: 403 }))
  }
  const app = await githubRuntime(t, context, await mounted(t), exchange)
  assert.ok(app)
  const { checkSite } = app.integration
  const original = inspection()
  const other = RepositoryConnection.parse({ ...connection, workspaceId: randomUUID() })
  for (const entry of [
    { domain: 'other.example' },
    { connection: other },
    { purpose: 'production' as const },
    ...[
      'https://site.example',
      'https://preview.example.evil.example',
      'https://preview.example/x',
      'https://user@preview.example',
      'https://preview.example/?query',
      'https://preview.example/#fragment',
    ].map((url) => ({ deployment: { ...original.deployment, url } })),
  ])
    assert.equal(await checkSite({ ...original, ...entry }), false)
  for (const list of [
    [],
    [{ url: '/' }],
    [...pages, ...pages],
    [{ url: '/', before: 'Same', after: 'Same' }],
    ...[
      '//other.example',
      'https://other.example/',
      '/admin',
      '/api/x',
      '/.git/head',
      '/%2eenv',
      '/x?key=1',
      '/x#fragment',
      '/x/../y',
    ].map((url) => [{ url, after: 'New title' }]),
  ])
    assert.equal(
      await checkSite({ ...original, instruction: { steps: ['Review'], pages: list } }),
      false,
    )
  assert.equal(relayed, 0)
  const relayCheck = createDeploymentRelay(operator, exchange)
  const { packageId, proposalId, purpose, deployment } = original
  const input = {
    nonce: randomUUID(),
    requestedAt: Date.now(),
    connection,
    packageId,
    proposalId,
    purpose,
    deployment,
    paths: ['/'],
  }
  function invoke(data: unknown, token = authority.token) {
    return relayCheck(
      new Request(authority.origin + '/v1/check-deployment', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      }),
    )
  }
  assert.equal((await invoke(input, 'wrong')).status, 403)
  for (const invalid of [
    { connection: other },
    { requestedAt: Date.now() - 65_000 },
    { paths: ['/api'] },
    { paths: ['//other.example'] },
    { deployment: { ...deployment, url: binding.productionOrigin } },
    { paths: [] },
    { extra: 'x'.repeat(65_536) },
  ]) {
    const result = await invoke({ ...input, ...invalid })
    assert.equal(result.status, 403)
    assert.equal(await result.text(), '')
  }
  assert.equal(relayed, 0)
})
