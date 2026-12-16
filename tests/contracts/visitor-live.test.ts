import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { VisitorResult, ConnectResult, CheckResult } from '@crawlfoundry/contracts/sources'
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
