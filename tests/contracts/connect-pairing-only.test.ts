import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ConnectResult,
  ConnectView,
  type ConnectAction,
} from '@crawlfoundry/contracts/connect-installation'
import {
  ConnectedInstallations,
  LinkOutcome,
  PairOutcome,
  PairRequest,
} from '@crawlfoundry/contracts/connect-link'
import { policy } from '@crawlfoundry/core'
import { exportKey, identity, type Post } from '@crawlfoundry/core/connect-relay'
import { connectLinks, openDatabase } from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { relayProfile } from '../../packages/core/src/connect-relay/config.ts'
import { connectCloud } from '../db/connect-link-fixture.ts'
import { cookies, sessionHeader, signIn, type Session } from '../db/route-access-fixture.ts'
import { setup } from '../setup.ts'

// Two independent installations. The only transport is Hono's in-process HTTP handler.
await test('pairing-only through both apps: owner approval, retries, revocation and renewal', async () => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const local = stack.use(await setup())
  const payer = await signIn(cloud)
  const agency = await signIn(local)
  // The local operator needs an organization for the first budget share.
  await local.admin.query('UPDATE app.installation SET operator_id=$1', [agency.owner.subject])
  const db = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => db.close())
  const cloudOrigin = 'https://cloud.example'
  const origin = 'https://agency.example'
  const signing = identity()
  const relay = createRelay({
    config: relayProfile({
      mode: 'pairing-only',
      cloud: cloudOrigin,
      key: exportKey(signing.privateKey),
      nextPublicKey: null,
    }),
    db,
    store: connectLinks.relayStore(db),
  })
  const post: Post = async (path, body) => {
    const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
    return { status: reply.status, body: await reply.json() }
  }
  async function api(options: Parameters<typeof createApp>[0]) {
    const server = await createApp({ ...options, events: { listen: false } })
    stack.defer(() => server.close())
    const { origin } = options
    return async (who: Session, path: string, body?: object, expected = 200): Promise<unknown> => {
      const response = await server.app.request(origin + '/api/v1/' + path, {
        headers: {
          host: new URL(origin).host,
          origin,
          cookie: 'probe=' + who.sessionId,
          'x-crawl-session': sessionHeader(who),
          'content-type': 'application/json',
        },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      })
      assert.equal(response.status, expected, path)
      return response.json()
    }
  }
  const hosted = await api({ db, origin: cloudOrigin, auth: cookies(payer) })
  const own = await api({
    db: local.app,
    origin,
    auth: cookies(agency),
    connectLink: { access: { post, cloud: cloudOrigin, keys: [signing.publicKey] } },
  })
  const connect = 'operator/connect'
  const team = 'organizations/' + cloud.fixture.org + '/'
  const installations = team + 'installations'
  const list = async () => ConnectedInstallations.parse(await hosted(payer.owner, installations)).items
  const act = async (action: ConnectAction) => {
    const result = ConnectResult.parse(await own(agency.owner, connect, action))
    assert.equal(result.issue, null)
    return result.view
  }
  const approve = { approve: true, label: 'Agency', monthlyLimit: 700, dailyLimit: 100 }
  async function pair(renews: string | null) {
    const { attempt } = await act({ action: 'start' })
    assert.ok(attempt)
    const url = new URL(attempt.url)
    assert.equal(url.origin, cloudOrigin)
    assert.match(url.pathname, /^\/connect\/[a-f0-9-]{36}$/)
    const path = 'connect-requests/' + url.pathname.slice('/connect/'.length)
    const request = PairRequest.parse(await hosted(payer.owner, path))
    assert.deepEqual([request.state, request.origin, request.renews], ['open', origin, renews])
    await hosted(payer.admin, team + path, approve, 403)
    assert.equal((await act({ action: 'collect' })).attempt?.url, attempt.url)
    assert.deepEqual(await list(), [])
    for (const state of ['approved', 'same'])
      assert.equal(PairOutcome.parse(await hosted(payer.owner, team + path, approve)).state, state)
    const view = await act({ action: 'collect' })
    assert.equal(view.attempt, null)
    assert.ok(view.link && view.link.contactAt && view.reachable)
    const { id, state, payerLimit, stopped, products } = view.link
    assert.deepEqual([state, payerLimit, stopped, products], ['active', 700, 'sales', []])
    assert.equal((await act({ action: 'collect' })).link?.id, id)
    assert.equal(ConnectView.parse(await own(agency.owner, connect)).link?.stopped, 'sales')
    assert.deepEqual(
      (await list()).map((item) => [item.id, item.state, item.dailyLimit, item.monthCents]),
      [[id, 'active', 100, 0]],
    )
    return id
  }
  await own(agency.foreign, connect, { action: 'start' }, 403)
  assert.equal(ConnectView.parse(await own(agency.owner, connect)).link, null)
  const id = await pair(null)
  const target = installations + '/' + id
  await hosted(payer.admin, target, { action: 'end' }, 403)
  assert.equal((await act({ action: 'refresh' })).link?.state, 'active')
  for (const state of ['changed', 'same'])
    assert.equal(LinkOutcome.parse(await hosted(payer.owner, target, { action: 'end' })).state, state)
  assert.equal((await act({ action: 'refresh' })).link?.state, 'ended')
  assert.deepEqual(await list(), [])
  assert.equal(await pair(cloud.fixture.org), id)
  assert.equal((await act({ action: 'end', link: id })).link?.state, 'ended')
  assert.deepEqual(await list(), [])
  for (const site of [cloud, local])
    assert.equal((await site.admin.query('SELECT FROM billing.connect_sale')).rowCount, 0)
})
