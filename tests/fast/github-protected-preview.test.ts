import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkspaceId, OrganizationId, PackageId } from '@crawlfoundry/contracts/access'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import { githubBroker } from '../../apps/server/src/github-broker.ts'
import type { Exchange } from '../../apps/server/src/github-runtime-http.ts'
import { githubSimulator } from '../github-simulator.ts'

const vercel = 35_613_825
const secret = 'b'.repeat(32)
const header = 'x-vercel-protection-bypass'
const preview = 'https://site-git-x2.example'
const page = '<!doctype html><html><head><title>Neu</title></head><body><h1>Garten</h1></body></html>'

await test('a protected preview opens only at the address Vercel reported', async (t) => {
  const hub = githubSimulator({ 'web/index.html': page })
  hub.state.previewShows = 'main'
  const reported = { by: vercel, statusBy: vercel, url: preview }
  let asked: { host: string; secret: string | null }[] = []
  // The host answers with its sign-in until the right secret comes along.
  const send: Exchange = async (request, limit) => {
    const url = new URL(request.url)
    const shown = request.headers.get(header)
    if (url.host !== 'api.github.com') asked.push({ host: url.host, secret: shown })
    else assert.equal(shown, null)
    if (url.origin === preview && shown !== secret) return new Response('login', { status: 401 })
    if (url.host === 'elsewhere.example')
      return new Response(page, { headers: { 'content-type': 'text/html' } })
    const reply = await hub.send(request, limit)
    if (!/\/deployments(?:\/\d+\/statuses)?$/.test(url.pathname)) return reply
    const status = url.pathname.endsWith('/statuses')
    const rows = (await reply.json()) as object[]
    return Response.json(
      rows.map((row) => ({
        ...row,
        creator: { id: status ? reported.statusBy : reported.by },
        ...(status && { environment_url: reported.url }),
      })),
    )
  }
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-bypass-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
  const context = { origin: 'https://crawl.example', epoch: randomUUID() }
  const open = () => githubBroker(context, env, send, directory)
  const broker = await open()
  type Order = Parameters<typeof broker.perform>[0]
  const perform = (order: Order, on = broker) =>
    on.perform(order, () => Promise.resolve(false), AbortSignal.timeout(20_000))
  const actorId = randomUUID()
  await perform({ op: 'register', code: 'manifestcode' })
  const offered = await perform({
    op: 'choices',
    actorId,
    verifier: 'v'.repeat(43),
    code: 'usercode',
  })
  const { grant, accounts } = offered as { grant: string; accounts: { installationId: number }[] }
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
  const installations = accounts.map((row) => row.installationId)
  const { organizationId } = connection
  await perform({ op: 'share', actorId, grant, organizationId, person: actorId, installations })
  await perform({ op: 'bind', connection })
  const head = 'a'.repeat(40)
  const look = async (on = broker, extra: object = {}) => {
    asked = []
    const check = {
      connection,
      domain: 'garten.example',
      purpose: 'preview' as const,
      packageId: PackageId.parse(randomUUID()),
      proposalId: ProposalId.parse(randomUUID()),
      instruction: { steps: ['x'], pages: [{ url: 'https://garten.example/', after: 'Neu' }] },
      deployment: { url: reported.url, head, deploymentId: 7 },
      ...extra,
    }
    const seen = await perform({ op: 'check', check }, on)
    // The service may look a second time to remember the answer, never at another host.
    const sent = asked.filter((item) => item.secret).map((item) => item.host)
    return { seen, sent: [...new Set(sent)] }
  }

  assert.deepEqual(await look(), { seen: null, sent: [] })
  const stored = () => readFile(join(directory, 'github.json'), 'utf8')
  // An installation that never saved a secret keeps a file older versions read.
  assert.doesNotMatch(await stored(), /bypasses/)
  await perform({ op: 'protect', connection, secret })
  assert.deepEqual(await look(), { seen: true, sent: ['site-git-x2.example'] })
  assert.equal((await look(await open())).seen, true)

  // Anyone who may write deployments can report an address of their own.
  for (const forged of [{ by: 94 }, { statusBy: 94 }]) {
    Object.assign(reported, { by: vercel, statusBy: vercel, url: 'https://elsewhere.example' }, forged)
    assert.deepEqual((await look()).sent, [])
  }
  Object.assign(reported, { by: vercel, statusBy: vercel, url: preview })
  const other = { url: 'https://elsewhere.example', head, deploymentId: 7 }
  assert.deepEqual((await look(broker, { deployment: other })).sent, [])
  assert.deepEqual((await look(broker, { purpose: 'production', deployment: null })).sent, [])
  await assert.rejects(
    perform({ op: 'protect', connection: { ...connection, repositoryId: 46 }, secret }),
  )

  await perform({ op: 'protect', connection, secret: null })
  assert.deepEqual(await look(), { seen: null, sent: [] })
  await perform({ op: 'protect', connection, secret })
  await perform({ op: 'unbind', workspaceId: connection.workspaceId })
  assert.doesNotMatch(await stored(), new RegExp(secret))
})
