import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { createGithubConnect } from '../../apps/server/src/github-connect.ts'
import { githubBroker, githubServer } from '../../apps/server/src/github-broker.ts'
import { githubStoreClient, type GithubRuntime } from '../../apps/server/src/github-runtime.ts'
import { localGithub } from '../../tools/github-local.ts'
import { listen } from '../github-broker.ts'

const epoch = '11111111-1111-4111-8111-111111111111'
const env = { CF_GITHUB_APP: '1', CF_GITHUB_STORE: '1' }
const context = (origin: string) => ({ origin, epoch, connectionKey: randomBytes(32) })
async function folder(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'cf-gh-address-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}
async function service(t: TestContext, origin: string) {
  const broker = await githubBroker(
    { origin, epoch },
    env,
    () => assert.fail('no network'),
    await folder(t),
  )
  return listen(t, githubServer(broker))
}

await test('the GitHub service works on every address the installer accepts', async (t) => {
  for (const origin of [
    'http://127.0.0.1:3101',
    'http://localhost:3100',
    'https://crawl.example',
    'https://crawl.example:8443',
  ]) {
    const { connect } = githubStoreClient(context(origin), await service(t, origin))
    assert.equal(await connect?.service(), 'setup', origin)
  }
})

await test('GitHub keeps the exact loopback origin, session and expiry through installation', async () => {
  const session = { kind: 'session' as const, subject: epoch, name: 'Owner', sessionId: 'first' }
  const place = { workspaceId: WorkspaceId.parse(epoch), stamp: 'scope', from: 'settings' as const }
  for (const host of ['127.0.0.1', 'localhost']) {
    const origin = 'http://' + host + ':3101'
    let time = 0
    const app = { appId: 1, clientId: 'test', slug: 'test' }
    let ready = false
    const connect = createGithubConnect({
      origin,
      profile: () => Promise.resolve(ready ? app : null),
      now: () => time,
      call: () => assert.fail('no network'),
    })
    const setup = await connect.register(session, undefined, place)
    const manifest = JSON.parse(setup.manifest) as Record<string, unknown>
    assert.equal(manifest.redirect_url, origin + '/api/v1/github/registered')
    assert.equal(manifest.setup_url, origin + '/api/v1/github/installed')
    assert.deepEqual(manifest.callback_urls, [origin + '/api/v1/github/callback'])
    ready = true
    const install = new URL(await connect.install(session, place)).searchParams
    install.set('installation_id', '23')
    const other = { ...session, sessionId: 'second' }
    assert.equal(connect.destination(install, other), undefined)
    await assert.rejects(connect.installed(install, other), { code: 'forbidden' })
    const { url } = await connect.installed(install, session)
    assert.ok(url)
    const login = new URL(url).searchParams
    assert.equal(login.get('redirect_uri'), origin + '/api/v1/github/callback')
    const args = new URLSearchParams({ state: login.get('state') ?? '', code: 'test' })
    time += 600_000
    await assert.rejects(connect.redeem(args, session), { code: 'forbidden' })
    assert.deepEqual(connect.destination(args, session), place)
    // The place to name a result goes too, so nothing grows with old attempts.
    time += 3_600_000
    assert.equal(connect.destination(args, session), undefined)
    const update = new URLSearchParams({ installation_id: '23', setup_action: 'update' })
    assert.equal((await connect.installed(update, session)).state, 'saved')
  }
})

await test('another plain address ends only its connection, never the service', async (t) => {
  const origin = 'http://192.168.0.5:3100'
  const path = await service(t, origin)
  for (let i = 0; i < 2; i++)
    assert.equal(await githubStoreClient(context(origin), path).connect?.service(), 'off')
})

await test('the local application runs with, without and after the GitHub service', async (t) => {
  t.mock.method(console, 'warn', () => undefined)
  const failed = t.mock.method(console, 'error', () => undefined)
  const local = context('http://127.0.0.1:3101')
  async function until(github: GithubRuntime | undefined, done: (state?: string) => boolean) {
    for (const end = Date.now() + 60_000; Date.now() < end; await delay(100))
      if (done(await github?.connect?.service())) return
    assert.fail('The GitHub service did not get there')
  }
  const directory = await folder(t)
  {
    await using resources = new AsyncDisposableStack()
    const github = await localGithub(local, directory, resources)
    await until(github, (state) => state === 'setup')
  }
  assert.equal(failed.mock.callCount(), 0)
  // A damaged store stops the service. The application only shows GitHub as off.
  await writeFile(join(directory, 'github.json'), '{')
  await using resources = new AsyncDisposableStack()
  const github = await localGithub(local, directory, resources)
  await until(github, () => failed.mock.callCount() === 1)
  assert.equal(await github?.connect?.service(), 'off')
  // Without a usable directory there is no GitHub at all.
  assert.equal(await localGithub(local, join(directory, 'github.json'), resources), undefined)
})
