import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  RepositoryPublications,
  RepositoryResult,
  RepositorySettings,
  RepositoryView,
} from '@crawlfoundry/contracts/repository'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { digest, storeDocument } from '@crawlfoundry/core'
import type { ApprovedChange } from '@crawlfoundry/core/github-forge'
import { repositoryService } from '@crawlfoundry/core/repository'
import { readTaskFiles, siteProject, taskSource } from '@crawlfoundry/core/repository-change'
import { claimWork, submitResult, withdrawResult } from '@crawlfoundry/core/task-work'
import {
  approveTask,
  claimTask,
  proposeTask,
  releaseTask,
  reviewTask,
  TaskBoard,
  taskDetail,
} from '@crawlfoundry/core/tasks'
import { agents, type Principal } from '@crawlfoundry/database'
import * as store from '@crawlfoundry/database/repository'
import { createApp } from '@crawlfoundry/server/app'
import { githubBroker, githubServer } from '../../apps/server/src/github-broker.ts'
import { githubStoreClient } from '../../apps/server/src/github-runtime.ts'
import { publicationDriver } from '../../apps/server/src/publication-driver.ts'
import { listen } from '../github-broker.ts'
import { githubSimulator } from '../github-simulator.ts'
import { setup, type TestSystem } from '../setup.ts'
import { agent, fixed, site, task } from './action-agent-fixture.ts'

const origin = 'https://crawl.example'
const page = (title: string) =>
  `<!doctype html><html lang="de"><head><title>${title}</title></head><body><h1>Garten</h1></body></html>\n`
const file = 'web/index.html'
const conflict = { code: 'conflict' }
const forbidden = { code: 'forbidden' }
const invalid = { code: 'invalid_request' }

const secret = randomBytes(32).toString('hex')
async function proposer(t: TestSystem): Promise<Principal> {
  const { a, owner } = t.fixture
  await t.app.write(owner, (tx) => agents.configureAgent(tx, t.fixture.org, agent('strategist', 0)))
  const fingerprint = digest(secret)
  const [client, resource] = ['claude-desktop', origin + '/mcp']
  await site(t, owner, a, 'start', (tx) =>
    agents.issueWorkProposer(tx, {
      subject: owner.subject,
      workspaceId: a,
      channel: 'mcp',
      label: client,
      endpoint: resource,
      fingerprint,
      requestKey: randomUUID(),
      confirmedDomain: 'garten.example',
    }),
  )
  return { kind: 'mcp', digest: fingerprint, client, resource }
}

await test('a person connects a repository and one approval brings an agent change live', async (ctx) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, b, owner, editor, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1,setup_hash=NULL,setup_until=NULL', [
    owner.subject,
  ])
  const hub = githubSimulator({
    [file]: page('Alt'),
    'web/about.html': page('Über uns'),
    'web/.env': 'KEY=1',
    'web/token.html': 'x',
    '.github/workflows/ci.yml': 'on: push',
  })
  hub.state.all = true
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-store-'))
  ctx.after(() => rm(directory, { recursive: true, force: true }))
  const context = { origin, epoch: t.epoch, connectionKey: randomBytes(32) }
  const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
  const broker = () => githubBroker({ origin, epoch: t.epoch }, env, hub.send, directory)
  const github = githubStoreClient(context, await listen(ctx, githubServer(await broker())))
  let actor = owner
  let started = false
  const { connect } = github
  assert.ok(connect)
  const app = await createApp({
    db: t.app,
    origin,
    github: {
      ...github,
      connect: { ...connect, service: () => (started ? connect.service() : Promise.resolve('off')) },
    },
    auth: {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: async () => {},
      actor: () => Promise.resolve(actor),
    },
  })
  stack.defer(() => app.close())
  const stampOf = (w: WorkspaceId) => site(t, owner, w, 'read', (_, s) => Promise.resolve(s.stamp))
  const answers: string[] = []
  async function request(path: string, body?: unknown, w: WorkspaceId = a) {
    const own = await site(t, actor, w, 'read', (_, s) => Promise.resolve(s.stamp)).catch(() => null)
    const reply = await app.app.request(
      new Request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          host: 'crawl.example',
          origin,
          'content-type': 'application/json',
          'x-crawl-session': digest(actor.sessionId),
          'x-crawl-access': own ?? (await stampOf(w)),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    const text = await reply.text()
    answers.push(text)
    return { status: reply.status, text, location: reply.headers.get('location') }
  }
  const back = (path: string) =>
    app.app.request(new Request(path, { headers: { host: 'crawl.example' } }))
  const base = '/api/v1/workspaces/' + a
  const json = <T>(
    schema: { parse: (value: unknown) => T },
    reply: { status: number; text: string },
  ) => {
    assert.equal(reply.status, 200, reply.text)
    return schema.parse(JSON.parse(reply.text))
  }
  const view = async () => json(RepositoryView, await request(base + '/repository'))
  const stateOf = (url: string) => new URL(url).searchParams.get('state') ?? ''
  const urlOf = (reply: { status: number; text: string }) =>
    json({ parse: (value) => (value as { url: string }).url }, reply)
  const choice = {
    installationId: 23,
    repositoryId: 45,
    owner: 'studio',
    repo: 'site',
    baseBranch: 'main',
  }
  const connection = {
    action: 'choose',
    installationId: 23,
    repositoryId: 45,
    root: 'web',
    access: 'merge',
    revision: 0,
  }

  await ctx.test('only the operator is asked to start a missing service', async () => {
    const operator = 'UPDATE app.installation SET operator_id=$1'
    const seen = () => view().then((v) => [v.service, v.canSetUp])
    assert.deepEqual(await seen(), ['off', true])
    await t.admin.query(operator, [other.subject])
    assert.deepEqual(await seen(), ['off', false])
    await t.admin.query(operator, [owner.subject])
    started = true
  })

  await ctx.test('the operator sets GitHub up without a file, once', async () => {
    assert.deepEqual(await view().then((v) => [v.service, v.canSetUp, v.connection]), [
      'setup',
      true,
      null,
    ])
    assert.equal((await request(base + '/repository/authorize', { action: 'start' })).status, 503)
    actor = editor
    assert.equal((await request('/api/v1/operator/github', {})).status, 403)
    assert.equal((await request(base + '/repository')).status, 403)
    actor = owner
    const prepared = await request('/api/v1/operator/github', { account: 'studio', workspaceId: a })
    assert.equal(prepared.status, 200)
    const { url, manifest } = JSON.parse(prepared.text) as { url: string; manifest: string }
    assert.ok(url.startsWith('https://github.com/organizations/studio/settings/apps/new?state='))
    const { default_permissions, redirect_url } = JSON.parse(manifest) as {
      default_permissions: Record<string, string>
      redirect_url: string
    }
    assert.deepEqual(Object.keys(default_permissions).sort(), [
      'checks',
      'contents',
      'deployments',
      'metadata',
      'pull_requests',
      'statuses',
    ])
    assert.equal((await back(redirect_url + '?code=manifestcode&state=wrong')).status, 403)
    const done = await back(redirect_url + '?code=manifestcode&state=' + stateOf(url))
    assert.equal(done.status, 303)
    const install = new URL(done.headers.get('location') ?? '')
    assert.equal(install.pathname, '/apps/crawl-foundry-test/installations/new')
    assert.notEqual(stateOf(install.href), stateOf(url))
    assert.equal((await back(redirect_url + '?code=manifestcode&state=' + stateOf(url))).status, 403)
    assert.equal((await view()).service, 'ready')
    assert.equal((await request('/api/v1/operator/github', {})).status, 409)
  })

  await ctx.test('only a repository GitHub confirmed for this person can be connected', async () => {
    const callback = origin + '/api/v1/github/callback?code=usercode&state='
    actor = editor
    assert.equal((await request(base + '/repository/authorize', { action: 'start' })).status, 403)
    actor = owner
    assert.equal((await request(base + '/repository', connection)).status, 404)
    const start = () => request(base + '/repository/authorize', { action: 'start' }).then(urlOf)
    const stolen = stateOf(await start())
    actor = other
    assert.equal((await back(callback + stolen)).status, 403)
    actor = owner
    const state = stateOf(await start())
    assert.equal((await back(callback + stolen)).status, 403)
    const returned = await back(callback + state)
    assert.equal(returned.status, 303)
    assert.match(returned.headers.get('location') ?? '', /github=choose$/)
    assert.equal((await back(callback + state)).status, 403)
    // Nobody can bring names, a branch or a project GitHub did not list.
    const direct = { ...choice, action: 'connect', revision: 0, root: 'web', access: 'merge' }
    for (const [status, forged] of [
      [404, { repositoryId: 46 }],
      [400, { baseBranch: 'dev' }],
      [400, { access: 'read' }],
      [403, direct],
    ] as const) {
      const body = forged === direct ? direct : { ...connection, ...forged }
      assert.equal((await request(base + '/repository', body)).status, status)
    }
    const saved = json(RepositorySettings, await request(base + '/repository', connection))
    assert.deepEqual(
      { ...choice, ...saved.connection },
      {
        ...choice,
        organizationId: t.fixture.org,
        workspaceId: a,
        revision: 1,
        root: 'web',
        access: 'merge',
      },
    )
    assert.ok(saved.connection)
    const listed = await t.app.read(owner, (tx) => store.githubAccounts(tx, t.fixture.org, a))
    assert.equal(listed?.accounts.find((row) => row.installationId === 23)?.state, 'all')
    assert.deepEqual(listed?.projects.map((row) => row.repositoryId).sort(), [45, 47])
    const second = { ...saved.connection, repositoryId: 47, repo: 'news' }
    await assert.rejects(github.integration.forge.readVersion(second), forbidden)
    await assert.rejects(
      github.integration.forge.readVersion({ ...saved.connection, workspaceId: b }),
      forbidden,
    )
    assert.equal((await request(base + '/repository', connection)).status, 409)
    assert.match((await request(base + '/repository/check', {})).text, /"reachable":true/)
    // Installing for more repositories returns through a fresh sign-in.
    const add = await request(base + '/repository/authorize', { action: 'start', add: true })
    const login = new URL(urlOf(add))
    assert.equal(login.searchParams.get('prompt'), 'select_account')
    const install = await back(callback + (login.searchParams.get('state') ?? ''))
    assert.match(
      install.headers.get('location') ?? '',
      /^https:\/\/github\.com\/apps\/crawl-foundry-test\/installations\/new\?/,
    )
    const signIn = await back(origin + '/api/v1/github/installed?installation_id=999')
    assert.match(signIn.headers.get('location') ?? '', /^https:\/\/github\.com\/login\/oauth\/authorize/)
    assert.equal(hub.writes.length, 0)
  })

  await ctx.test('revocation and a narrower selection never redirect the website', async () => {
    const { connection: saved } = await view()
    assert.ok(saved)
    const read = () => github.integration.forge.readVersion(saved)
    const refresh = async () => {
      const url = urlOf(await request(base + '/repository/authorize', { action: 'start' }))
      const reply = await back(origin + '/api/v1/github/callback?code=usercode&state=' + stateOf(url))
      assert.match(reply.headers.get('location') ?? '', /github=choose$/)
    }
    await read()
    hub.state.revoked = true
    await assert.rejects(read())
    hub.state.revoked = false
    hub.state.all = false
    hub.state.removed = true
    await refresh()
    const listed = await t.app.read(owner, (tx) => store.githubAccounts(tx, t.fixture.org, a))
    assert.equal(listed?.accounts.find((row) => row.installationId === 23)?.state, 'ready')
    await assert.rejects(read())
    assert.equal((await view()).connection?.repositoryId, 45)
    assert.equal(hub.writes.length, 0)
    hub.state.removed = false
    hub.state.all = true
    await refresh()
  })

  const source = await proposer(t)
  const service = repositoryService(t.app, github.integration)
  let clock = Date.now()
  const driver = publicationDriver(t.app, service, { interval: 3_600_000, now: () => clock })
  stack.defer(() => driver.close())
  const drive = async () => {
    clock += 3_600_000
    await driver.run()
  }
  // The agent holds the task, reads the page and hands in its new content.
  async function work(title: string) {
    const { id } = await task(t, a)
    const claimed = await claimTask(t.app, source, a, {
      packageId: id,
      requestId: randomUUID(),
      ...fixed.fixedModel,
    })
    assert.ok(claimed.runId && claimed.generation)
    const claim = { runId: claimed.runId, generation: claimed.generation, packageId: id }
    const read = (extra: object = {}) =>
      taskSource(t.app, source, a, github.reader, { ...claim, ...extra })
    const { base } = await read()
    const { files } = await read({ base, paths: [file] })
    const before = /<title>(.*)<\/title>/.exec(files[0]?.content ?? '')?.[1] ?? ''
    const proposal = {
      ...claim,
      requestId: randomUUID(),
      summary: 'Neuer Titel',
      instruction: {
        steps: ['Titel ändern'],
        pages: [{ url: 'https://garten.example/', before, after: title }],
      },
      change: { base, files: [{ path: file, content: page(title) }] },
    }
    const propose = async (extra: object = {}) =>
      proposeTask(t.app, source, a, { ...proposal, ...extra })
    const act = async (body: unknown) => json(RepositoryResult, await request(base_(id), body))
    return { id, claim, read, proposal, propose, act }
  }
  const base_ = (id: PackageId) => base + '/tasks/' + id + '/repository'
  async function approved(title: string) {
    const w = await work(title)
    await w.propose()
    const { runId, generation } = w.claim
    await releaseTask(t.app, source, a, { runId, generation, outcome: 'released' })
    const { proposalId } = await w.act({ action: 'status' })
    const review = () => w.act({ action: 'review', proposalId })
    const approve = async () => {
      const { review: ticket } = await review()
      assert.ok(ticket)
      return w.act({ action: 'approve', token: ticket.token, confirmed: true })
    }
    return { ...w, proposalId, review, approve }
  }
  // What the plan shows for one task, without contacting GitHub.
  const board = async (id: PackageId) => {
    const down = hub.state.down
    hub.state.down = true
    const { publications } = json(RepositoryPublications, await request(base + '/publications'))
    hub.state.down = down
    return publications.find((item) => item.packageId === id)
  }
  // The column of the plan. Only a change found on the live website is done.
  const column = async (id: PackageId) => {
    const { tasks } = json(TaskBoard, await request(base + '/tasks'))
    return tasks.find((item) => item.packageId === id)?.lane
  }
  const later = (id: PackageId) =>
    t.admin.query(
      `UPDATE data.repository_publication r SET merged_at=merged_at-3600000 FROM data.change_proposal c
       WHERE c.id=r.proposal_id AND c.package_id=$1`,
      [id],
    )
  const steps = async (id: PackageId, summary: string) =>
    (
      await t.admin.query('SELECT 1 FROM data.task_step WHERE package_id=$1 AND summary=$2', [
        id,
        summary,
      ])
    ).rowCount

  await ctx.test('an agent reads and proposes files but never reaches GitHub', async () => {
    const w = await work('Neu')
    assert.deepEqual((await w.read()).paths, ['web/about.html', file])
    await assert.rejects(taskSource(t.app, owner, a, github.reader, w.claim), forbidden)
    await assert.rejects(taskSource(t.app, source, b, github.reader, w.claim))
    await assert.rejects(w.read({ runId: randomUUID() }), conflict)
    await assert.rejects(w.read({ repositoryId: 47 }))
    await assert.rejects(w.read({ base: w.proposal.change.base, paths: ['web/build/run.js'] }), invalid)
    for (const path of ['../x.html', '.github/workflows/ci.yml', 'web/.env', 'other/index.html'])
      await assert.rejects(
        w.propose({ change: { ...w.proposal.change, files: [{ path, content: 'x' }] } }),
      )
    await assert.rejects(
      w.propose({
        change: { ...w.proposal.change, files: [{ path: 'other/index.html', content: 'x' }] },
      }),
      invalid,
    )
    const kept = await t.admin.query('SELECT 1 FROM data.change_proposal WHERE package_id=$1', [w.id])
    assert.equal(kept.rowCount, 0)
    assert.equal((await w.propose()).status, 'ready')
    assert.equal((await w.propose()).status, 'same')
    // The same through the tools an outside agent really calls.
    const call = async (method: string, params: object) => {
      const reply = await app.app.request(
        new Request(origin + '/mcp', {
          method: 'POST',
          headers: {
            host: 'crawl.example',
            authorization: 'Bearer ' + secret,
            'x-crawl-client': 'claude-desktop',
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'mcp-protocol-version': '2025-11-25',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }),
      )
      const text = await reply.text()
      assert.equal(reply.status, 200, text)
      return text
    }
    assert.match(await call('tools/list', {}), /"task_source"/)
    const listed = await call('tools/call', { name: 'task_source', arguments: w.claim })
    assert.match(listed, /web\/about\.html/)
    assert.doesNotMatch(listed, /token\.html|\.env|ci\.yml|"isError":true/)
    const again = await call('tools/call', { name: 'task_propose', arguments: w.proposal })
    assert.match(again, /"status":"same"/)
    const files = [{ path: file, content: page('Heimlich') }]
    await assert.rejects(w.propose({ change: { ...w.proposal.change, files } }), conflict)
    assert.equal(hub.writes.length, 0)
  })

  await ctx.test('the approval names every change the agent did not mention', async () => {
    const w = await work('Garten zeigen')
    const content = page('Garten zeigen').replace('<h1>Garten</h1>', '<h1>Garten</h1>\n<p>Rabatt</p>')
    await w.propose({ change: { ...w.proposal.change, files: [{ path: file, content }] } })
    const { proposalId } = await w.act({ action: 'status' })
    const { review } = await w.act({ action: 'review', proposalId })
    assert.equal(review?.rest?.length, 1)
    assert.equal(review.rest[0]?.path, file)
    assert.match(review.rest[0].after, /<p>Rabatt<\/p>/)
    assert.doesNotMatch(review.rest[0].before, /Rabatt/)
    assert.equal(hub.writes.length, 0)
  })

  await ctx.test('an own connection hands in files for the same approval', async () => {
    const { id } = await task(t, a)
    const read = (held: string, selected = {}) =>
      readTaskFiles(t.app, editor, a, github.reader, held, selected)
    await assert.rejects(read(id), conflict)
    assert.equal((await siteProject(t.app, editor, a))?.root, 'web')
    assert.equal(await siteProject(t.app, owner, b), null)
    await assert.rejects(siteProject(t.app, other, a))
    const { runId } = await claimWork(t.app, editor, a, id, { key: randomUUID() })
    const { base } = await read(id)
    const { files } = await read(runId, { base, paths: [file] })
    assert.equal(files[0]?.path, file)
    await assert.rejects(readTaskFiles(t.app, owner, a, github.reader, runId), conflict)
    const key = randomUUID()
    const submit = (path: string, content = page('Eigener Titel')) =>
      submitResult(t.app, editor, a, runId, {
        kind: 'instruction',
        summary: 'Eigener Titel',
        briefVersion: 1,
        body: { steps: ['Titel ändern'], pages: [] },
        change: { base, files: [{ path, content }] },
        key,
      })
    await assert.rejects(submit('other/index.html'), invalid)
    await assert.rejects(submit(file, 'password: "geheim1234"'), invalid)
    const { status, proposalId, content } = await submit(file)
    assert.equal(status, 'ready')
    assert.equal(content.state, 'unchecked')
    assert.equal(content.reason, 'no_facts')
    assert.deepEqual(await submit(file), { status: 'same', proposalId, content })
    const act = async (body: unknown) => json(RepositoryResult, await request(base_(id), body))
    const { review, state } = await act({ action: 'review', proposalId })
    assert.ok(review?.token)
    assert.equal(state, 'review')
    assert.deepEqual(review.content, content)
    // Looking at a result does not hold it back.
    await withdrawResult(t.app, editor, a, id, proposalId)
    const kept = await t.admin.query('SELECT 1 FROM data.change_files WHERE proposal_id=$1', [
      proposalId,
    ])
    assert.equal(kept.rowCount, 0)
    assert.equal(hub.writes.length, 0)
  })

  await ctx.test('one approval leads to one pull request, one merge and one live event', async () => {
    hub.state.checks = 'pending'
    hub.state.preview = false
    const f = await approved('Garten kaufen')
    assert.equal((await f.act({ action: 'status' })).state, 'open')
    const review = await f.review()
    assert.deepEqual([review.files, review.review?.checks, review.pullNumber], [1, false, null])
    assert.deepEqual(review.review?.rest, [])
    assert.equal(hub.writes.length, 0)
    actor = editor
    assert.equal(
      (await request(base_(f.id), { action: 'review', proposalId: f.proposalId })).status,
      403,
    )
    actor = owner
    const foreign = '/api/v1/workspaces/' + b + '/tasks/' + f.id + '/repository'
    assert.equal((await request(foreign, { action: 'status' }, b)).status, 403)
    const token = review.review?.token ?? ''
    const approval = { action: 'approve', token, confirmed: true }
    assert.equal((await request(base_(f.id), { ...approval, token: 'a'.repeat(43) })).status, 409)
    const both = await Promise.all([request(base_(f.id), approval), request(base_(f.id), approval)])
    assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 409])
    assert.deepEqual(hub.writes, ['tree', 'commit', 'branch', 'pull'])

    await drive()
    const waiting = await f.act({ action: 'status' })
    assert.deepEqual([waiting.state, waiting.reason], ['draft', 'waiting'])
    assert.equal(waiting.pullUrl, 'https://github.com/studio/site/pull/1')
    hub.state.checks = 'success'
    assert.equal((await f.act({ action: 'reconcile' })).reason, 'waiting')
    hub.state.preview = true
    hub.state.previewReadable = false
    const unreadable = await f.act({ action: 'reconcile' })
    assert.deepEqual([unreadable.state, unreadable.reason], ['draft', 'preview'])
    assert.equal(hub.count('merge'), 0)
    hub.state.previewReadable = true
    await drive()
    assert.equal((await f.act({ action: 'status' })).state, 'merged')
    assert.equal(hub.main()[file], page('Garten kaufen'))
    assert.equal(hub.main()['.github/workflows/ci.yml'], 'on: push')
    assert.equal((await f.act({ action: 'reconcile' })).reason, 'deployment')
    hub.state.deployed = true
    assert.equal((await f.act({ action: 'reconcile' })).reason, 'recheck')
    assert.equal(await steps(f.id, 'Live site rechecked'), 0)
    hub.publish()
    await Promise.all([drive(), driver.run()])
    await drive()
    assert.equal((await f.act({ action: 'reconcile' })).state, 'verified')
    assert.equal(await steps(f.id, 'Live site rechecked'), 1)
    assert.deepEqual([hub.count('pull'), hub.count('merge')], [1, 1])
    const left = await t.admin.query(
      'SELECT 1 FROM data.change_files f JOIN data.change_proposal c ON c.id=f.proposal_id WHERE c.package_id=$1 AND f.files IS NOT NULL',
      [f.id],
    )
    assert.equal(left.rowCount, 0)
  })

  await ctx.test(
    'failed checks and a wrong preview end the approval with a visible reason',
    async () => {
      hub.state.deployed = false
      const f = await approved('Garten planen')
      assert.equal((await f.approve()).state, 'draft')
      hub.state.checks = 'failure'
      await drive()
      const failed = await f.act({ action: 'status' })
      assert.deepEqual([failed.state, failed.reason], ['stale', 'checks'])
      hub.state.checks = 'success'
      hub.state.previewShows = 'main'
      assert.equal((await f.review()).reason, 'preview')
      hub.state.previewShows = 'head'
      const pulls = hub.count('pull')
      assert.equal((await f.approve()).state, 'draft')
      await drive()
      assert.equal((await f.act({ action: 'status' })).state, 'merged')
      assert.equal(hub.count('pull'), pulls)
      hub.publish()
      await drive()
      assert.equal((await f.act({ action: 'status' })).state, 'verified')
    },
  )

  await ctx.test('a lost answer from GitHub never repeats a pull request or merge', async () => {
    const f = await approved('Garten pflegen')
    const [pulls, merges] = [hub.count('pull'), hub.count('merge')]
    const { review } = await f.review()
    hub.state.lose = 'pull'
    const token = review?.token
    await f.act({ action: 'approve', token, confirmed: true })
    hub.state.lose = 'merge'
    for (let round = 0; round < 4; round++) await drive()
    assert.equal((await f.act({ action: 'status' })).state, 'merged')
    assert.deepEqual([hub.count('pull'), hub.count('merge')], [pulls + 1, merges + 1])
    hub.publish()
    await drive()
    assert.equal(await steps(f.id, 'Live site rechecked'), 1)
  })

  await ctx.test('a refusal by GitHub ends the approval and a new one starts over', async () => {
    const f = await approved('Garten gießen')
    const ended = async () => {
      const item = await board(f.id)
      return [item?.stage, item?.reason, item?.canApprove, item?.waitsForPerson]
    }
    hub.state.refuse = 'pull'
    assert.equal((await f.approve()).reason, 'rejected')
    assert.deepEqual(await ended(), ['stopped', 'rejected', true, true])
    hub.state.refuse = 'merge'
    assert.equal((await f.approve()).state, 'draft')
    await drive()
    assert.deepEqual(await ended(), ['stopped', 'rejected', true, true])
    hub.state.refuse = null
    assert.equal((await f.approve()).state, 'draft')
    await drive()
    assert.equal((await board(f.id))?.stage, 'merged')
    hub.publish()
    await drive()
    assert.equal((await board(f.id))?.stage, 'live')
  })

  await ctx.test('an unanswered write ends with its approval once no pull request exists', async () => {
    const f = await approved('Garten fegen')
    hub.state.lose = 'branch'
    assert.deepEqual(await f.approve().then((r) => [r.state, r.reason]), ['draft_pending', 'unknown'])
    await assert.rejects(f.review())
    assert.equal((await f.act({ action: 'recover' })).reason, 'unknown')
    await t.admin.query(
      "UPDATE data.repository_publication SET expires_at=$1,access_stamp='another' WHERE state='draft_pending'",
      [Date.now() - 120_000],
    )
    assert.deepEqual(await f.act({ action: 'reconcile' }).then((r) => [r.state, r.reason]), [
      'stale',
      'expired',
    ])
    assert.equal((await f.approve()).state, 'draft')
    await drive()
    hub.publish()
    await drive()
    assert.equal((await board(f.id))?.stage, 'live')
  })

  await ctx.test('a merged change is confirmed after the connection was renewed', async () => {
    const f = await approved('Garten zeigen')
    hub.state.deployed = false
    assert.equal((await f.approve()).state, 'draft')
    await drive()
    assert.equal((await board(f.id))?.stage, 'merged')
    const url = await request(base + '/repository/authorize', { action: 'start' }).then(urlOf)
    await back(origin + '/api/v1/github/callback?code=usercode&state=' + stateOf(url))
    const { revision } = await view()
    json(RepositorySettings, await request(base + '/repository', { ...connection, revision }))
    assert.equal((await f.act({ action: 'reconcile' })).stage, 'merged')
    hub.publish()
    await drive()
    assert.equal((await board(f.id))?.stage, 'live')
  })

  await ctx.test('a merge is not live until the website shows it', async () => {
    hub.state.deployed = false
    const f = await approved('Garten gießen')
    assert.deepEqual([(await board(f.id))?.stage, (await board(f.id))?.canApprove], ['ready', true])
    assert.equal((await board(f.id))?.waitsForPerson, true)
    assert.ok((await board(f.id))?.summary)
    assert.equal(await column(f.id), 'live')
    actor = editor
    assert.deepEqual([(await board(f.id))?.stage, (await board(f.id))?.canApprove], ['ready', false])
    actor = other
    assert.notEqual((await request(base + '/publications')).status, 200)
    actor = owner
    // The host did not publish the current version, so the person hears it first.
    assert.equal((await f.review()).review?.publishes, false)
    hub.state.deployed = true
    const { review } = await f.review()
    assert.equal(review?.publishes, true)
    await f.act({ action: 'approve', token: review.token, confirmed: true })
    assert.equal((await board(f.id))?.stage, 'in_progress')
    assert.equal((await board(f.id))?.waitsForPerson, false)
    const old = hub.state.live
    hub.state.deployed = false
    await drive()
    const merged = await board(f.id)
    assert.deepEqual([merged?.stage, merged?.canApprove, merged?.checkedAt], ['merged', false, null])
    assert.match(merged?.pullUrl ?? '', /studio\/site\/pull\/\d+$/)
    await later(f.id)
    assert.equal((await board(f.id))?.stage, 'not_live')
    assert.equal((await board(f.id))?.waitsForPerson, true)
    assert.equal(await column(f.id), 'live')
    const missing = await f.act({ action: 'reconcile' })
    assert.deepEqual([missing.stage, missing.reason], ['not_live', 'deployment'])
    // Published, but visitors still get the cached page.
    hub.publish()
    hub.state.cached = old
    const cached = await f.act({ action: 'reconcile' })
    assert.deepEqual([cached.stage, cached.reason], ['not_live', 'cache'])
    assert.equal(await steps(f.id, 'Live site rechecked'), 0)
    hub.state.cached = null
    // The page is the evidence, even when the host reports nothing to GitHub.
    hub.state.deployed = false
    const live = await f.act({ action: 'reconcile' })
    assert.equal(live.stage, 'live')
    const shown = await board(f.id)
    assert.equal(shown?.stage, 'live')
    assert.equal(await column(f.id), 'done')
    assert.equal(shown.checkedAt, (await f.act({ action: 'status' })).checkedAt)
    assert.equal(await steps(f.id, 'Live site rechecked'), 1)
  })

  await ctx.test('a merge or an end on GitHub itself arrives here', async () => {
    hub.state.checks = 'pending'
    const merges = hub.count('merge')
    const number = async (id: PackageId) => (await board(id))?.pullNumber ?? 0
    const outside = await approved('Garten düngen')
    assert.equal((await outside.approve()).state, 'draft')
    hub.byHand(await number(outside.id), 'squash')
    await drive()
    assert.equal((await board(outside.id))?.stage, 'merged')
    assert.equal(await steps(outside.id, 'Merged on GitHub, awaiting deployment'), 1)
    hub.publish()
    await drive()
    assert.equal((await board(outside.id))?.stage, 'live')

    const closed = await approved('Garten umgraben')
    assert.equal((await closed.approve()).state, 'draft')
    hub.byHand(await number(closed.id), 'close')
    await drive()
    const ended = await board(closed.id)
    assert.deepEqual([ended?.stage, ended?.reason, ended?.canApprove], ['stopped', 'closed', false])
    assert.equal((await closed.review()).reason, 'closed')

    // Merged on GitHub long after the approval here had ended.
    const late = await approved('Garten ernten')
    assert.equal((await late.approve()).state, 'draft')
    hub.state.checks = 'failure'
    await drive()
    const failed = await board(late.id)
    assert.deepEqual([failed?.stage, failed?.reason, failed?.canApprove], ['stopped', 'checks', true])
    hub.byHand(failed?.pullNumber ?? 0, 'squash')
    assert.equal((await late.act({ action: 'reconcile' })).stage, 'merged')
    hub.publish()
    assert.equal((await late.act({ action: 'reconcile' })).stage, 'live')
    assert.equal(hub.count('merge'), merges)
    hub.state.checks = 'success'
  })

  await ctx.test('GitHub silence changes nothing and a moved page needs new work', async () => {
    const unrelated = await approved('Garten mieten')
    const moved = await approved('Garten erben')
    hub.push({ 'web/about.html': page('Team') })
    hub.state.deployed = false
    const writes = hub.writes.length
    hub.state.down = true
    const silent = await request(base_(moved.id), { action: 'review', proposalId: moved.proposalId })
    assert.equal(silent.status, 503)
    assert.equal((await moved.act({ action: 'status' })).state, 'open')
    hub.state.down = false
    // Work elsewhere in the repository does not void a waiting proposal.
    assert.equal((await unrelated.approve()).state, 'draft')
    await drive()
    assert.equal((await unrelated.act({ action: 'status' })).state, 'merged')
    assert.equal(hub.main()['web/about.html'], page('Team'))
    const gone = await moved.review()
    assert.deepEqual([gone.state, gone.reason], ['stale', 'revision'])
    assert.equal(hub.writes.length, writes + 6)
    hub.publish()
    await drive()
  })

  await ctx.test('a connection for proposals only opens pull requests and never merges', async () => {
    // Another level is a new connection of the same confirmed project.
    const reconnect = async (access: string) => {
      const url = await request(base + '/repository/authorize', { action: 'start' }).then(urlOf)
      await back(origin + '/api/v1/github/callback?code=usercode&state=' + stateOf(url))
      const { revision } = await view()
      const next = { ...connection, access, revision }
      return json(RepositorySettings, await request(base + '/repository', next)).connection
    }
    hub.state.checks = 'pending'
    hub.state.deployed = false
    const before = await approved('Garten verleihen')
    const { review } = await before.review()
    const allowed = { action: 'approve', token: review?.token, confirmed: true }
    assert.equal((await before.act(allowed)).state, 'draft')
    const { connection: previous } = await view()
    assert.equal(previous?.access, 'merge')
    const { rows } = await t.admin.query<{ change: ApprovedChange }>(
      `SELECT jsonb_build_object('action','merge','operationKey',r.operation_key,'runId',c.run_id,
         'base',r.base_sha,'head',r.head_sha,'diffDigest',r.diff_digest,'pullNumber',r.pull_number,
         'expiresAt',r.expires_at,'proposal',jsonb_build_object('packageId',c.package_id,
         'proposalId',c.id,'digest',r.proposal_digest)) AS change
       FROM data.repository_publication r JOIN data.change_proposal c ON c.id=r.proposal_id
       WHERE c.package_id=$1 AND r.state='draft'`,
      [before.id],
    )
    const [earlier] = rows
    assert.ok(earlier)
    const [pulls, merges] = [hub.count('pull'), hub.count('merge')]
    assert.equal((await reconnect('pull_request'))?.access, 'pull_request')
    hub.state.checks = 'success'

    // The earlier approval allowed the merge. Neither its token, the background
    // run nor a caller with the previous connection can use it anymore.
    assert.equal((await request(base_(before.id), allowed)).status, 409)
    await drive()
    await request(base_(before.id), { action: 'reconcile' })
    const { forge } = github.integration
    const yes = () => Promise.resolve(true)
    for (const access of ['merge', 'pull_request'] as const)
      await assert.rejects(forge.applyApproved({ ...previous, access }, earlier.change, yes), forbidden)
    assert.equal(hub.count('merge'), merges)

    const f = await approved('Garten tauschen')
    const seen = await f.review()
    assert.deepEqual([seen.access, seen.review?.publishes], ['pull_request', null])
    assert.ok(seen.review?.content)
    const draft = await f.act({ action: 'approve', token: seen.review?.token, confirmed: true })
    assert.deepEqual([draft.state, draft.stage], ['draft', 'on_github'])
    for (let round = 0; round < 3; round++) await drive()
    for (const action of ['reconcile', 'recover', 'status'])
      assert.equal((await f.act({ action })).stage, 'on_github')
    // The database refuses the step by itself, even with valid evidence.
    const forced = await site(t, owner, a, 'start', async (tx, s) => {
      const c = await store.read(tx, s, f.id)
      assert.ok(c?.publication?.current)
      return store.move(tx, s, c, { state: 'merge_pending', previewId: 1 })
    })
    assert.equal(forced, false)
    // An outside agent cannot decide at all.
    await assert.rejects(service.act(source, a, f.id, { action: 'reconcile' }), forbidden)
    assert.deepEqual([hub.count('pull'), hub.count('merge')], [pulls + 1, merges])

    // Allowing it later does not reach back to what was approved as a proposal.
    assert.equal((await reconnect('merge'))?.access, 'merge')
    await drive()
    await request(base_(f.id), { action: 'reconcile' })
    assert.equal(hub.count('merge'), merges)

    // A person merges on GitHub. The website is still checked.
    assert.equal((await reconnect('pull_request'))?.access, 'pull_request')
    const g = await approved('Garten verschenken')
    assert.equal((await g.approve()).stage, 'on_github')
    hub.byHand(hub.pulls.length, 'squash')
    await drive()
    assert.equal((await g.act({ action: 'status' })).state, 'merged')
    hub.publish()
    await drive()
    assert.equal((await g.act({ action: 'status' })).state, 'verified')
    assert.equal(hub.count('merge'), merges)
    await reconnect('merge')
  })

  await ctx.test('only a person can override the exact findings of the current review', async () => {
    const note = async (content: string) =>
      storeDocument(t.app, owner, a, {
        id: DocumentId.parse(randomUUID()),
        version: null,
        title: 'Garten',
        maximumCents: 0,
        body: {
          kind: 'note',
          category: 'fact',
          chamber: 'client',
          reviewed: true,
          content,
          origin: null,
          tags: [],
        },
      })
    await note('Unser Garten hat 10 Bäume.')
    const f = await approved('Unser Team hat 15 Gärtner.')
    const before = (await f.review()).review
    assert.ok(before)
    assert.equal(before.content.state, 'clear')
    assert.equal(before.content.reason, 'unlinked')
    assert.ok(before.content.unproven.some((hit) => hit.page === file))
    const fact = await storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      title: 'Team',
      maximumCents: 0,
      body: {
        kind: 'note',
        category: 'fact',
        chamber: 'client',
        reviewed: true,
        content: 'Unser Team hat 12 Gärtner.',
        origin: null,
        tags: [],
      },
    })
    const approve = { action: 'approve', confirmed: true, override: true } as const
    const writes = hub.writes.length
    const path = base_(f.id)
    assert.equal((await request(path, { ...approve, token: before.token })).status, 409)
    const { review } = await f.review()
    assert.ok(review)
    assert.equal(review.content.reason, 'conflict')
    assert.equal(review.content.checksum, before.content.checksum)
    assert.deepEqual(
      review.content.conflicts.map((hit) => hit.page),
      ['https://garten.example/', file],
    )
    assert.equal(review.content.conflicts[0]?.fact.documentId, fact.id)
    const token = review.token
    const refused = await request(path, { action: 'approve', confirmed: true, token })
    assert.equal(refused.status, 409)
    assert.equal((JSON.parse(refused.text) as { error: string }).error, 'content_conflict')
    await assert.rejects(service.act(source, a, f.id, { ...approve, token }), forbidden)
    assert.equal(await steps(f.id, 'Content override'), 0)
    assert.equal(hub.writes.length, writes)
    assert.equal((await f.act({ ...approve, token })).state, 'draft')
    assert.equal(await steps(f.id, 'Content override'), 1)
    await note('Die Werkstatt hat 5 Fenster.')
    assert.equal((await f.act({ action: 'reconcile' })).state, 'merged')
    hub.publish()
    assert.equal((await f.act({ action: 'reconcile' })).state, 'verified')
    assert.equal(await steps(f.id, 'Content override'), 1)

    const next = await approved('Unser Team hat 12 Gärtner.')
    assert.equal((await next.approve()).state, 'draft')
    // The matching fact is no longer valid, just as on the day after validUntil.
    await storeDocument(t.app, owner, a, {
      id: fact.id,
      version: fact.version,
      title: 'Team',
      maximumCents: 0,
      body: {
        kind: 'note',
        category: 'fact',
        chamber: 'client',
        reviewed: true,
        content: 'Unser Team hat 12 Gärtner.',
        origin: null,
        tags: [],
        validUntil: '2020-01-01',
      },
    })
    const paused = await next.act({ action: 'reconcile' })
    assert.deepEqual([paused.state, paused.reason], ['stale', 'content'])
    assert.equal((await board(next.id))?.canApprove, true)
    assert.equal((await next.approve()).state, 'draft')
    assert.equal((await next.act({ action: 'reconcile' })).state, 'merged')
    hub.publish()
    assert.equal((await next.act({ action: 'reconcile' })).state, 'verified')
  })

  await ctx.test(
    'an ended connection stops every open step and leaves nothing at the broker',
    async () => {
      hub.state.checks = 'pending'
      hub.state.deployed = false
      const manual = await approved('Garten 2027')
      const f = await approved('Garten teilen')
      assert.equal((await f.approve()).state, 'draft')
      hub.state.checks = 'success'
      const merges = hub.count('merge')
      const { revision } = await view()
      const ended = await request(base + '/repository', { action: 'disconnect', revision })
      assert.equal(json(RepositorySettings, ended).connection, null)
      const { revision: current, briefVersion } = await taskDetail(t.app, owner, a, manual.id)
      const choice = { proposalId: manual.proposalId, revision: current, briefVersion }
      const { content, key, expiresAt } = await reviewTask(t.app, owner, a, manual.id, choice)
      assert.deepEqual(
        content.unproven.map((hit) => hit.page),
        ['https://garten.example/'],
      )
      const decision = await approveTask(t.app, owner, a, manual.id, {
        target: 'result',
        ...choice,
        key,
        expiresAt,
      })
      assert.equal(decision.status, 'approved')
      await drive()
      assert.equal(hub.count('merge'), merges)
      assert.equal((await request(base_(f.id), { action: 'status' })).status, 403)
      const stored = JSON.parse(await readFile(join(directory, 'github.json'), 'utf8')) as {
        app: { appId: number }
        bindings: unknown[]
      }
      assert.deepEqual([stored.app.appId, stored.bindings.length], [78, 0])
    },
  )

  await ctx.test('an approval never outlives the session of its approver', async () => {
    const url = await request(base + '/repository/authorize', { action: 'start' }).then(urlOf)
    await back(origin + '/api/v1/github/callback?code=usercode&state=' + stateOf(url))
    const { revision } = await view()
    json(RepositorySettings, await request(base + '/repository', { ...connection, revision }))
    hub.state.checks = 'pending'
    hub.state.deployed = false
    const f = await approved('Garten ruhen lassen')
    assert.equal((await f.approve()).state, 'draft')
    hub.state.checks = 'success'
    const merges = hub.count('merge')
    await t.admin.query('DELETE FROM auth.session WHERE id=$1', [owner.sessionId])
    await drive()
    assert.equal(hub.count('merge'), merges)
  })

  await ctx.test('a restart keeps the app and no answer ever held a secret', async () => {
    const again = githubStoreClient(context, await listen(ctx, githubServer(await broker())))
    assert.equal(await again.connect?.service(), 'ready')
    const nowhere = githubStoreClient(context, join(directory, 'missing.sock'))
    assert.equal(await nowhere.connect?.service(), 'off')
    for (const secret of [...hub.secrets, 'token0']) assert.ok(!answers.join('').includes(secret))
    const steps = await t.admin.query<{ text: string }>('SELECT s::text AS text FROM data.task_step s')
    for (const secret of hub.secrets) assert.ok(!steps.rows.some((s) => s.text.includes(secret)))
  })
})
