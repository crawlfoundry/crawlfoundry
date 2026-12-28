import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { proof } from '@crawlfoundry/core'
import { identity, linkClient, relayTracking, type RelayProfile } from '@crawlfoundry/core/connect-relay'
import { providerHttp } from '@crawlfoundry/core/providers'
import type { connectLinks, Database } from '@crawlfoundry/database'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { analyticsFixture } from '../tracking.ts'

const profile: NonNullable<RelayProfile['tracking']> = {
  id: randomUUID(),
  epoch: randomUUID(),
  origin: 'http://connect-umami:3000',
  publicOrigin: 'https://connect.example',
  location: 'Germany',
  scriptKey: 'f'.repeat(64),
  password: 'a'.repeat(64),
}
const offer = { origin: profile.publicOrigin, location: profile.location, domain: 'garden.example' }
const db = {} as Database
const base = '/api/website-analytics'

await test('only the exact internal service is eligible, never a caller-selected destination', async () => {
  for (const address of [
    'http://connect-umami',
    'http://connect-umami:3001',
    'http://connect-umami.test:3000',
  ])
    assert.throws(() => providerHttp(address))
  const send = providerHttp(profile.origin, 8000, false)
  await assert.rejects(send({ url: 'http://umami:3000/api/websites' }))
})

await test('pairing-only offers the public collector over a signed active link only when enabled', async () => {
  const peer = { installation: randomUUID(), epoch: randomUUID(), link: randomUUID(), key: identity() }
  const signing = identity()
  let state: connectLinks.LinkState = 'active'
  const store: Partial<connectLinks.RelayStore> = {
    signer: () => Promise.resolve(peer.key.publicKey),
    seen: () => Promise.resolve(state),
  }
  for (const enabled of [false, true]) {
    const { app } = createRelay({
      config: {
        mode: 'pairing-only',
        identity: signing,
        cloud: 'https://app.example',
        nextPublicKey: null,
        ...(enabled && { tracking: profile }),
      },
      db,
      store: store as connectLinks.RelayStore,
      trackingSend: ({ url }) => {
        assert.equal(url, profile.origin + '/script.js')
        return Promise.resolve('/* internal tracker */')
      },
    })
    const client = linkClient(
      async (path, body) => {
        const response = await app.request(path, { method: 'POST', body: JSON.stringify(body) })
        assert.equal(response.status, 200)
        return { status: 200, body: await response.json() }
      },
      [signing],
      peer,
    )
    const available = () => client.tracking({ mode: 'offer' })
    assert.deepEqual(
      await available(),
      enabled ? { mode: 'offer', origin: offer.origin, location: offer.location } : null,
    )
    assert.equal((await app.request(base + '/script')).status, enabled ? 200 : 404)
    assert.equal((await app.request(base + '/managed/script')).status, 404)
    if (!enabled) continue
    state = 'paused'
    assert.deepEqual(await available(), {
      mode: 'offer',
      origin: offer.origin,
      location: offer.location,
    })
    state = 'copied'
    assert.equal(await available(), null)
    assert.equal(await (await app.request(base + '/umami.js')).text(), '/* internal tracker */')
    assert.equal((await app.request(base + '/api/websites')).status, 404)
    const rejected = await app.request(base + '/behavior', {
      method: 'POST',
      headers: { origin: 'https://' + offer.domain, 'content-type': 'application/json' },
      body: JSON.stringify({
        id: randomUUID(),
        host: offer.domain,
        path: '/',
        proof: '0'.repeat(64),
        events: [{ event: '25', count: 1, target: '' }],
      }),
    })
    assert.equal(rejected.status, 403)
  }
})

await test('changing the storage location invalidates both public collection routes', async () => {
  const store: Pick<connectLinks.RelayStore, 'seen'> = { seen: () => Promise.resolve('active') }
  const { key } = relayTracking(profile, db, store)
  const site = randomUUID()
  const signature = proof(key, site, offer.domain)
  const { app } = createRelay({
    config: {
      mode: 'pairing-only',
      identity: identity(),
      cloud: 'https://app.example',
      nextPublicKey: null,
      tracking: { ...profile, location: 'Changed country' },
    },
    db,
    store: store as connectLinks.RelayStore,
    trackingSend: () => assert.fail('an outdated proof cannot reach Umami'),
  })
  const post = async (path: string, body: object) =>
    (
      await app.request(base + path, {
        method: 'POST',
        headers: {
          origin: 'https://' + offer.domain,
          'content-type': 'application/json',
          'x-umami-website-id': site,
          'x-umami-hostname': offer.domain,
          'x-crawl-visitor': '192.0.2.3',
        },
        body: JSON.stringify(body),
      })
    ).status
  assert.equal(
    await post('/api/send', {
      type: 'event',
      payload: { website: site, hostname: offer.domain, url: '/', proof: signature },
    }),
    403,
  )
  assert.equal(
    await post('/behavior', {
      id: site,
      host: offer.domain,
      path: '/',
      proof: signature,
      events: [{ event: '25', target: '', count: 1 }],
    }),
    403,
  )
})

await test('site activation, scoped reports, overlapping retries and revocation during a read', async () => {
  const { calls, providers, state } = analyticsFixture()
  const caller = {
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    key: identity().keyHash,
  }
  const source = randomUUID()
  const scope = { source, offer }
  const measuredAt = Date.now()
  let websiteId = randomUUID()
  let active = false
  let paused = false
  const tracking = relayTracking(
    profile,
    db,
    { seen: () => Promise.resolve('active') },
    providers.trackingSend,
    () => measuredAt,
    {
      open: () => Promise.resolve(paused ? null : { websiteId, active }),
      activate: () => {
        active = true
        return Promise.resolve(true)
      },
      lookup: (_, peer, id, host) =>
        Promise.resolve(
          active && !paused && peer.link === caller.link && source === id && host === offer.domain
            ? websiteId
            : null,
        ),
      close: () => {
        active = false
        return Promise.resolve(true)
      },
      pause: (_, peer, id, host, version, next) => {
        assert.deepEqual([peer, id, host, version], [caller, source, offer.domain, next ? 1 : 2])
        paused = next
        return Promise.resolve(true)
      },
      changes: (_, _peer, _id, _host, after) =>
        Promise.resolve({
          after,
          next: after,
          more: false,
          receivedAt: null,
          rows: [],
        }),
      accepts: () => Promise.resolve(active),
      collect: () => Promise.resolve(active),
      purgeDue: () => Promise.resolve([]),
      purged: () => Promise.resolve(),
    },
  )
  const start = () => tracking.run(caller, { mode: 'start', ...scope })
  const report = () => tracking.run(caller, { mode: 'report', ...scope })
  const check = () => tracking.run(caller, { mode: 'check', ...scope })
  const pause = (paused: boolean) =>
    tracking.run(caller, {
      mode: 'pause',
      source,
      domain: offer.domain,
      version: paused ? 1 : 2,
      paused,
    })
  assert.equal(await check(), null)
  assert.equal(await report(), null)
  const [first, second] = await Promise.all([start(), start()])
  assert.ok(first?.mode === 'start' && first.websiteId === websiteId)
  assert.deepEqual(second, first)
  assert.deepEqual(await start(), first)
  assert.deepEqual(await check(), { ...first, mode: 'check' })
  assert.equal(calls.filter((path) => path === 'websites').length, 1)
  const before = calls.length
  assert.deepEqual(await pause(true), { mode: 'pause', applied: true })
  assert.equal(await start(), null)
  assert.equal(await check(), null)
  assert.equal(await report(), null)
  assert.deepEqual(await pause(false), { mode: 'pause', applied: true })
  assert.deepEqual(await start(), first)
  assert.equal(calls.length, before)
  for (const change of [
    { domain: 'other.example' },
    { origin: 'https://other.example' },
    { location: 'other' },
  ])
    assert.equal(
      await tracking.run(caller, { mode: 'report', source, offer: { ...offer, ...change } }),
      null,
    )
  assert.equal(await tracking.run({ ...caller, link: randomUUID() }, { mode: 'report', ...scope }), null)
  assert.equal(calls.length, before)
  const data = await report()
  assert.ok(data?.mode === 'report' && data.data.current.values.views === 6)
  const through = new Date(measuredAt - 86400000).toISOString().slice(0, 10)
  assert.equal(
    (await tracking.run(caller, { mode: 'period', ...scope, through, measuredAt, span: 30 }))?.mode,
    'period',
  )
  assert.equal((await tracking.run(caller, { mode: 'live', ...scope, offset: 0 }))?.mode, 'live')
  const vitals = await tracking.run(caller, { mode: 'vitals', ...scope, measuredAt, page: '/see' })
  assert.ok(vitals?.mode === 'vitals' && vitals.data)
  assert.equal((await tracking.run(caller, { mode: 'changes', ...scope, after: 12 }))?.mode, 'changes')
  // A deleted upstream website may not be recreated by report().
  const original = websiteId
  websiteId = randomUUID()
  assert.equal(await report(), null)
  assert.equal(calls.filter((path) => path === 'websites').length, 1)
  websiteId = original
  state.hold = async () => {
    await tracking.run(caller, { mode: 'close', source })
  }
  assert.equal(await report(), null)
  assert.equal(active, false)
})
