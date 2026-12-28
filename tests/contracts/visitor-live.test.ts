import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { VisitorResult, ConnectResult, CheckResult } from '@crawlfoundry/contracts/sources'
import { websiteSources } from '@crawlfoundry/core'
import { adapters } from '@crawlfoundry/core/providers'
import { openCloud } from '../db/cloud-fixture.ts'
import { connectCloud } from '../db/connect-link-fixture.ts'
import { analyticsFixture } from '../tracking.ts'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

await test('live data and script evidence follow the current binding and never a supplied target', async () => {
  const { providers, calls } = analyticsFixture()
  const send = providers.trackingSend!
  let markup = ''
  providers.externalSend = (req) => {
    assert.equal(req.url, 'https://garten.example/')
    assert.equal(req.html, true)
    assert.equal(req.headers?.authorization, undefined)
    return Promise.resolve(markup)
  }
  const start = Date.now() - 40000
  providers.trackingSend = async (req) => {
    const url = new URL(req.url)
    if (url.pathname.endsWith('/events')) {
      const view = {
        eventType: 1,
        sessionId: 'private-id',
        referrerDomain: 'www.garten.example',
        urlPath: '/last',
        createdAt: new Date(start + 3000).toISOString(),
      }
      return JSON.stringify({
        data: [
          view,
          {
            ...view,
            urlPath: '/first?token=hidden',
            createdAt: new Date(start).toISOString(),
            referrerDomain: 'source.example',
            country: 'DE',
            os: 'Linux',
          },
        ],
      })
    }
    if (url.pathname.includes('/realtime/'))
      return JSON.stringify({
        totals: { visitors: 3, views: 6 },
        urls: { '/x?a=hidden': 1, '/x': 3, '/y': 2 },
      })
    return send(req)
  }
  await using site = await local({ worker: false, providers })
  const owner = await featureClient(site, 'owner'),
    reader = await featureClient(site, 'reader')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source && result.state.install)
  const { id, fetchedAt } = result.state.source
  const q = { id, fetchedAt, offset: -60 },
    check = { id, feature: 'monitoring' }
  const before = calls.length
  for (const [path, input] of [
    ['sources/live', q],
    ['sources/verify', check],
  ] as const) {
    await expectProblem(await reader.call(path, input), 403)
    await expectProblem(await owner.call(path, input, site.fixture.c), 404)
    await expectProblem(await owner.call(path, { ...input, id: randomUUID() }), 409)
  }
  await expectProblem(await owner.call('sources/live', { ...q, fetchedAt: 1 }), 409)
  assert.equal(calls.length, before)
  const data = VisitorResult.parse(await ok(await owner.call('sources/live', q)))
  assert.equal(data.live?.latest[0]?.path, '/first')
  assert.equal(data.live?.latest[0]?.source, 'source.example')
  assert.equal(data.live?.latest[0]?.views, 2)
  assert.equal(data.live?.latest[0]?.at, start + 3000)
  assert.equal(data.live?.visitors30, 3)
  assert.deepEqual(data.live?.pages, [
    { path: '/x', views: 4 },
    { path: '/y', views: 2 },
  ])
  assert.doesNotMatch(JSON.stringify(data), /private-id|hidden|private-token/)
  const count = calls.length
  await ok(await owner.call('sources/live', q))
  assert.equal(calls.length, count)
  const installed = result.state.install
  assert.equal(installed.url, site.origin + '/api/website-analytics/script')
  const snippet =
    '<script defer src="' +
    installed.url +
    '" data-website-id="' +
    id +
    '" data-cf-host="garten.example" data-crawl-foundry-verification="' +
    installed.proof +
    '"></script>'
  for (const [html, expected] of [
    [snippet, 'script'],
    [snippet + snippet, 'duplicate'],
    ['<template>' + snippet + '</template>', 'missing'],
    ['<!--' + snippet + '-->', 'missing'],
    [snippet.replace('defer', 'type="application/json"'), 'missing'],
    [snippet.replace(installed.proof, 'wrong'), 'installed'],
    [snippet.replace(id, randomUUID()), 'missing'],
  ] as const) {
    markup = html
    assert.equal(CheckResult.parse(await ok(await owner.call('sources/verify', check))).status, expected)
  }
  await ok(await owner.call('sources/disconnect', check))
  await expectProblem(await owner.call('sources/live', q), 409)
  await expectProblem(await owner.call('sources/verify', check), 409)
})

await test('Cloud keeps one managed URL across linked sites and rejects a shadowed script', async () => {
  await using stack = new AsyncDisposableStack()
  const t = stack.use(await connectCloud())
  const db = await openCloud(t, 'app')
  stack.defer(() => db.close())
  const { a, b, owner } = t.fixture
  const origin = 'https://cloud.example'
  const { providers, remote } = analyticsFixture()
  const key = randomBytes(32)
  let markup = ''
  const linked = {
    workspaceId: b,
    domain: 'other.example',
    id: remote,
    address: 'https://metrics.example',
    token: 'linked-token',
  }
  const sources = (scriptOrigin?: string) =>
    websiteSources(db, {
      key,
      origin,
      ...adapters({
        ...providers,
        external: false,
        externalSend: () => Promise.resolve(markup),
        ...(scriptOrigin && { linkedUmami: [{ ...linked, scriptOrigin }] }),
      }),
    })
  const shared = sources(origin)
  const result = await shared.connect(owner, a, {
    request: randomUUID(),
    input: { provider: 'tracking' },
  })
  assert.ok(result.ok && result.state.source && result.state.install)
  const { id, label } = result.state.source
  const install = result.state.install
  assert.equal(install.url, origin + '/api/website-analytics/managed/script')
  const snippet = `<script src="${install.url}" data-website-id="${id}" data-cf-host="${label}" data-crawl-foundry-verification="${install.proof}"></script>`
  const original = snippet.replace('/managed/script', '/script')
  const check = async (app: typeof shared, html: string) => {
    markup = html
    return (await app.verify(owner, a, { feature: 'monitoring', id })).status
  }
  assert.equal(await check(shared, snippet), 'script')
  assert.equal(await check(shared, original), 'missing')
  assert.equal(await check(shared, original + snippet), 'duplicate')
  for (const app of [sources(), sources('https://other.example')]) {
    assert.deepEqual((await app.status(owner, a, 'monitoring')).install, install)
    assert.equal(await check(app, snippet), 'script')
    assert.equal(await check(app, original), 'script')
    assert.equal(await check(app, original.replace(install.proof, 'wrong')), 'installed')
    assert.equal(await check(app, original.replace(id, randomUUID())), 'missing')
  }
})
