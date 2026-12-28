import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  Behavior,
  ConnectResult as Attached,
  SourceState,
  VisitorResult,
} from '@crawlfoundry/contracts/sources'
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
import { connectService } from '@crawlfoundry/core/connect-installation'
import { exportKey, identity, type Post } from '@crawlfoundry/core/connect-relay'
import { connectLinks, openDatabase } from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { relayProfile } from '../../packages/core/src/connect-relay/config.ts'
import { ProviderResponse } from '../../packages/core/src/providers/provider-http.ts'
import { connectCloud } from '../db/connect-link-fixture.ts'
import { cookies, sessionHeader, signIn, stamps, type Session } from '../db/route-access-fixture.ts'
import { analyticsFixture } from '../tracking.ts'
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
  const { providers, calls } = analyticsFixture()
  const forwarded: string[] = []
  const removed: string[] = []
  let deleting: 'lost' | 'missing' | 'present' | undefined
  let searched = ''
  const publicOrigin = 'https://connect.example'
  const relay = createRelay({
    config: {
      ...relayProfile({
        mode: 'pairing-only',
        cloud: cloudOrigin,
        key: exportKey(signing.privateKey),
        nextPublicKey: null,
      }),
      tracking: {
        id: randomUUID(),
        epoch: cloud.epoch,
        origin: 'http://connect-umami:3000',
        scriptKey: '2'.repeat(64),
        password: '1'.repeat(64),
        publicOrigin,
        location: 'Test region',
      },
    },
    trackingSend: (request) => {
      if (deleting) {
        const { url, method, headers } = request
        if (url.endsWith('/api/auth/login'))
          return Promise.resolve(
            JSON.stringify({
              token: 'fixture',
              user: { username: 'cftracking', role: 'user' },
            }),
          )
        assert.equal(headers?.authorization, 'Bearer fixture')
        if (method === 'DELETE') {
          removed.push(url)
          return Promise.reject(new ProviderResponse(deleting === 'lost' ? 503 : 401))
        }
        searched = url
        return Promise.resolve(JSON.stringify({ data: [], count: deleting === 'missing' ? 0 : 1 }))
      }
      if (request.url.endsWith('/api/send')) forwarded.push(request.headers?.['x-forwarded-for'] ?? '')
      return providers.trackingSend!(request)
    },
    db,
    store: connectLinks.relayStore(db),
  })
  const requests: string[] = []
  let closeOffline = false
  const post: Post = async (path, body) => {
    requests.push(JSON.stringify(body))
    if (closeOffline && JSON.stringify(body).includes('"mode":"close"'))
      return { status: 503, body: null }
    const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
    return { status: reply.status, body: await reply.json() }
  }
  async function api(options: Parameters<typeof createApp>[0]) {
    const server = await createApp({ ...options, events: { listen: false } })
    stack.defer(() => server.close())
    const { origin } = options
    return async (who: Session, path: string, body?: object, expected = 200): Promise<unknown> => {
      const { a, org } = local.fixture
      const access = path.startsWith('workspaces/')
        ? (await stamps(local.app, who, a, org)).site
        : undefined
      const response = await server.app.request(origin + '/api/v1/' + path, {
        headers: {
          host: new URL(origin).host,
          origin,
          cookie: 'probe=' + who.sessionId,
          'x-crawl-session': sessionHeader(who),
          ...(access && { 'x-crawl-access': access }),
          'content-type': 'application/json',
        },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      })
      assert.equal(response.status, expected, path)
      return response.json()
    }
  }
  const hosted = await api({ db, origin: cloudOrigin, auth: cookies(payer) })
  const connectionKey = randomBytes(32)
  const access = { post, cloud: cloudOrigin, keys: [signing.publicKey], wait: () => Promise.resolve() }
  const maintenance = connectService(local.app, connectionKey, origin, async () => {}, { access })
  const own = await api({
    db: local.app,
    origin,
    connectionKey,
    auth: cookies(agency),
    connectLink: { access },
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
  // This installation has no local tracker or purchased products. A settings
  // read discloses no domain. Only the displayed terms can start measurement.
  const base = 'workspaces/' + local.fixture.a + '/sources/'
  const settings = async () => SourceState.parse(await own(agency.owner, base + 'monitoring'))
  const domain = 'garten.example'
  const start = requests.length
  const state = await settings()
  assert.deepEqual(state.connect, { origin: publicOrigin, domain, location: 'Test region' })
  assert.equal(state.providers.includes('tracking'), false)
  assert.equal(SourceState.parse(await own(agency.reader, base + 'monitoring')).connect, undefined)
  assert.ok(requests.length > start && requests.slice(start).every((body) => !body.includes(domain)))
  assert.equal(calls.length, 0)
  const submit = (connect: unknown) => ({
    request: randomUUID(),
    input: { provider: 'tracking', connect },
  })
  assert.deepEqual(
    await own(agency.owner, base + 'connect', submit({ ...state.connect, location: 'Changed' })),
    { ok: false, issue: 'mismatch' },
  )
  const draft = submit(state.connect)
  await own(agency.reader, base + 'connect', draft, 403)
  assert.equal(calls.length, 0)
  const attached = Attached.parse(await own(agency.owner, base + 'connect', draft))
  assert.ok(attached.ok && attached.state.source?.fetchedAt && attached.state.install?.websiteId)
  const { install, source } = attached.state
  const { websiteId, proof } = install
  assert.notEqual(websiteId, source.id)
  assert.equal(install.url, publicOrigin + '/api/website-analytics/script')
  assert.equal(source.snapshot?.kind, 'traffic')
  const replay = Attached.parse(await own(agency.owner, base + 'connect', draft))
  assert.ok(replay.ok && replay.state.source?.id === source.id)
  assert.equal(calls.filter((name) => name === 'websites').length, 1)
  assert.equal(SourceState.parse(await own(agency.reader, base + 'monitoring')).install, null)
  // The payer can pause spending independently of free measurement.
  assert.equal(
    LinkOutcome.parse(await hosted(payer.owner, target, { action: 'pause' })).state,
    'changed',
  )
  assert.equal((await act({ action: 'refresh' })).link?.state, 'paused')
  assert.deepEqual((await settings()).install, install)
  assert.ok(maintenance.tracking && maintenance.maintainTracking)
  const verify = () =>
    maintenance.tracking!(id, { mode: 'check', source: source.id, offer: state.connect! })
  assert.deepEqual(await verify(), { mode: 'check', websiteId, proof })
  assert.equal(calls.filter((name) => name === 'websites').length, 1)
  const send = (path: string, data: object) =>
    relay.app.request(publicOrigin + '/api/website-analytics/' + path, {
      method: 'POST',
      headers: {
        origin: 'https://' + domain,
        'content-type': 'application/json',
        'x-umami-website-id': websiteId!,
        'x-umami-hostname': domain,
        'x-crawl-visitor': '192.0.2.3',
        'x-forwarded-for': '192.0.2.7',
      },
      body: JSON.stringify(data),
    })
  const visit = () =>
    send('api/send', {
      type: 'event',
      payload: { website: websiteId, hostname: domain, url: '/article', proof },
    })
  assert.equal((await visit()).status, 200)
  assert.deepEqual(forwarded, ['192.0.2.3'])
  assert.equal(
    (
      await send('behavior', {
        id: websiteId,
        host: domain,
        path: '/article',
        proof,
        events: [{ event: '75', target: '', count: 1 }],
      })
    ).status,
    204,
  )
  const live = VisitorResult.parse(
    await own(agency.owner, base + 'live', { id: source.id, fetchedAt: source.fetchedAt, offset: 0 }),
  )
  assert.ok(live.live)
  const activity = async (page: string | null) =>
    Behavior.parse(await own(agency.reader, base + 'behavior', { id: source.id, page }))
  assert.equal((await activity(null)).summaries?.[0]?.scroll75, 1)
  assert.equal((await activity('/article')).events.find((row) => row.event === '75')?.count, 1)
  assert.deepEqual((await activity('/other')).events, [])
  assert.ok((await settings()).source?.receivedAt)
  assert.equal(
    LinkOutcome.parse(await hosted(payer.owner, target, { action: 'resume' })).state,
    'changed',
  )
  assert.equal((await act({ action: 'refresh' })).link?.state, 'active')
  closeOffline = true
  await own(agency.owner, base + 'disconnect', { id: source.id, feature: 'monitoring' })
  assert.equal(
    (await local.admin.query('UPDATE data.connected_tracking_close SET retry_at=0')).rowCount,
    1,
  )
  closeOffline = false
  // No supplier worker running, as with a file-based supplier profile.
  await maintenance.maintainTracking(new AbortController().signal)
  assert.equal(await verify(), null)
  assert.equal((await visit()).status, 403)
  assert.equal((await local.admin.query('SELECT FROM data.connected_tracking_close')).rowCount, 0)
  assert.equal((await settings()).source, null)
  // The Umami deletion is separate. Neither an unconfirmed response nor a
  // permission error with a still-visible name acknowledges the purge.
  await relay.sweep()
  assert.deepEqual(removed, [])
  const due = async () =>
    (
      await cloud.admin.query(
        'UPDATE data.relay_tracking_purge SET due_at=billing.now_ms()-1 WHERE website_id=$1',
        [websiteId],
      )
    ).rowCount
  for (const stage of ['lost', 'present'] as const) {
    deleting = stage
    assert.equal(await due(), 1)
    await assert.rejects(relay.sweep())
  }
  deleting = 'missing'
  assert.equal(await due(), 1)
  await relay.sweep()
  assert.equal(await due(), 0)
  assert.deepEqual(removed, Array(3).fill('http://connect-umami:3000/api/websites/' + websiteId))
  assert.equal(
    searched,
    'http://connect-umami:3000/api/websites?search=cf-' + websiteId + '&page=1&pageSize=1',
  )
  deleting = undefined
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
