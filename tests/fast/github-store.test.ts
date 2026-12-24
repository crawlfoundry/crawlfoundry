import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { githubBroker } from '../../apps/server/src/github-broker.ts'
import type { Exchange } from '../../apps/server/src/github-runtime-http.ts'
import { githubSimulator } from '../github-simulator.ts'

const forbidden = { code: 'forbidden' }

// The service of an installation with one GitHub account. `sees` names the
// projects of whoever signs in next.
async function service(t: TestContext) {
  const hub = githubSimulator({ 'index.html': '<!doctype html>' })
  const state = { sees: [45], meanwhile: null as (() => Promise<unknown>) | null }
  const send: Exchange = async (request, limit) => {
    const { pathname } = new URL(request.url)
    if (request.method === 'DELETE') return new Response(null, { status: 204 })
    if (pathname === '/user/installations/23/repositories')
      return Response.json({
        repositories: state.sees.map((id) => ({
          id,
          full_name: 'studio/' + (id === 45 ? 'site' : 'shop'),
          name: id === 45 ? 'site' : 'shop',
          default_branch: 'main',
          archived: false,
          permissions: { admin: true },
        })),
      })
    const { meanwhile } = state
    if (meanwhile && pathname.startsWith('/repos/')) {
      state.meanwhile = null
      await meanwhile()
    }
    return hub.send(request, limit)
  }
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-store-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const context = { origin: 'https://crawl.example', epoch: randomUUID() }
  const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
  let broker = await githubBroker(context, env, send, directory)
  const perform = (order: Parameters<typeof broker.perform>[0]) =>
    broker.perform(order, () => Promise.resolve(false), AbortSignal.timeout(20_000))
  await perform({ op: 'register', code: 'manifestcode' })
  const organizationId = OrganizationId.parse(randomUUID())
  const connection = {
    organizationId,
    workspaceId: WorkspaceId.parse(randomUUID()),
    installationId: 23,
    repositoryId: 45,
    owner: 'studio',
    repo: 'site',
    baseBranch: 'main',
    root: '',
    access: 'pull_request' as const,
    revision: 1,
  }
  const file = join(directory, 'github.json')
  return {
    state,
    connection,
    // Somebody signs in at GitHub. The answer keeps the listed projects.
    signIn: async (person: string, sees: number[], team = organizationId) => {
      state.sees = sees
      const listed = { op: 'choices' as const, actorId: person, verifier: 'v'.repeat(43) }
      const { grant } = (await perform({ ...listed, code: 'usercode' })) as { grant: string }
      return () =>
        perform({
          op: 'share',
          actorId: person,
          person,
          grant,
          organizationId: team,
          installations: [23],
        })
    },
    perform,
    bind: (change: object = {}) => perform({ op: 'bind', connection: { ...connection, ...change } }),
    release: () => perform({ op: 'release', organizationId, installationId: 23 }),
    stored: () => readFile(file, 'utf8'),
    // The file of an installation from before there were lists of projects.
    restart: async (change: (stored: Record<string, unknown>) => void) => {
      const stored = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
      change(stored)
      await writeFile(file, JSON.stringify(stored), { mode: 0o600 })
      broker = await githubBroker(context, env, send, directory)
    },
  }
}
const shop = { repositoryId: 46, repo: 'shop' }

await test('every person confirms projects for themselves', async (t) => {
  const { signIn, bind, stored } = await service(t)
  const [first, second] = [randomUUID(), randomUUID()]
  await (
    await signIn(first, [45])
  )()
  await (
    await signIn(second, [46])
  )()
  assert.equal(await bind(), true)
  await (
    await signIn(first, [46])
  )()
  await (
    await signIn(second, [45])
  )()
  assert.match(await stored(), /"shop"/)
  // The last one who saw the project no longer does.
  await (
    await signIn(first, [45])
  )()
  assert.doesNotMatch(await stored(), /"shop"/)
  await assert.rejects(bind(shop), forbidden)
  await assert.rejects(bind({ organizationId: OrganizationId.parse(randomUUID()) }), forbidden)
  const stranger = await signIn(randomUUID(), [45], OrganizationId.parse(randomUUID()))
  await assert.rejects(stranger(), forbidden)
})

await test('a connection from before the lists can still be changed', async (t) => {
  const { signIn, bind, restart } = await service(t)
  await (
    await signIn(randomUUID(), [45, 46])
  )()
  await bind()
  await restart((stored) => delete stored.shares)
  assert.equal(await bind({ access: 'merge', revision: 2 }), true)
  await assert.rejects(bind(shop), forbidden)
})

await test('nothing brings a removed account back', async (t) => {
  const { state, signIn, bind, release, stored } = await service(t)
  await (
    await signIn(randomUUID(), [45])
  )()
  const earlier = await signIn(randomUUID(), [45])
  // The removal overtakes a connection while GitHub is still being asked.
  state.meanwhile = release
  await assert.rejects(bind(), forbidden)
  assert.equal(state.meanwhile, null)
  await assert.rejects(earlier(), forbidden)
  assert.doesNotMatch(await stored(), /"studio"/)
})

await test('the service names what it can no longer reach, for example after a restore', async (t) => {
  const { connection, perform, signIn, bind, release, restart } = await service(t)
  const { organizationId } = connection
  const bound = () => perform({ op: 'bound', connection })
  const known = (team = organizationId) =>
    perform({ op: 'known', organizationId: team, installations: [23, 99] })
  await (
    await signIn(randomUUID(), [45])
  )()
  assert.deepEqual([await known(), await bound()], [[23], false])
  await bind()
  assert.equal(await bound(), true)
  assert.deepEqual(await known(OrganizationId.parse(randomUUID())), [])
  // Turning the service off and on again needs neither a new app nor a new connection.
  await restart(() => undefined)
  assert.deepEqual([await known(), await bound()], [[23], true])
  await assert.rejects(perform({ op: 'register', code: 'manifestcode' }), forbidden)
  await release()
  assert.deepEqual([await known(), await bound()], [[], false])
})
