import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import https, { type RequestOptions } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import { RepositoryPreviews } from '@crawlfoundry/contracts/repository'
import { githubBroker } from '../../apps/server/src/github-broker.ts'
import { pinnedHttps, type Exchange } from '../../apps/server/src/github-runtime-http.ts'
import { lookAt } from '../../apps/server/src/github-site-direct.ts'
import { githubStore } from '../../apps/server/src/github-store.ts'
import { githubSimulator } from '../github-simulator.ts'

const vercel = 35_613_825
const secret = 'b'.repeat(32)
const header = 'x-vercel-protection-bypass'
const preview = 'https://site-git-x2.example'
const login = 'https://vercel.com/sso-api?url=x&nonce=y'
const page = '<!doctype html><html><head><title>Neu</title></head><body><h1>Garten</h1></body></html>'
const html = { headers: { 'content-type': 'text/html' } }

await test('the service tells a protected preview from a missing one and tries a saved secret', async (t) => {
  const hub = githubSimulator({ 'web/index.html': page })
  // guard: how the preview treats visitors without the right secret.
  const host = { guard: 'login', key: secret, by: vercel, url: preview, built: true }
  let shown: string[] = []
  const answer = (key: string | null) => {
    if (host.guard === 'down') throw new Error('offline')
    if (host.guard === 'gone') return new Response('gone', { status: 404 })
    if (host.guard === 'open' || key === host.key) return new Response(page, html)
    return host.guard === 'password'
      ? new Response('password', { status: 401 })
      : new Response(null, { status: 302, headers: { location: login } })
  }
  const send: Exchange = async (request, limit) => {
    const url = new URL(request.url)
    const key = request.headers.get(header)
    if (key) shown.push(url.origin)
    if (url.origin === host.url) return answer(key)
    if (url.pathname.endsWith('/deployments') && !host.built) return Response.json([])
    const newest = url.pathname.endsWith('/deployments') && !url.searchParams.has('sha')
    if (newest) url.searchParams.set('sha', 'a'.repeat(40))
    const reply = await hub.send(newest ? new Request(url, request) : request, limit)
    if (!/\/deployments(?:\/\d+\/statuses)?$/.test(url.pathname)) return reply
    const rows = (await reply.json()) as object[]
    return Response.json(
      rows.map((row) => ({
        ...row,
        creator: { id: host.by },
        ...(url.pathname.endsWith('/statuses') && { environment_url: host.url }),
      })),
    )
  }
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-key-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
  const context = { origin: 'https://crawl.example', epoch: randomUUID() }
  let broker = await githubBroker(context, env, send, directory)
  type Order = Parameters<typeof broker.perform>[0]
  const perform = (order: Order) =>
    broker.perform(order, () => Promise.resolve(false), AbortSignal.timeout(20_000))
  const actorId = randomUUID()
  await perform({ op: 'register', code: 'manifestcode' })
  const connection = {
    organizationId: OrganizationId.parse(randomUUID()),
    workspaceId: WorkspaceId.parse(randomUUID()),
    installationId: 23,
    repositoryId: 45,
    owner: 'studio',
    repo: 'site',
    baseBranch: 'main',
    root: 'web',
    access: 'merge' as const,
    revision: 1,
  }
  const { organizationId } = connection
  const connect = async () => {
    const offered = await perform({ op: 'choices', actorId, verifier: 'v'.repeat(43), code: 'usercode' })
    const { grant } = offered as { grant: string }
    const installations = [23]
    await perform({ op: 'share', actorId, person: actorId, grant, organizationId, installations })
    await perform({ op: 'bind', connection })
  }
  const seen = async (id = organizationId) =>
    RepositoryPreviews.parse(await perform({ op: 'previews', organizationId: id }))
  const state = async () => {
    const [row, ...more] = await seen()
    assert.ok(row && !more.length)
    assert.deepEqual([row.workspaceId, row.repositoryId], [connection.workspaceId, 45])
    assert.equal(row.checkedAt === null, row.state === null)
    return [row.state, row.saved]
  }
  const save = async (value: string | null) => {
    shown = []
    await perform({ op: 'protect', connection, secret: value })
    return state()
  }
  // What the approval does as soon as there is a preview of the change.
  const check = async () => {
    shown = []
    const seen = await perform({
      op: 'check',
      check: {
        connection,
        domain: 'garten.example',
        purpose: 'preview',
        packageId: PackageId.parse(randomUUID()),
        proposalId: ProposalId.parse(randomUUID()),
        instruction: { steps: ['x'], pages: [{ url: 'https://garten.example/', after: 'Neu' }] },
        deployment: { url: host.url, head: 'a'.repeat(40), deploymentId: 7 },
      },
    })
    return [seen, ...(await state())]
  }

  await t.test('connecting already finds the protection', async () => {
    await connect()
    assert.deepEqual(await state(), ['protected', false])
    assert.deepEqual(shown, [])
  })

  await t.test('a saved secret is tried on the newest preview at once', async () => {
    for (host.guard of ['login', 'password']) {
      assert.deepEqual(await save('c'.repeat(32)), ['refused', true])
      assert.deepEqual(await save(secret), ['accepted', true])
      assert.deepEqual(new Set(shown), new Set([preview]))
    }
    // Survives a restart, and the note itself holds no secret.
    broker = await githubBroker(context, env, send, directory)
    assert.deepEqual(await state(), ['accepted', true])
    assert.doesNotMatch(await readFile(join(directory, 'previews.json'), 'utf8'), /bbbb|cccc/)
    assert.deepEqual(await save(null), ['protected', false])
  })

  await t.test('an unreachable or deleted preview is not taken for a protected one', async () => {
    await perform({ op: 'unbind', workspaceId: connection.workspaceId })
    assert.deepEqual(await seen(), [])
    for (host.guard of ['down', 'gone']) {
      await connect()
      assert.deepEqual(await state(), [null, false])
      assert.deepEqual(await save(secret), [null, true])
      assert.deepEqual(shown, [])
      assert.deepEqual(await check(), [null, null, true])
      await save(null)
    }
    host.guard = 'open'
    assert.deepEqual(await check(), [true, 'open', false])
    // Switched on later, noticed by the next check and gone again after that.
    host.guard = 'login'
    assert.deepEqual(await check(), [null, 'protected', false])
    host.guard = 'open'
    assert.deepEqual(await check(), [true, 'open', false])
  })

  await t.test('without a preview the secret waits for the first one', async () => {
    Object.assign(host, { guard: 'login', built: false })
    assert.deepEqual(await save(secret), [null, true])
    assert.deepEqual(shown, [])
    host.built = true
    assert.deepEqual(await check(), [true, 'accepted', true])
    // Vercel can end a secret. A fitting preview later makes up for it.
    host.key = 'd'.repeat(32)
    assert.deepEqual(await check(), [null, 'refused', true])
    host.key = secret
    assert.deepEqual(await check(), [true, 'accepted', true])
  })

  await t.test('only Vercel can name the address that gets the secret', async () => {
    Object.assign(host, { by: 94, url: 'https://elsewhere.example' })
    assert.deepEqual(await save(secret), [null, true])
    assert.equal((await check())[0], null)
    assert.deepEqual(shown, [])
    const foreign = { ...connection, repositoryId: 46 }
    await assert.rejects(perform({ op: 'protect', connection: foreign, secret }))
    assert.deepEqual(await seen(OrganizationId.parse(randomUUID())), [])
  })
})

await test('every website keeps its own secret, across GitHub accounts and organizations', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-keys-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = await githubStore(directory, { origin: 'https://crawl.example', epoch: randomUUID() })
  const [team, stranger] = [randomUUID(), randomUUID()].map((id) => OrganizationId.parse(id))
  assert.ok(team && stranger)
  const site = (organizationId: OrganizationId, installationId: number, repositoryId: number) => ({
    ...{ organizationId, installationId, repositoryId, revision: 1, root: '', baseBranch: 'main' },
    ...{ workspaceId: WorkspaceId.parse(randomUUID()), access: 'merge' as const },
    ...{ owner: 'account' + installationId, repo: 'site' + repositoryId },
  })
  type Site = ReturnType<typeof site>
  const connect = async (c: Site) => {
    const { installationId, repositoryId, owner, repo, baseBranch } = c
    const projects = [{ repositoryId, owner, repo, baseBranch }]
    const account = { installationId, account: owner, kind: 'person' as const, all: false, projects }
    await store.share(c.organizationId, randomUUID(), [account])
    await store.bind(c)
  }
  const stored = () => readFile(join(directory, 'github.json'), 'utf8')
  const [own, customer, foreign] = [site(team, 23, 45), site(team, 31, 46), site(stranger, 40, 47)]
  for (const c of [own, customer, foreign]) await connect(c)
  await store.protect(own, secret)
  await store.protect(foreign, 'd'.repeat(32))
  await store.note(own, 'accepted', secret)
  // A look that began with another secret says nothing.
  await store.note(customer, 'accepted', secret)
  assert.deepEqual([store.bypass(own), store.bypass(customer)], [secret, undefined])
  assert.deepEqual(
    store.previews(team).map((row) => [row.workspaceId, row.state, row.saved]),
    [
      [own.workspaceId, 'accepted', true],
      [customer.workspaceId, null, false],
    ],
  )
  assert.deepEqual(
    store.previews(stranger).map((row) => [row.workspaceId, row.saved]),
    [[foreign.workspaceId, true]],
  )

  // Removing one account ends its secrets only.
  await store.protect(customer, 'c'.repeat(32))
  await store.forget(31)
  assert.doesNotMatch(await stored(), /c{32}/)
  assert.equal(store.bypass(own), secret)

  // The previous connection stays usable until the next change, and so does its secret.
  const shop = { ...own, repositoryId: 48, repo: 'site48' }
  await connect(shop)
  assert.deepEqual([store.bypass(own), store.bypass(shop)], [secret, undefined])
  await connect({ ...own, repositoryId: 49, repo: 'site49' })
  assert.doesNotMatch(await stored(), /b{32}/)

  // The website and its project now belong to somebody else.
  const later = { ...foreign, organizationId: team, installationId: 41, owner: 'account41' }
  await connect(later)
  assert.equal(store.bypass(later), undefined)
  assert.doesNotMatch(await stored(), /d{32}/)
})

await test('the secret never follows a redirect to another host', async (t) => {
  const asked: { host: unknown; key: unknown }[] = []
  let targets: (string | undefined)[] = []
  t.mock.method(dns, 'lookup', () => Promise.resolve([{ address: '93.184.216.34' }]))
  t.mock.method(https, 'request', (options: RequestOptions, done: (reply: unknown) => void) => {
    const headers = options.headers as Record<string, string>
    asked.push({ host: options.servername, key: headers[header] })
    const location = targets.shift()
    const reply = Object.assign(new EventEmitter(), {
      statusCode: 302,
      headers: { location },
      destroy() {},
    })
    return Object.assign(new EventEmitter(), {
      end: () => {
        done(reply)
      },
    })
  })
  const look = async (...next: (string | undefined)[]) => {
    asked.length = 0
    targets = next
    return lookAt(preview, pinnedHttps, AbortSignal.timeout(5000), secret)
  }
  const host = 'site-git-x2.example'
  const once = { host, key: undefined }
  for (const target of ['https://elsewhere.example/', 'https://vercel.com.example/sso-api', '/de']) {
    // The website itself moves on: past the protection, but nobody follows it.
    assert.equal(await look(login, target), 'accepted')
    assert.deepEqual(asked, [once, { host, key: secret }])
    assert.equal(await look(target), 'open')
    assert.deepEqual(asked, [once])
  }
  assert.equal(await look(login, login), 'refused')
  assert.deepEqual(asked, [once, { host, key: secret }])
})
