// The watch of the Google index over HTTP, from the start to the first answers of the background.
// Google is simulated and the worker is off, so the pages come from the search data.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import {
  IndexCheckResult,
  IndexExport,
  IndexPageDetail,
  IndexPageList,
  IndexState,
} from '@crawlfoundry/contracts/index-monitor'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'

await test('watching the Google index', async (suite) => {
  const { providers, calls, property, url, state } = googleFixture()
  await using t = await local({ providers: { ...providers, now: Date.now }, worker: false })
  const owner = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const reader = await featureClient(t, 'reader')
  const other = await featureClient(t, 'other')
  const begin = { provider: 'gsc', label: 'Garten', shared: false }
  const { searchParams } = new URL(
    OAuthStart.parse(await ok(await owner.call('google/begin', begin))).url,
  )
  const back = await owner.callback(
    new URLSearchParams({ state: searchParams.get('state') ?? '', code: 'fixture-gsc' }),
  )
  const account = new URLSearchParams(back.headers.get('location')?.split('?')[1]).get('google')
  const login = { account, provider: 'gsc' }
  const connected = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { login, target: property },
      }),
    ),
  )
  assert.ok(connected.ok && connected.state.source)
  const source = connected.state.source.id
  const inspected = () => calls.filter((call) => call.endsWith('index:inspect')).length
  const read = async () =>
    IndexState.parse(await ok(await reader.call('google-index/state', { source })))
  const command = (action: string) => ({ source, action })
  const path = new URL(url).pathname

  await suite.test('nothing is asked before a manager starts it', async () => {
    assert.partialDeepStrictEqual(await read(), { source, watch: null })
    await delay(6000)
    assert.equal(inspected(), 0)
    for (const client of [editor, reader])
      await expectProblem(await client.call('google-index/command', command('start')), 403)
    await expectProblem(await other.call('google-index/command', command('start')), 404)
    await expectProblem(await owner.call('google-index/command', command('stop')), 400)
    await expectProblem(await owner.call('google-index/state?x=1', { source }), 400)
    assert.equal(
      IndexState.parse(await ok(await owner.call('google-index/command', command('start')))).watch
        ?.pause,
      null,
    )
    await expectProblem(await owner.call('google-index/command', command('start')), 409)
  })

  await suite.test('the background finds the pages with clicks and asks Google', async () => {
    const until = Date.now() + 40_000
    while (!(await read()).watch?.checked && Date.now() < until) await delay(500)
    assert.partialDeepStrictEqual((await read()).watch, {
      ...{ pages: 1, checked: 1, quota: { used: 1, limit: 2000 } },
      statuses: [{ status: 'indexed', count: 1 }],
    })
    assert.equal(inspected(), 1)
    const query = { source, filter: {}, sort: 'clicks', descending: true, page: 1, size: 25 }
    const list = IndexPageList.parse(await ok(await reader.call('google-index/pages', query)))
    assert.partialDeepStrictEqual(list, { total: 1, rows: [{ path, clicks: 19, status: 'indexed' }] })
    const page = list.rows[0]!.id
    const detail = IndexPageDetail.parse(
      await ok(await reader.call('google-index/page', { source, page })),
    )
    const { checkedAt } = detail.row
    assert.ok(checkedAt)
    // The first reading is the status itself. The history begins with the first change.
    assert.deepEqual(detail, {
      ...{ workspaceId: list.workspaceId, row: list.rows[0], canonical: null },
      ...{ nextAt: checkedAt + 7 * 86_400_000, history: [] },
    })
    const rows = IndexExport.parse(
      await ok(await reader.call('google-index/rows', { source, filter: {}, after: 0 })),
    )
    assert.deepEqual(rows.rows, list.rows)
    await expectProblem(await reader.call('google-index/page', { source, page: page + 1 }), 404)
    await expectProblem(await other.call('google-index/pages', query), 404)
  })

  await suite.test('an immediate check answers at once and updates the page', async () => {
    const check = { source, paths: [url] }
    await expectProblem(await reader.call('google-index/check', check), 403)
    const result = IndexCheckResult.parse(await ok(await owner.call('google-index/check', check)))
    assert.ok(result.ok)
    assert.partialDeepStrictEqual(result.items, [{ status: 'indexed', inspection: { url } }])
    assert.equal((await read()).watch?.quota.used, 2)
    assert.deepEqual(
      await ok(await owner.call('google-index/check', { source, paths: ['https://other.example/'] })),
      { ok: false, issue: 'mismatch' },
    )
    assert.equal(inspected(), 2)
  })

  await suite.test('a request that loses its right stores nothing', async () => {
    state.beforeInspection = async () => {
      await ok(await owner.call('google/change', { ...login, label: 'Anders', shared: true }))
      const binding = { id: source, feature: 'googleSearch' }
      await ok(await owner.call('sources/disconnect', binding))
    }
    const response = await owner.call('google-index/check', { source, paths: [url] })
    assert.ok([403, 404].includes(response.status), String(response.status))
    await expectProblem(await owner.call('google-index/state', { source }), 404)
  })
})
