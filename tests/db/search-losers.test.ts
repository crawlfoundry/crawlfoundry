import assert from 'node:assert/strict'
import { test } from 'node:test'
import { searchConsole } from '@crawlfoundry/core/providers'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { openActions } from './market-lists-fixture.ts'

await test('search movers include new and disappeared queries and pages', async () => {
  await using t = await setup()
  const { a: site, owner } = t.fixture
  const domain = 'garten.example'
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [site, domain])
  await openActions(t)
  const source = await connectSearch(t, site, owner.subject)
  const now = Date.now()
  const cutoff = new Date(now - 29 * 86400000).toISOString().slice(0, 10)
  const values = (clicks: number) => ({ clicks, impressions: clicks * 10, position: 3 })
  type Asked = { type: string; endDate: string; dimensions: string[] }
  const answerOf = ({ url, body }: { url: string; body?: string | undefined }) => {
    if (!url.includes('searchAnalytics'))
      return JSON.stringify({
        siteEntry: [{ siteUrl: 'sc-domain:' + domain, permissionLevel: 'siteOwner' }],
        sitemap: [],
      })
    const request = JSON.parse(body ?? '{}') as Asked
    if (request.type !== 'web') return '{}'
    const current = request.endDate >= cutoff
    const [by, second] = request.dimensions
    if (!by) return JSON.stringify({ rows: [values(current ? 97 : 550)] })
    if (second || (by !== 'query' && by !== 'page')) return '{}'
    const row = (name: string, clicks: number) => ({
      keys: [by === 'page' ? 'https://' + domain + '/' + name : name],
      ...values(clicks),
    })
    return JSON.stringify({
      rows: current
        ? [row('bleibt', 50), row('neu', 40), row('mehr', 7)]
        : [row('weg', 500), row('bleibt', 45), row('mehr', 5)],
    })
  }
  const google = searchConsole('synthetic-token', (request) => Promise.resolve(answerOf(request)))
  const report = await google.report('sc-domain:' + domain, domain, now)
  const save = async () => {
    await t.admin.query('UPDATE data.measurement_source SET snapshot=$2,fetched_at=$3 WHERE id=$1', [
      source,
      report,
      now,
    ])
  }
  await save()
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const movers = async (by: string, direction: string, minClicks = 1) => {
    const reply = await server.call(program, 'search_opportunities', {
      site,
      view: 'movers',
      by,
      direction,
      minClicks,
    })
    assert.equal(reply.status, 200)
    return reply.body
  }
  for (const by of ['query', 'page'] as const) {
    const prefix = by === 'page' ? 'https://' + domain + '/' : ''
    assert.equal(report.groups[by]?.length, 3)
    assert.deepEqual(report.gone?.[by], [{ name: prefix + 'weg', ...values(500) }])
    const losers = await movers(by, 'losers')
    assert.deepEqual(losers.missing, [])
    assert.partialDeepStrictEqual(losers, {
      page: { total: 1 },
      data: {
        difference: -500,
        items: [
          {
            name: prefix + 'weg',
            difference: -500,
            clicks: 0,
            impressions: 0,
            position: null,
            clicksBefore: 500,
            impressionsBefore: 5000,
            positionBefore: 3,
          },
        ],
      },
    })
    assert.partialDeepStrictEqual(await movers(by, 'winners', 5), {
      page: { total: 2 },
      data: {
        difference: 45,
        items: [
          { name: prefix + 'neu', difference: 40, clicksBefore: 0, positionBefore: null },
          { name: prefix + 'bleibt', difference: 5 },
        ],
      },
    })
  }
  delete report.gone
  await save()
  assert.partialDeepStrictEqual(await movers('query', 'winners'), {
    page: { total: 2 },
    data: { difference: 7 },
    missing: [{ reason: 'no_comparison' }],
  })
})
