import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  GithubAccounts,
  GithubGuest,
  GithubInviteLink,
  GithubRemoved,
  RepositorySettings,
  RepositoryView,
} from '@crawlfoundry/contracts/repository'
import { digest, Fault } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import { sql } from 'drizzle-orm'
import { removalDriver } from '../../apps/server/src/github-driver.ts'
import { githubBroker, githubServer } from '../../apps/server/src/github-broker.ts'
import type { Exchange } from '../../apps/server/src/github-runtime-http.ts'
import { githubStoreClient } from '../../apps/server/src/github-runtime.ts'
import { listen } from '../github-broker.ts'
import { githubSimulator } from '../github-simulator.ts'
import { setup } from '../setup.ts'
import { site } from './action-agent-fixture.ts'

const origin = 'https://crawl.example'

// Two accounts on top of the small GitHub: a person and the organization of a client.
function twoAccounts() {
  const hub = githubSimulator({ 'index.html': '<!doctype html>' })
  const state = {
    listed: [23, 31],
    everything: false,
    silent: false,
    ended: [] as number[],
    // The person at GitHub manages another project of the first account.
    colleague: false,
  }
  const names = new Map([
    [23, { login: 'studio', type: 'User', id: 45, name: 'site' }],
    [31, { login: 'client', type: 'Organization', id: 61, name: 'website' }],
  ])
  const send: Exchange = async (request, limit) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/user/installations')
      return Response.json({
        installations: state.listed.map((id) => ({
          id,
          app_id: 78,
          account: names.get(id),
          repository_selection: state.everything ? 'all' : 'selected',
          suspended_at: null,
        })),
      })
    const listing = /^\/user\/installations\/(\d+)\/repositories$/.exec(pathname)
    if (listing) {
      const known = names.get(Number(listing[1]))!
      if (state.everything && new URL(request.url).searchParams.get('page') === '1')
        return Response.json({
          repositories: Array.from({ length: 100 }, (_, i) => ({
            id: 1000 + i,
            full_name: 'client/other-' + i,
            name: 'other-' + i,
            default_branch: 'main',
            archived: false,
            permissions: { admin: false },
          })),
        })
      const row = state.colleague ? { ...known, id: 46, name: 'shop' } : known
      return Response.json({
        repositories: [
          {
            id: row.id,
            homepage: 'https://www.garten.example/path?private=ignored',
            updated_at: '2026-01-02T00:00:00Z',
            full_name: row.login + '/' + row.name,
            name: row.name,
            default_branch: 'main',
            archived: false,
            permissions: { admin: true },
          },
          ...(state.everything
            ? [
                {
                  id: 62,
                  full_name: 'client/internal',
                  name: 'internal',
                  default_branch: 'main',
                  archived: false,
                  permissions: { admin: true },
                },
              ]
            : []),
        ],
      })
    }
    if (request.method === 'DELETE') {
      if (state.silent) throw new Error('GitHub is down')
      state.ended.push(Number(pathname.split('/').at(-1)))
      return new Response(null, { status: 204 })
    }
    return hub.send(request, limit)
  }
  return { state, send }
}

await test('several GitHub accounts from sign-in to removal', async (ctx) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, c, org, foreignOrg, owner, editor, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1,setup_hash=NULL,setup_until=NULL', [
    owner.subject,
  ])
  const hub = twoAccounts()
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-accounts-'))
  ctx.after(() => rm(directory, { recursive: true, force: true }))
  const context = { origin, epoch: t.epoch, connectionKey: randomBytes(32) }
  const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
  const broker = await githubBroker({ origin, epoch: t.epoch }, env, hub.send, directory)
  const github = githubStoreClient(context, await listen(ctx, githubServer(broker)))
  let actor: typeof owner | null = owner
  const start = async (service: typeof github) => {
    const next = await createApp({
      db: t.app,
      origin,
      github: service,
      auth: {
        login: () => Promise.resolve([]),
        logout: () => Promise.resolve([]),
        renewed: () => [],
        close: async () => {},
        actor: () => (actor ? Promise.resolve(actor) : Promise.reject(new Fault('unauthorized'))),
      },
    })
    stack.defer(() => next.close())
    return next
  }
  let app = await start(github)
  const card = (who: Principal, team: string) =>
    t.app.read(who, async (tx) => {
      const { rows } = await tx.execute(sql`SELECT app.org_info(${team}) AS value`)
      return rows[0]?.value as { accessRevision: string; revision: number } | null
    })
  async function call(path: string, body?: unknown, extra: Record<string, string> = {}) {
    const reply = await app.app.request(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { host: 'crawl.example', origin, 'content-type': 'application/json', ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    return { reply, status: reply.status, text: await reply.text() }
  }
  const session = (who: typeof owner, access: string | undefined) => {
    actor = who
    return { 'x-crawl-session': digest(who.sessionId), 'x-crawl-access': access ?? 'none' }
  }
  const forSite = async (who: typeof owner, w: WorkspaceId, path: string, body?: unknown) => {
    const stamp = await site(t, who, w, 'read', (_, s) => Promise.resolve(s.stamp))
    return call(`/api/v1/workspaces/${w}/repository${path}`, body, session(who, stamp))
  }
  const forTeam = async (who: typeof owner, team: string, path = '', body?: unknown) =>
    call(
      `/api/v1/organizations/${team}/github${path}`,
      body,
      session(who, (await card(who, team))?.accessRevision),
    )
  const parsed = <T>(
    schema: { parse: (v: unknown) => T },
    { status, text }: { status: number; text: string },
  ) => {
    assert.equal(status, 200, text)
    return schema.parse(JSON.parse(text))
  }
  const remove = async (id: number, sites: string[]) =>
    forTeam(owner, org, `/${id}/remove`, { revision: (await card(owner, org))?.revision, sites })
  const accounts = async (who = owner, team: string = org) =>
    parsed(GithubAccounts, await forTeam(who, team))
  const urlOf = ({ status, text }: { status: number; text: string }) => {
    assert.equal(status, 200, text)
    return new URL((JSON.parse(text) as { url: string }).url)
  }
  const stateOf = (url: URL) => url.searchParams.get('state') ?? ''
  const back = async (path: string, cookie = '') => {
    const { reply } = await call(path, undefined, cookie ? { cookie } : {})
    return { status: reply.status, to: reply.headers.get('location') ?? '' }
  }
  // GitHub names itself in every return from a sign-in.
  const iss = '&iss=' + encodeURIComponent('https://github.com/login/oauth')
  const signedIn = (state: string, cookie = '') =>
    back('/api/v1/github/callback?code=usercode&state=' + state + iss, cookie)
  const signIn = async (who: typeof owner, w: WorkspaceId, extra: object = {}) =>
    signedIn(stateOf(urlOf(await forSite(who, w, '/authorize', { action: 'start', ...extra }))))
  const stored = async () => JSON.parse(await readFile(join(directory, 'github.json'), 'utf8')) as object

  const setupApp = async (customer = false) => {
    const stamp = await site(t, owner, a, 'read', (_, s) => Promise.resolve(s.stamp))
    const body = { workspaceId: a, from: 'settings', customer }
    const request = await call('/api/v1/operator/github', body, session(owner, stamp))
    return back('/api/v1/github/registered?code=manifestcode&state=' + stateOf(urlOf(request)))
  }
  // What a person sees in the browser: always a page, never a bare error.
  const navigate = async (path: string, extra: Record<string, string> = {}) => {
    const { reply } = await call(path, undefined, { 'sec-fetch-mode': 'navigate', ...extra })
    assert.equal(reply.status, 303)
    return reply.headers.get('location') ?? ''
  }
  const settings = '/o/studio-nord/settings/github?github='
  const fromSettings = async (add: boolean) =>
    urlOf(await forSite(owner, a, '/authorize', { action: 'start', from: 'settings', add }))
  const installing = (url: URL) => {
    assert.equal(
      url.origin + url.pathname,
      'https://github.com/apps/crawl-foundry-test/installations/new',
    )
    return stateOf(url)
  }

  await ctx.test('an operator without a website comes back to the operator window', async () => {
    // An installation of its own, where no app exists yet.
    const own = await mkdtemp(join(tmpdir(), 'cf-gh-operator-'))
    ctx.after(() => rm(own, { recursive: true, force: true }))
    const broker = await githubBroker({ origin, epoch: t.epoch }, env, hub.send, own)
    const shared = app
    app = await start(githubStoreClient(context, await listen(ctx, githubServer(broker))))
    const register = async (who: typeof owner) =>
      call('/api/v1/operator/github', {}, session(who, undefined))
    assert.equal((await register(other)).status, 403)
    const made = '/api/v1/github/registered?code=manifestcode&state='
    const state = stateOf(urlOf(await register(owner)))
    actor = other
    assert.notEqual((await back(made + state)).status, 303)
    actor = owner
    const next = stateOf(urlOf(await register(owner)))
    assert.equal((await back(made + next)).to, '/admin/providers/github?github=ready')
    assert.equal(await navigate(made + 'unknown'), '/?github=failed')
    app = shared
  })

  await ctx.test(
    'creating the app leads through installation and one sign-in to the settings',
    async () => {
      const install = installing(new URL((await setupApp()).to))
      const setup = '/api/v1/github/installed?installation_id=23&setup_action=install&state=' + install
      actor = other
      assert.equal((await back(setup)).status, 403)
      actor = owner
      const login = new URL((await back(setup)).to)
      assert.equal(login.searchParams.get('redirect_uri'), origin + '/api/v1/github/callback')
      assert.equal((await back(setup)).status, 403)
      const state = stateOf(login)
      assert.notEqual(state, install)
      assert.equal((await signedIn(state)).to, settings + 'choose')
      assert.equal((await signedIn(state)).status, 403)
      assert.equal((await accounts()).accounts.length, 2)
    },
  )

  await ctx.test('a second attempt with an app that is installed nowhere still connects', async () => {
    hub.state.listed = []
    const login = await fromSettings(true)
    const install = installing(new URL((await signedIn(stateOf(login))).to))
    hub.state.listed = [23, 31]
    const setup = '/api/v1/github/installed?installation_id=23&setup_action=install&state=' + install
    const again = new URL((await back(setup)).to)
    // The person just signed in, so GitHub does not ask for a login again.
    assert.equal(again.searchParams.has('prompt'), false)
    assert.equal((await signedIn(stateOf(again))).to, settings + 'choose')
  })

  await ctx.test('GitHub returns without a state from its own settings', async () => {
    const update = '/api/v1/github/installed?installation_id=23&setup_action=update'
    installing(new URL((await signedIn(stateOf(await fromSettings(true)))).to))
    actor = other
    assert.equal(await navigate(update), '/?github=saved')
    actor = owner
    const login = new URL(await navigate(update))
    assert.equal(login.pathname, '/login/oauth/authorize')
    // Without an open step nothing is linked and nobody is sent on.
    assert.equal(await navigate(update), settings + 'saved')
    assert.equal((await signedIn(stateOf(login))).to, settings + 'choose')
    // Somebody without an account here, such as a customer weeks after the link.
    actor = null
    assert.equal(await navigate(update), '/github/share?github=saved')
    assert.equal(await navigate(update + '&state=unknown'), '/?github=failed')
    actor = owner
    installing(new URL((await signedIn(stateOf(await fromSettings(true)))).to))
    const request = '/api/v1/github/installed?setup_action=request'
    assert.equal(await navigate(request), settings + 'requested')
    assert.equal(await navigate(update), settings + 'saved')
  })

  await ctx.test('every failed return ends in the settings with its reason', async () => {
    const callback = '/api/v1/github/callback?code=usercode&state='
    const cancelled = stateOf(await fromSettings(false))
    const cancel = '/api/v1/github/callback?error=access_denied&state=' + cancelled + iss
    assert.equal(await navigate(cancel + '&next=https://other.example'), settings + 'cancelled')
    assert.equal(await navigate(callback + cancelled + iss), settings + 'failed')
    for (const forged of ['&iss=https://other.example', iss + iss, iss + '&code=second']) {
      const state = stateOf(await fromSettings(false))
      assert.equal(await navigate(callback + state + forged), settings + 'failed')
      assert.equal((await signedIn(state)).status, 403)
    }
    assert.equal(await navigate(callback + 'unknown' + iss), '/?github=failed')
    // The number in the address is a hint. GitHub has to list it for this person.
    const install = installing(new URL((await signedIn(stateOf(await fromSettings(true)))).to))
    const foreign = '/api/v1/github/installed?installation_id=999&state=' + install
    const login = new URL(await navigate(foreign))
    assert.equal((await signedIn(stateOf(login))).to, settings + 'empty')
  })

  await ctx.test('one sign-in lists both accounts, the server names the project', async () => {
    assert.match((await signIn(owner, a)).to, /\/actions\/setup\?github=choose$/)
    const view = await accounts()
    assert.deepEqual(
      view.accounts.map((row) => [row.account, row.state]),
      [
        ['client', 'ready'],
        ['studio', 'ready'],
      ],
    )
    assert.deepEqual(
      view.projects.map((row) => row.repo),
      ['website', 'site'],
    )
    const choose = { action: 'choose', installationId: 23, access: 'pull_request', revision: 0 }
    assert.equal((await forSite(owner, a, '', { ...choose, repositoryId: 99 })).status, 404)
    assert.equal((await forSite(owner, a, '', { ...choose, repositoryId: 45, repo: 'x' })).status, 400)
    const connect = { owner: 'studio', repo: 'site', baseBranch: 'main', root: '' }
    const direct = { ...choose, ...connect, repositoryId: 45, action: 'connect' }
    assert.equal((await forSite(owner, a, '', direct)).status, 403)
    const saved = parsed(
      RepositorySettings,
      await forSite(owner, a, '', { ...choose, repositoryId: 45 }),
    )
    assert.deepEqual(
      [saved.connection?.owner, saved.connection?.repo, saved.connection?.access],
      ['studio', 'site', 'pull_request'],
    )
    assert.match(
      (await signIn(owner, a, { from: 'settings' })).to,
      /^https:\/\/crawl\.example\/o\/[^/]+\/settings\/github\?github=choose$|^\/o\/[^/]+\/settings\/github\?github=choose$/,
    )
  })

  await ctx.test('another account starts with the choice of a login and ends in the list', async () => {
    const start = urlOf(await forSite(owner, a, '/authorize', { action: 'start', add: true }))
    assert.equal(start.searchParams.get('prompt'), 'select_account')
    const install = new URL((await signedIn(stateOf(start))).to)
    assert.equal(install.pathname, '/apps/crawl-foundry-test/installations/new')
    const again = await back('/api/v1/github/installed?installation_id=31&state=' + stateOf(install))
    const last = await signedIn(stateOf(new URL(again.to)))
    assert.match(last.to, /github=choose$/)
  })

  await ctx.test('a colleague with other projects takes nothing away', async () => {
    await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
    const choose = { action: 'choose', installationId: 23, repositoryId: 45, access: 'pull_request' }
    // No website uses the project now. Only the confirmation of the owner is left.
    parsed(RepositorySettings, await forSite(owner, a, '', { action: 'disconnect', revision: 1 }))
    hub.state.listed = [23]
    hub.state.colleague = true
    assert.match((await signIn(editor, a)).to, /github=choose$/)
    const names = async (who: typeof owner) => (await accounts(who)).projects.map((row) => row.repo)
    assert.deepEqual(await names(owner), ['website', 'shop', 'site'])
    assert.deepEqual(await names(editor), ['shop'])
    assert.equal((await forSite(editor, a, '', { ...choose, revision: 2 })).status, 404)
    const connected = await forSite(owner, a, '', { ...choose, revision: 2 })
    assert.equal(parsed(RepositorySettings, connected).connection?.repo, 'site')
    // The editor manages this website and changes it without confirming the project.
    const changed = await forSite(editor, a, '', { ...choose, access: 'merge', revision: 3 })
    assert.equal(parsed(RepositorySettings, changed).connection?.access, 'merge')
    // Both lists end what the last person no longer sees.
    hub.state.colleague = false
    await signIn(editor, a)
    assert.deepEqual(await names(owner), ['website', 'site'])
    assert.doesNotMatch(JSON.stringify(await stored()), /"shop"/)
    hub.state.listed = [23, 31]
  })

  await ctx.test('an account belongs to one organization', async () => {
    assert.match((await signIn(other, c)).to, /github=taken$/)
    assert.deepEqual((await accounts(other, foreignOrg)).accounts, [])
    assert.deepEqual((await accounts(other, foreignOrg)).projects, [])
    const stranger = await forTeam(other, org)
    assert.ok([403, 404].includes(stranger.status), stranger.text)
    assert.doesNotMatch(stranger.text, /studio|client/)
    const project = { installationId: 23, repositoryId: 45, access: 'pull_request', revision: 0 }
    assert.equal((await forSite(other, c, '', { ...project, action: 'choose' })).status, 404)
    const { revision } = (await card(owner, org))!
    const denied = await forTeam(editor, org, '/23/remove', { revision, sites: [] })
    assert.ok([403, 404].includes(denied.status), denied.text)
  })

  await ctx.test('a removal ends the account here at once and on GitHub', async () => {
    assert.equal((await remove(31, [a])).status, 409)
    hub.state.silent = true
    assert.equal(parsed(GithubRemoved, await remove(31, [])).state, 'ending')
    const ending = (await accounts()).accounts.find((row) => row.installationId === 31)
    assert.equal(ending?.state, 'ending')
    hub.state.silent = false
    assert.equal(parsed(GithubRemoved, await remove(31, [])).state, 'ended')
    assert.deepEqual(hub.state.ended, [31])
    assert.deepEqual(
      (await accounts()).accounts.map((row) => row.account),
      ['studio'],
    )
    assert.doesNotMatch(JSON.stringify(await stored()), /"client"/)
  })

  await ctx.test('a customer shares a project without an account here', async () => {
    hub.state.listed = [31]
    const page = '/api/v1/public/github'
    const invite = await forSite(owner, a, '/invite', { action: 'create' })
    const link = new URL(parsed(GithubInviteLink, invite).url ?? '')
    assert.equal(link.pathname, '/github/share')
    const secret = link.hash.slice(1)
    actor = null
    assert.equal((await call(page, { secret: randomBytes(32).toString('base64url') })).status, 404)
    assert.equal((await call(page, {})).status, 404)
    const entered = await call(page, { secret })
    const guest = parsed(GithubGuest, entered)
    assert.deepEqual([guest.domain, guest.state], ['garten.example', 'open'])
    assert.equal(entered.reply.headers.get('referrer-policy'), 'no-referrer')
    assert.doesNotMatch(entered.text, new RegExp([org, a, owner.subject].join('|')))
    const header = entered.reply.headers.get('set-cookie') ?? ''
    assert.match(header, /HttpOnly/)
    assert.match(header, /Secure/)
    let cookie = header.split(';')[0]!
    assert.equal((await call(page + '/start', {})).status, 404)
    const walk = async () => {
      const install = urlOf(await call(page + '/start', {}, { cookie }))
      assert.equal((await back('/api/v1/github/installed?state=' + stateOf(install))).status, 401)
      const step = await back(
        '/api/v1/github/installed?installation_id=31&state=' + stateOf(install),
        cookie,
      )
      const state = stateOf(new URL(step.to))
      assert.equal((await signedIn(state)).status, 401)
      assert.equal((await signedIn(state, cookie)).to, '/github/share')
      return parsed(GithubGuest, await call(page, {}, { cookie }))
    }
    const seen = async () => parsed(GithubGuest, await call(page, {}, { cookie })).state
    const again = stateOf(urlOf(await call(page + '/start', {}, { cookie })))
    const broken = '/api/v1/github/installed?state=' + again
    assert.equal(await navigate(broken, { cookie }), '/github/share')
    assert.equal(await seen(), 'failed')
    // The number belongs to another account than the only one GitHub lists.
    const elsewhere = '/api/v1/github/installed?installation_id=23&setup_action=update'
    const login = new URL(await navigate(elsewhere, { cookie }))
    assert.equal((await signedIn(stateOf(login), cookie)).to, '/github/share')
    assert.equal(await seen(), 'empty')
    // An opened link that this server no longer knows never leads to the sign-in page.
    const old = { cookie: 'cf_github_guest=' + 'x'.repeat(43) }
    assert.equal(await navigate('/api/v1/github/callback?code=x&state=y', old), '/github/share')
    hub.state.everything = true
    const pending = await walk()
    assert.equal(pending.state, 'all')
    assert.deepEqual(
      pending.projects?.map((row) => row.repositoryId),
      [61, 62],
    )
    assert.equal((await call(page, { repositoryId: 45 }, { cookie })).status, 403)
    const accepted = parsed(GithubGuest, await call(page, { repositoryId: 61 }, { cookie }))
    assert.deepEqual(
      [accepted.state, accepted.account, accepted.projects],
      ['shared', 'client', undefined],
    )
    assert.equal((await call(page, { repositoryId: 62 }, { cookie })).status, 404)
    hub.state.everything = false
    assert.equal((await call(page, { secret })).status, 404)
    const view = await accounts()
    assert.equal(view.accounts.find((row) => row.account === 'client')?.state, 'all')
    assert.deepEqual(
      view.projects.filter((row) => row.owner === 'client').map((row) => row.repo),
      ['website'],
    )
    const project = view.projects.find((row) => row.repositoryId === 61)
    assert.equal(project?.homepageHost, 'www.garten.example')
    assert.equal(project?.updatedAt, Date.parse('2026-01-02T00:00:00Z'))
    assert.doesNotMatch(JSON.stringify(await stored()), /internal|private=ignored/)
    assert.deepEqual(view.links, [])

    // A selected installation still completes directly on return from GitHub.
    const next = await forSite(owner, a, '/invite', { action: 'create' })
    const fresh = new URL(parsed(GithubInviteLink, next).url ?? '').hash.slice(1)
    actor = null
    const reopened = await call(page, { secret: fresh })
    cookie = (reopened.reply.headers.get('set-cookie') ?? '').split(';')[0]!
    assert.deepEqual(await walk().then((row) => [row.state, row.account]), ['shared', 'client'])
    assert.equal((await call(page, { secret: fresh })).status, 404)
  })

  await ctx.test('an unfinished removal ends without a person once GitHub answers', async () => {
    const names = async () => (await accounts()).accounts.map((row) => row.account).sort()
    const removals = removalDriver(t.app, github.connect!.release)
    actor = owner
    hub.state.silent = true
    assert.equal(parsed(GithubRemoved, await remove(31, [])).state, 'ending')
    await removals.run()
    assert.deepEqual(await names(), ['client', 'studio'])
    hub.state.silent = false
    await removals.run()
    await removals.close()
    assert.deepEqual(await names(), ['studio'])
    assert.deepEqual(hub.state.ended, [31, 31])
  })

  // The database comes back, the volume with the keys does not.
  await ctx.test('a restore without the keys names the reason and deletes nothing', async () => {
    const view = async () => parsed(RepositoryView, await forSite(owner, a, ''))
    const states = async () => (await accounts()).accounts.map((row) => [row.account, row.state])
    const before = await view()
    assert.ok(before.connection)
    assert.deepEqual([before.service, before.lost], ['ready', undefined])
    assert.deepEqual(await states(), [['studio', 'ready']])

    // Not turned on yet: nobody can tell what is missing, so nothing is called lost.
    app = await start(githubStoreClient(context, join(directory, 'missing.sock')))
    const off = await view()
    assert.deepEqual([off.service, off.canSetUp, off.lost], ['off', true, undefined])
    assert.deepEqual(await states(), [['studio', 'ready']])

    const empty = await mkdtemp(join(tmpdir(), 'cf-gh-restored-'))
    ctx.after(() => rm(empty, { recursive: true, force: true }))
    const fresh = await githubBroker({ origin, epoch: t.epoch }, env, hub.send, empty)
    const service = githubStoreClient(context, await listen(ctx, githubServer(fresh)))
    app = await start(service)
    const restored = await view()
    assert.deepEqual([restored.service, restored.canSetUp, restored.lost], ['setup', true, true])
    assert.deepEqual(restored.connection, before.connection)
    assert.deepEqual(await states(), [['studio', 'lost']])
    // An agent hands in an instruction only. Nothing reaches GitHub with the old number.
    const asked = service.reader.listFiles(before.connection)
    await assert.rejects(asked, { code: 'not_found' })
    const versions = service.integration.forge.readVersion(before.connection)
    await assert.rejects(versions, { code: 'forbidden' })

    // The new app alone brings no connection back. A person confirms each website.
    assert.equal((await setupApp(true)).to, settings + 'invite')
    assert.deepEqual([(await view()).service, (await view()).lost], ['ready', true])
    await assert.rejects(service.reader.listFiles(before.connection), { code: 'not_found' })
    assert.deepEqual(await states(), [['studio', 'lost']])
    hub.state.listed = [23]
    // The app is installed already. GitHub would only show its settings, so the sign-in is enough.
    assert.match((await signIn(owner, a, { add: true })).to, /github=choose$/)
    assert.deepEqual(await states(), [['studio', 'ready']])
    assert.equal((await view()).lost, true)
    const { installationId, repositoryId, access } = before.connection
    const choose = { action: 'choose', installationId, repositoryId, access, revision: before.revision }
    parsed(RepositorySettings, await forSite(owner, a, '', choose))
    const after = await view()
    assert.deepEqual([after.connection?.repo, after.lost], [before.connection.repo, undefined])
  })
})
