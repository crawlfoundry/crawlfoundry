import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { starterPath } from '@crawlfoundry/contracts/computer'
import { fakeSmtp } from '../smtp.ts'
import { setup } from '../setup.ts'
import { agentRequests, connectionRequests } from './route-access-agents.ts'
import { people, signIn, undoing, type Person } from './route-access-fixture.ts'
import { routeObjects } from './route-access-objects.ts'
import { requests, type RouteRequest } from './route-access-requests.ts'
import { accessServer } from './route-access-server.ts'
import { expiredComparisons } from './route-access-study.ts'
import { gaps, table, unfinished } from './route-access-table.ts'

// Every route the server registers, asked by everyone who can stand in front of it. The
// expectations are in route-access-table.ts, one valid request per route is in
// route-access-requests.ts. Writes run to their end and are rolled back.

type Reply = { status: number; error: string }

const rows = new Map(table.flatMap((row) => row.routes.map((key) => [key, row.who] as const)))
const routeOf = (key: string) => key.replace(/ \(.+\)$/, '')
const refused = (reply: Reply) => [401, 403, 404].includes(reply.status)
// An answer from behind the check, also "conflict" or "unavailable". An invalid request
// proves nothing and an error even less.
const passed = (reply: Reply) => !refused(reply) && reply.status !== 400 && reply.status !== 500
const show = (reply: Reply) => String(reply.status) + (reply.error && ' ' + reply.error)
// The sample site is reserved. The public address for comparison belongs to another site.
// Both checks run only after write access has been established.
const reservedAddress = (key: string, reply: Reply) =>
  (key === 'POST site/crawls' || key === 'POST site/content/check-address') &&
  show(reply) === '400 invalid_request'

async function webFiles(servers: AsyncDisposableStack) {
  const { path } = servers.use(await mkdtempDisposable(join(tmpdir(), 'cf-routes-')))
  await mkdir(join(path, 'assets'))
  await mkdir(join(path, 'displays', 'compact'), { recursive: true })
  await writeFile(join(path, 'index.html'), 'shell')
  await writeFile(join(path, starterPath.slice(1)), 'starter')
  await writeFile(join(path, 'assets', 'app.js'), 'app')
  const list = [{ name: 'chart', shows: [], calls: [] }]
  await writeFile(join(path, 'displays', 'index.json'), JSON.stringify(list))
  await writeFile(join(path, 'displays', 'chart.html'), 'full')
  await writeFile(join(path, 'displays', 'compact', 'chart.html'), 'compact')
  await writeFile(join(path, 'displays', 'compact', 'other.html'), 'unlisted')
  return path
}

await test('access to every route', async (ctx) => {
  await using t = await setup()
  const sessions = await signIn(t)
  const { db, state } = undoing(t.app)
  // Closed before the database, also after a failure. An open server keeps the process alive.
  await using servers = new AsyncDisposableStack()
  const full = await accessServer(t, db, sessions, 'full', await webFiles(servers))
  servers.defer(() => full.close())
  const objects = await routeObjects(t, sessions, full.send)
  // Chat is off by default. A switched-off chat would refuse everybody alike.
  await t.admin.query('UPDATE app.installation SET local_chat=$1,local_chat_version=1', [
    { endpoint: { host: '127.0.0.1', port: 11434, model: 'garden' }, contextTokens: 128000 },
  ])
  await t.admin.query('UPDATE app.organization SET chat_settings=$2 WHERE id=$1', [
    t.fixture.org,
    {
      ...{ enabled: true, fast: 'local', deep: 'local', retentionDays: 90 },
      ...{ conversationCents: 100, organizationMonthlyCents: 2000, version: 1, localVersion: 1 },
    },
  ])
  const connect = await accessServer(t, db, sessions, 'connect')
  servers.defer(() => connect.close())
  const cloud = await accessServer(t, db, sessions, 'cloud')
  servers.defer(() => cloud.close())
  const profiles = [full, connect, cloud]
  await using smtp = await fakeSmtp()
  const samples = { ...agentRequests(), ...connectionRequests(objects), ...requests(objects, smtp.port) }
  const offers = await expiredComparisons(t, sessions)
  const registered = new Set(profiles.flatMap((server) => server.routes))
  // Path parameters are taken by name from the prepared objects.
  const named = Object.fromEntries(
    Object.entries(objects).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )

  async function ask(who: Person, key: string, more: RouteRequest = {}): Promise<Reply> {
    const route = routeOf(key)
    const server = profiles.find((candidate) => candidate.routes.includes(route))
    assert.ok(server, route)
    const sample = samples[key]
    const request = { ...sample, ...more, at: { ...named, ...sample?.at } }
    const previewId = offers.get(who)
    if (previewId && /^POST site\/documents\/comparisons\/(start|retry|own)$/.test(route))
      request.body = { ...(request.body as object), previewId }
    // A user sees the first HTTP response. Do not retry a server error here.
    return server.ask(who, route, request)
  }

  await ctx.test('public files serve the same static content and only listed displays', async () => {
    for (const who of [null, sessions.foreign, sessions.owner]) {
      for (const [url, content] of [
        ['/', 'shell'],
        ['/assets/app.js', 'app'],
        [starterPath, 'starter'],
        ['/displays/compact/chart', 'compact'],
      ] as const) {
        const reply = await full.send(who, 'GET', url)
        assert.equal(reply.status, 200, url)
        assert.equal(reply.text, content, url)
      }
      assert.equal((await full.send(who, 'GET', '/displays/compact/other')).status, 404)
    }
  })

  await ctx.test('even the operator cannot use local chat in Cloud', async () => {
    for (const method of ['GET', 'POST']) {
      const key = method + ' /api/v1/operator/providers/local-chat'
      assert.equal((await cloud.ask('operator', key, samples[key])).status, 403)
    }
  })

  await ctx.test('only Cloud exposes the extra path for the same managed script', async () => {
    const base = '/api/website-analytics/'
    const alias = base + 'managed/script'
    const original = await cloud.send(null, 'GET', base + 'script')
    const extra = await cloud.send(null, 'GET', alias)
    assert.equal(original.status, 200)
    assert.match(original.text, /crawlFoundryConsent/)
    assert.deepEqual(extra, original)
    assert.equal((await cloud.send(null, 'POST', alias)).status, 404)
    assert.equal((await full.send(null, 'GET', alias)).status, 404)
  })

  await ctx.test('each registered route has one row and no row is left over', () => {
    const known = new Set([...rows.keys()].map(routeOf))
    assert.deepEqual(
      [...registered].filter((route) => !known.has(route)),
      [],
      'routes without a row in route-access-table.ts',
    )
    assert.deepEqual(
      [...known].filter((route) => !registered.has(route)),
      [],
      'rows for routes that no longer exist',
    )
    const listed = table.flatMap((row) => row.routes)
    assert.deepEqual(
      listed.filter((key, index) => listed.indexOf(key) !== index),
      [],
      'routes with two rows',
    )
    for (const key of [...Object.keys(samples), ...Object.keys(gaps), ...unfinished])
      assert.ok(rows.has(key), key + ' has no row')
  })

  // A route behind an option of the server would otherwise stay out of sight.
  await ctx.test('the server under test offers every route of the source', () => {
    const paths = [...registered].map((route) =>
      route
        .replace(/^\S+ /, '')
        .replace(/^site\//, '/api/v1/workspaces/:workspaceId/')
        .replace(/^team(?=\/|$)/, '/api/v1/organizations/:organizationId'),
    )
    const written = globSync('apps/server/src/**/*.ts')
      // The simulated checkout pages exist in the disposable demo only.
      // The Connect relay is a service of its own without people and roles. It admits signed
      // requests only, see connect-relay.test.ts in tests/fast and tests/db.
      .filter((file) => !/(?:payment-demo|connect-relay)\.ts$/.test(file))
      .flatMap((file) => [
        ...readFileSync(file, 'utf8').matchAll(/\.(?:get|post|put|patch|delete|all)\(\s*'(\/[^'*]*)'/g),
      ])
      .map((found) => (found[1] ?? '').replace(/\/$/, ''))
    assert.deepEqual(
      written.filter((path) => !paths.some((known) => known.endsWith(path))),
      [],
    )
  })

  const replies = new Map<string, Map<Person, Reply>>()
  const offered = [...rows.keys()].filter((key) => registered.has(routeOf(key)))
  async function askAll(key: string) {
    const found = new Map<Person, Reply>()
    replies.set(key, found)
    // One after the other, so nobody waits for the same rows.
    for (const who of people) found.set(who, await ask(who, key))
  }
  for (const key of offered.filter((name) => samples[name]?.kept)) await askAll(key)
  state.keep = false
  const waiting = offered.filter((key) => !samples[key]?.kept)
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let key = waiting.shift(); key; key = waiting.shift()) await askAll(key)
    }),
  )

  await ctx.test('only the operator can provision a saved payment account', async () => {
    const key = 'POST /api/v1/operator/payments/command'
    const body = { action: 'provision', id: randomUUID(), version: 1 }
    for (const who of people) {
      const reply = await ask(who, key, { body })
      if (who === 'operator') assert.equal(reply.status, 200)
      else assert.ok(refused(reply), who + ' ' + show(reply))
    }
  })

  await ctx.test('only the operator sees invalid model filters', async () => {
    const key = 'GET /api/v1/operator/providers/models'
    for (const query of ['', '?kind=unknown', '?kind=openai&extra=1']) {
      for (const who of people) {
        const reply = await ask(who, key, { query })
        if (who === 'operator') assert.equal(show(reply), '400 invalid_request')
        else assert.deepEqual(reply, replies.get(key)?.get(who))
      }
    }
  })

  await ctx.test('everyone is refused or admitted as the table says', () => {
    const wrong: string[] = []
    for (const [key, found] of replies) {
      const who = rows.get(key) ?? []
      for (const [person, reply] of found) {
        if (unfinished.includes(key) && reply.status === 500) continue
        const gap = gaps[key]?.who.includes(person) ?? false
        const expected = who.includes(person) !== gap
        // Without anyone to admit, a wrong secret may also be an invalid request.
        if (
          expected
            ? passed(reply) || reservedAddress(key, reply)
            : refused(reply) || (!who.length && reply.status === 400)
        )
          continue
        wrong.push(
          `${key}: ${person} should ${expected ? 'get past the check' : 'be refused'}, got ${show(reply)}` +
            (gap ? ' (listed in gaps)' : ''),
        )
      }
    }
    assert.deepEqual(wrong, [])
    assert.deepEqual(
      unfinished.filter((key) => [...(replies.get(key)?.values() ?? [])].every((r) => r.status !== 500)),
      [],
      'these work now, take them out of unfinished',
    )
  })

  // These lists answer everyone who reads the website, only their content differs.
  await ctx.test('Lesen sees no purchases', async () => {
    const lists: [string, string][] = [
      ['site/keywords/orders', objects.keywordOrderId],
      ['site/keyword-discovery/runs/1/orders', objects.discoveryOrderId],
      ['site/evaluations/orders', objects.evaluationOrderId],
    ]
    for (const [path, id] of lists) {
      const seen = await Promise.all(
        [sessions.editor, sessions.reader].map((who) => full.send(who, 'GET', path)),
      )
      assert.deepEqual(
        seen.map((reply) => [reply.status, reply.text.includes(id)]),
        [
          [200, true],
          [200, false],
        ],
        path,
      )
    }
  })

  await ctx.test('only public routes answer without a sign-in', () => {
    const open: string[] = []
    for (const [key, found] of replies) {
      const who = rows.get(key) ?? []
      const reply = found.get('guest')
      if (who.length && !who.includes('guest') && reply?.status !== 401)
        open.push(key + ': ' + (reply ? show(reply) : 'not asked'))
    }
    assert.deepEqual(open, [])
  })

  await ctx.test('machines get in with their own key only', async () => {
    const mcp = {
      Accept: 'application/json, text/event-stream',
      'X-Crawl-Client': 'claude-desktop',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/list',
    }
    const keys: [string, string, Record<string, string>?][] = [
      ['POST /api/v1/computer/beat', objects.computerKey],
      ['POST /api/v1/computer/runs/:runId/tools', objects.computerKey],
      ['POST /api/v1/computer/runs/:runId/end', objects.computerKey],
      ['GET /api/v1/workspace-binding', objects.readerToken, { 'X-Crawl-Client': 'reader' }],
      ['POST /mcp', objects.proposerToken, mcp],
    ]
    for (const [key, secret, headers] of keys) {
      const present = (value: string) =>
        ask('guest', key, { bare: true, headers: { ...headers, Authorization: 'Bearer ' + value } })
      const right = await present(secret)
      const wrong = await present(secret.replace(/.{8}$/, '00000000'))
      // An unknown run is only looked up for a known computer.
      assert.ok(passed(right) || right.status === 404, `${key} with its key: ${show(right)}`)
      assert.equal(wrong.status, 401, `${key} with a wrong key: ${show(wrong)}`)
    }
  })

  await ctx.test('the agent source changes only for an owner who runs the installation', async () => {
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [sessions.owner.subject])
    const key = 'PUT team/agents/source'
    const reply = await ask('owner', key)
    assert.ok(passed(reply), show(reply))
    assert.equal((await ask('admin', key)).status, 403)
  })
})
