import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { GithubAccounts, RepositorySettings, RepositoryView } from '@crawlfoundry/contracts/repository'
import { digest } from '@crawlfoundry/core'
import { createApp } from '@crawlfoundry/server/app'
import { sql } from 'drizzle-orm'
import { githubBroker, githubServer } from '../../apps/server/src/github-broker.ts'
import type { Exchange } from '../../apps/server/src/github-runtime-http.ts'
import { githubStoreClient } from '../../apps/server/src/github-runtime.ts'
import { listen } from '../github-broker.ts'
import { githubSimulator } from '../github-simulator.ts'
import { setup } from '../setup.ts'
import { site } from './action-agent-fixture.ts'

const origin = 'https://crawl.example'
const preview = 'https://site-git-x2.example'
const secret = 'b'.repeat(32)

await test('the settings learn whether a preview is protected and never see the secret', async (ctx) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, org, foreignOrg, owner, editor, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1,setup_hash=NULL,setup_until=NULL', [
    owner.subject,
  ])
  const hub = githubSimulator({ 'index.html': '<!doctype html>' })
  // Vercel built one preview, and it asks for a sign-in.
  const send: Exchange = async (request, limit) => {
    const url = new URL(request.url)
    if (url.origin === preview)
      return request.headers.get('x-vercel-protection-bypass') === secret
        ? new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
        : new Response('sign in', { status: 401 })
    const newest = url.pathname.endsWith('/deployments')
    if (newest) url.searchParams.set('sha', 'a'.repeat(40))
    const reply = await hub.send(newest ? new Request(url, request) : request, limit)
    if (!newest && !/\/deployments\/\d+\/statuses$/.test(url.pathname)) return reply
    const rows = (await reply.json()) as object[]
    return Response.json(rows.map((row) => ({ ...row, creator: { id: 35_613_825 } })))
  }
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-view-'))
  ctx.after(() => rm(directory, { recursive: true, force: true }))
  const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
  const broker = await githubBroker({ origin, epoch: t.epoch }, env, send, directory)
  const context = { origin, epoch: t.epoch, connectionKey: randomBytes(32) }
  const github = githubStoreClient(context, await listen(ctx, githubServer(broker)))
  let actor = owner
  const app = await createApp({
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
  stack.defer(() => app.close())
  const answers: string[] = []
  async function call(who: typeof owner, access: string, path: string, body?: unknown) {
    actor = who
    const reply = await app.app.request(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...{ host: 'crawl.example', origin, 'content-type': 'application/json' },
          ...{ 'x-crawl-session': digest(who.sessionId), 'x-crawl-access': access },
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    const text = await reply.text()
    answers.push(text)
    return { status: reply.status, text }
  }
  // GitHub sends the browser back. That carries the cookie, never a header of the page.
  const back = async (path: string, state: string) => {
    const reply = await app.app.request(
      new Request(origin + path + '&state=' + state, { headers: { host: 'crawl.example' } }),
    )
    const text = await reply.text()
    answers.push(text)
    assert.equal(reply.status, 303, text)
    return reply.headers.get('location') ?? ''
  }
  const forSite = async (path = '', body?: unknown, who = owner, w: WorkspaceId = a) => {
    const stamp = await site(t, who, w, 'read', (_, s) => Promise.resolve(s.stamp))
    return call(who, stamp, `/api/v1/workspaces/${w}/repository${path}`, body)
  }
  const forTeam = async (who: typeof owner, team: string) => {
    const stamp = await t.app.read(who, async (tx) => {
      const { rows } = await tx.execute(sql`SELECT app.org_info(${team}) AS value`)
      return (rows[0]?.value as { accessRevision: string } | null)?.accessRevision ?? 'none'
    })
    return call(who, stamp, `/api/v1/organizations/${team}/github`)
  }
  const stateOf = ({ status, text }: { status: number; text: string }) => {
    assert.equal(status, 200, text)
    const state = new URL((JSON.parse(text) as { url: string }).url).searchParams.get('state')
    assert.ok(state)
    return state
  }
  // Both places say the same: the website itself and the list of the organization.
  const found = async () => {
    const own = RepositoryView.parse(JSON.parse((await forSite()).text))
    const list = GithubAccounts.parse(JSON.parse((await forTeam(owner, org)).text))
    const row = list.accounts.flatMap((account) => account.sites).find((s) => s.workspaceId === a)
    assert.deepEqual(row?.preview, own.preview)
    return { revision: own.revision, seen: own.preview && [own.preview.state, own.preview.saved] }
  }
  const choose = async (access: 'pull_request' | 'merge') => {
    const { revision } = await found()
    const body = { action: 'choose', installationId: 23, repositoryId: 45, access, revision }
    const { status, text } = await forSite('', body)
    assert.equal(status, 200, text)
  }
  const protect = async (value: string | null) => {
    const { revision } = await found()
    const { status, text } = await forSite('', { action: 'protect', revision, secret: value })
    assert.equal(status, 200, text)
    RepositorySettings.parse(JSON.parse(text))
    return (await found()).seen
  }

  const setUp = await call(owner, 'none', '/api/v1/operator/github', {})
  const registered = await back('/api/v1/github/registered?code=manifestcode', stateOf(setUp))
  assert.match(registered, /github=ready$/)
  const start = await forSite('/authorize', { action: 'start' })
  const signedIn = await back('/api/v1/github/callback?code=usercode', stateOf(start))
  assert.match(signedIn, /github=choose$/)

  // Only a website that goes live depends on its preview.
  await choose('pull_request')
  assert.equal((await found()).seen, undefined)
  await choose('merge')
  assert.deepEqual((await found()).seen, ['protected', false])

  assert.deepEqual(await protect('c'.repeat(32)), ['refused', true])
  assert.deepEqual(await protect(secret), ['accepted', true])
  const { revision } = await found()
  const denied = await forSite('', { action: 'protect', revision, secret: null }, editor)
  assert.equal(denied.status, 403)
  assert.deepEqual(
    GithubAccounts.parse(JSON.parse((await forTeam(other, foreignOrg)).text)).accounts,
    [],
  )
  assert.deepEqual(await protect(null), ['protected', false])
  assert.doesNotMatch(answers.join('\n'), /b{32}|c{32}/)
})
