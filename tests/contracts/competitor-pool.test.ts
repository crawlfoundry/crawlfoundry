// The competitor pool over HTTP (docs/competitors.md): editors change it,
// readers only read, a foreign or unknown website answers alike, and the
// fixed competitors of rankings are the confirmed hosts of the same pool.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AnalysisPrices, CompetitorPool, PoolResult } from '@crawlfoundry/contracts/competitors'
import { GapChanged, KeywordGaps } from '@crawlfoundry/contracts/competitor-insights'
import { ExportFile } from '@crawlfoundry/contracts/exports'
import { MarketQuote, marketPreviewHeader } from '@crawlfoundry/contracts/market-orders'
import { FixedCompetitors } from '@crawlfoundry/contracts/rankings'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login } from '../client.ts'

async function member(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1'
  const data = Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie } })).json())
  const stamp = (site: string) =>
    data.sites.find((row) => row.workspaceId === site)?.accessRevision ??
    data.sites[0]?.accessRevision ??
    'missing'
  return (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    site: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(root + '/workspaces/' + site + '/' + path, {
      method,
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': stamp(site),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
}

await test('competitor pool routes enforce roles and the website', async () => {
  await using t = await local({ worker: false })
  const { a, b } = t.fixture
  const owner = await member(t, 'owner')
  const reader = await member(t, 'reader')
  const other = await member(t, 'other')

  const empty = CompetitorPool.parse(
    await (await owner('POST', 'competitors/pool/list', a, { state: 'confirmed' })).json(),
  )
  assert.equal(empty.counts.confirmed, 0)
  assert.equal(empty.canManage, true)

  const taken = await owner('PUT', 'competitors/pool', a, {
    domain: 'www.Rival.example',
    state: 'confirmed',
    source: 'analysis',
  })
  assert.equal(taken.status, 200)
  assert.deepEqual(PoolResult.parse(await taken.json()).entry?.sources, ['analysis'])
  // The same host is a fixed competitor of rankings.
  const fixed = FixedCompetitors.parse(
    await (await owner('GET', 'rankings/competitors/fixed', a)).json(),
  )
  assert.deepEqual(
    fixed.items.map((x) => x.host),
    ['rival.example'],
  )

  // The reader reads, never changes.
  const seen = CompetitorPool.parse(await (await reader('POST', 'competitors/pool/list', a, {})).json())
  assert.equal(seen.canManage, false)
  assert.equal(seen.items[0]?.host, 'rival.example')
  await expectProblem(
    await reader('PUT', 'competitors/pool', a, { domain: 'x.example', state: 'confirmed' }),
    403,
  )
  await expectProblem(await reader('DELETE', 'competitors/pool', a, { domain: 'rival.example' }), 403)

  const gaps = KeywordGaps.parse(await (await reader('POST', 'competitors/gaps', a, {})).json())
  assert.deepEqual(gaps.missing, ['rival.example'])
  const selection = { kind: 'phrases', phrases: ['Rosen'] }
  const hide = { selection, action: { do: 'hide' } }
  for (const action of ['hide', 'show', 'save', 'task'])
    await expectProblem(
      await reader('POST', 'competitors/gaps/change', a, { selection, action: { do: action } }),
      403,
    )
  const done = await owner('POST', 'competitors/gaps/change', a, hide)
  assert.equal(GapChanged.parse(await done.json()).changed, 1)
  const file = { kind: 'competitors.keyword_gaps', format: 'json', filter: {} }
  const refused = await reader('POST', 'competitors/export', a, file)
  await expectProblem(refused.clone(), 409, 'conflict')
  assert.partialDeepStrictEqual(await refused.json(), { reason: 'missing_list' })
  const exported = await reader('POST', 'competitors/export', a, {
    ...file,
    kind: 'competitors.keywords',
    filter: { period: { from: '2026-01-01', to: '2026-01-02' }, filter: { search: 'zzzz-absent' } },
  })
  assert.equal(ExportFile.parse(await exported.json()).rows, 0)
  await expectProblem(await reader('POST', 'competitors/gaps', a, { kind: 'invalid' }), 400)
  await expectProblem(
    await owner('POST', 'competitors/export', a, { ...file, kind: 'reports.report' }),
    400,
  )

  // A foreign website answers like an unknown one, for reads and writes.
  for (const call of [
    ['POST', 'competitors/pool/list', {}],
    ['POST', 'competitors/gaps', { kind: 'exclusive' }],
    ['POST', 'competitors/gaps/change', hide],
    ['POST', 'competitors/export', file],
    ['PUT', 'competitors/pool', { domain: 'x.example', state: 'confirmed' }],
    ['DELETE', 'competitors/pool', { domain: 'rival.example' }],
  ] as const) {
    const foreign = await other(call[0], call[1], a, call[2])
    const unknown = await other(call[0], call[1], randomUUID(), call[2])
    assert.equal(foreign.status, unknown.status)
    assert.ok(foreign.status === 403 || foreign.status === 404, String(foreign.status))
    const code = async (r: Response) => ((await r.json()) as { error?: string }).error
    assert.equal(await code(foreign), await code(unknown))
  }
  // The reader has no grant on website b.
  assert.notEqual((await reader('POST', 'competitors/pool/list', b, {})).status, 200)

  // Without the app headers, with a query string or with an invalid body: refused.
  await expectProblem(
    await owner('POST', 'competitors/pool/list', a, {}, { 'X-Crawl-Session': '' }),
    403,
  )
  await expectProblem(await owner('POST', 'competitors/pool/list?state=hidden', a, {}), 400)
  await expectProblem(
    await owner('PUT', 'competitors/pool', a, { domain: 'x.example', state: 'kept' }),
    400,
  )
  await expectProblem(
    await owner('PUT', 'competitors/pool', a, { domain: 'garten.example', state: 'confirmed' }),
    400,
  )
  const rename = {
    domain: 'rival.example',
    state: 'confirmed',
    expectedUpdatedAt: seen.items[0].updatedAt,
    label: 'A'.repeat(80),
  }
  await expectProblem(
    await owner('PUT', 'competitors/pool', a, { ...rename, label: rename.label + 'B' }),
    400,
  )
  await expectProblem(await reader('PUT', 'competitors/pool', a, rename), 403)
  const renamed = PoolResult.parse(await (await owner('PUT', 'competitors/pool', a, rename)).json())
  assert.equal(renamed.entry?.label, rename.label)
  await expectProblem(await owner('PUT', 'competitors/pool', a, rename), 409, 'conflict')
  await expectProblem(
    await owner('DELETE', 'competitors/pool', a, {
      domain: rename.domain,
      expectedUpdatedAt: rename.expectedUpdatedAt,
    }),
    409,
    'conflict',
  )
  // Website b keeps its own pool.
  const poolB = CompetitorPool.parse(await (await owner('POST', 'competitors/pool/list', b, {})).json())
  assert.equal(poolB.counts.confirmed, 0)
  assert.equal((await owner('DELETE', 'competitors/pool', a, { domain: 'rival.example' })).status, 200)
  await expectProblem(await owner('DELETE', 'competitors/pool', a, { domain: 'rival.example' }), 404)
})

await test('competitor prices opt into a preview bound to one authorized cell', async () => {
  await using t = await local({ worker: false, marketPurchases: { manual: true } })
  const { a } = t.fixture
  const owner = await member(t, 'owner')
  const reader = await member(t, 'reader')
  const other = await member(t, 'other')
  const domain = 'garten.example'
  const rival = 'rosen.example'
  const day = new Date().toISOString().slice(0, 10)
  const period = {
    market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
    from: day,
    to: day,
  }
  const body = { ...period, domains: [domain], gaps: [{ domain, rival, module: 'gap' }] }
  const optIn = { [marketPreviewHeader]: '1' }
  const path = 'competitors/prices'
  const legacy = AnalysisPrices.parse(await (await owner('POST', path, a, body)).json())
  assert.ok(legacy.items.length && legacy.items.every((p) => !('previewId' in p)))
  const prices = AnalysisPrices.parse(await (await owner('POST', path, a, body, optIn)).json())
  const gap = prices.items.find((p) => p.module === 'gap')
  assert.ok(gap?.previewId)
  assert.equal(new Set(prices.items.map((p) => p.previewId)).size, prices.items.length)
  const quote = async (report: unknown) =>
    MarketQuote.parse(
      await (
        await owner('POST', 'documents/quote-market', a, {
          selection: { ...period, kind: 'domainSnapshot', domain, page: 1 },
          refresh: false,
          report,
          previewId: gap.previewId,
        })
      ).json(),
    )
  assert.equal((await quote({ type: 'gap', rival })).matchesPreview, true)
  assert.equal((await quote({ type: 'gap', rival: 'blumen.example' })).matchesPreview, false)
  assert.equal((await quote({ type: 'pages' })).matchesPreview, false)
  const read = AnalysisPrices.parse(await (await reader('POST', path, a, body, optIn)).json())
  assert.equal(read.canBuy, false)
  assert.deepEqual(read.items, [])
  const foreign = await other('POST', path, a, body, optIn)
  assert.ok(foreign.status === 403 || foreign.status === 404)
})
