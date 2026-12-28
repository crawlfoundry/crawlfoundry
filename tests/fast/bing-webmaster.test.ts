import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BingStart } from '@crawlfoundry/contracts/bing'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { bingAuth, bingReport, bingSite } from '../../packages/core/src/providers/bing-webmaster.ts'
import { bingApp, bingWorld } from '../bing.ts'

await test('Bing answers become days, weeks and links of the own website', async (suite) => {
  const world = bingWorld()
  const auth = bingAuth(bingApp, 'https://app.example/api/v1/bing/callback')

  await suite.test('the sign-in asks for reading only and never carries the secret', async () => {
    const url = auth.start('zustand')
    assert.ok(BingStart.safeParse({ url }).success)
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
      ...{ response_type: 'code', client_id: bingApp.clientId, scope: 'webmaster.read' },
      ...{ redirect_uri: 'https://app.example/api/v1/bing/callback', state: 'zustand' },
    })
    const grant = await auth.complete(world.send, 'one')
    assert.deepEqual(grant, { refresh: 'refresh-one', access: 'access-one' })
    assert.equal(await auth.access(world.send, grant.refresh), 'access-one')
    world.revoked.add('one')
    await assert.rejects(auth.access(world.send, grant.refresh), { issue: 'access' })
    await assert.rejects(auth.complete(world.send, 'unbekannt'), { issue: 'access' })
    world.revoked.clear()
  })

  await suite.test('only a verified website of the same name is chosen', async () => {
    const site = (domain: string) => bingSite(world.send, 'access-one', domain)
    assert.equal(await site('garten.example'), 'http://garten.example/')
    assert.equal(await site('www.garten.example'), 'https://www.garten.example/')
    assert.equal(await site('shop.garten.example'), null)
    assert.equal(await bingSite(world.send, 'access-empty', 'garten.example'), null)
  })

  await suite.test('foreign pages and addresses with secrets are left out', async () => {
    const report = await bingReport(world.send, 'access-one', 'http://garten.example/', 'garten.example')
    const none = { indexed: null, links: null, crawled: null, errors: null, blocked: null }
    assert.deepEqual(report.days, [
      { day: '2026-12-19', clicks: 3, impressions: 40, ...none },
      {
        ...{ day: '2026-12-20', clicks: 4, impressions: 41 },
        ...{ indexed: 120, links: 34, crawled: 50, errors: 2, blocked: 1 },
      },
    ])
    assert.deepEqual(
      report.rows.map(({ kind, week, name, clicks, position }) => [kind, week, name, clicks, position]),
      [
        ['query', '2026-12-18', 'rosen schneiden', 5, 4],
        ['query', '2026-12-18', 'beet anlegen', 1, 9],
        ['query', '2026-12-11', 'rosen schneiden', 2, 6],
        // Both spellings of the page, the place weighted by impressions.
        ['page', '2026-12-18', '/rosen', 5, 4],
      ],
    )
    assert.deepEqual(report.links, [
      {
        ...{ path: '/rosen', links: 14 },
        from: [{ url: 'https://verein.example/tipps', anchor: 'Rosen' }],
      },
    ])
  })

  await suite.test('missing links do not cost the figures, a broken answer does', async () => {
    world.state.down = 'GetLinkCounts'
    const read = () => bingReport(world.send, 'access-one', 'http://garten.example/', 'garten.example')
    assert.equal((await read()).links, null)
    world.state.down = 'GetQueryStats'
    await assert.rejects(read(), { issue: 'unavailable' })
    delete world.state.down
    world.answers.GetCrawlStats = [{ Date: 'gestern' }]
    await assert.rejects(read(), { issue: 'invalid' })
  })

  await suite.test('refusals with a number keep their meaning', () => {
    const issue = (code: number) => new ProviderResponse(400, JSON.stringify({ ErrorCode: code })).issue
    assert.deepEqual([3, 4, 5, 8, 14].map(issue), ['access', 'quota', 'quota', 'invalid', 'access'])
    assert.equal(new ProviderResponse(400, '{"error":{"code":"ErrorCode"}}').issue, 'invalid')
  })
})

for (const failing of ['GetQueryStats', 'GetUrlLinks']) {
  await test('Bing waits for outstanding requests after a failure of ' + failing, async () => {
    const world = bingWorld()
    const links = failing === 'GetUrlLinks'
    const slow = 'http://garten.example/slow'
    world.state.down = failing
    world.answers.GetLinkCounts = {
      Links: [
        { Url: slow, Count: 3 },
        { Url: 'http://garten.example/other', Count: 1 },
      ],
      TotalPages: 1,
    }
    let finished = false
    const send: typeof world.send = async (request) => {
      const url = new URL(request.url)
      if (links ? url.searchParams.get('link') === slow : url.pathname.endsWith('/GetPageStats')) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        finished = true
      }
      return world.send(request)
    }
    const report = bingReport(send, 'access-one', 'http://garten.example/', 'garten.example')
    if (links) assert.equal((await report).links, null)
    else await assert.rejects(report, { issue: 'unavailable' })
    assert.equal(finished, true)
  })
}
