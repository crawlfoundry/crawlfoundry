// Crawls that cost money. A program only starts one through a confirmed preview, and no
// path around it exists, neither through another size nor through a service of its own.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { OperationId } from '@crawlfoundry/contracts/access'
import type { Preview } from '@crawlfoundry/contracts/agent/audit-api'
import type { AgentRight } from '@crawlfoundry/contracts/agent/common'
import { digest, getOperation, startAudit, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { work, type Principal } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import type { z } from 'zod'
import { without, type Program, type Reply } from '../agent.ts'
import { buying, hosted, samePendingOrder } from '../purchases.ts'
import { articlePage } from './article-page.ts'

const domain = 'garten.auditfixture'
const codeOf = ({ status, body }: Reply) => [status, body.error, body.reason]

await test('a crawl with a price is bought, never started in silence', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, domain])
  await t.admin.query('UPDATE billing.compute_price SET active=(version=1)')
  await work.markSiteCrawl(t.worker, true)

  const plan = async (program: Program, args: object = { pageLimit: 2000 }) => {
    const { status, body, text } = await t.server.call(program, 'audit_preview', args)
    assert.equal(status, 200, text)
    return body.data as z.infer<typeof Preview>
  }
  const start = (program: Program, args: object) =>
    t.server.call(program, 'audit_start', { action: 'crawl', ...args })
  const crawls = async () =>
    (await t.admin.query('SELECT id FROM jobs.operation WHERE workspace_id=$1', [a])).rowCount
  const job = (id: string) => getOperation(t.app, owner, a, id as OperationId)
  const delivery = { type: 'html', cache: false, ttfb: 801 } as const
  const crawl = (id: string, onPage: () => Promise<unknown> = () => Promise.resolve()) =>
    processAudit(
      t.worker,
      samples(undefined, async ({ path, resource }) => {
        await onPage()
        if (resource === 'asset' && path === '/hidden.css') return { ok: false, reason: 'robots' }
        if (resource === 'asset')
          return {
            ok: true,
            path,
            status: path === '/missing.png' ? 404 : 200,
            redirects: 0,
            asset: true,
            html: '',
            ...(path === '/big.js' && { assetBytes: 1000001, delivery }),
            ...(path === '/empty.png' && { assetBytes: 0 }),
          }
        const reply = await articlePage(path, 49, 'plain')
        if (path === '/' && reply.ok)
          reply.html +=
            '<img src="/missing.png" alt="Logo"><img src="/empty.png" alt="Icon"><script src="/big.js"></script><link rel="stylesheet" href="/hidden.css">'
        return reply
      }),
      id as OperationId,
    )
  const bought = async (program: Program, args?: object) => {
    const { purchase } = await plan(program, args)
    const { state, runs } = await t.confirm(program, purchase?.previewId ?? null)
    assert.equal(state, 'accepted')
    return runs[0] ?? assert.fail()
  }
  const program = await t.server.connect('mcp')
  await t.agree(program)

  await suite.test('no start without a confirmed price', async () => {
    for (const args of [{ pageLimit: 2000 }, { pageLimit: 1 }, { pageLimit: 30, source: 'sitemap' }]) {
      const refused = await start(program, args)
      assert.deepEqual(codeOf(refused), [409, 'conflict', 'needs_purchase'])
      assert.match(refused.text, /audit_preview/)
    }
    const recheck = { action: 'recheck', urls: ['/artikel/1'] }
    assert.deepEqual(codeOf(await start(program, recheck)), [409, 'conflict', 'needs_purchase'])
    // The services behind it, called with a price that nobody confirmed as a purchase.
    const acting = (right: AgentRight): Principal => ({
      ...{ kind: program.channel, digest: digest(program.token), client: '', area: 'audit', right },
      resource: t.server.origin + program.address,
    })
    const consent = { priceVersion: 1, maximumCents: 1, lighthouseUrls: 1 }
    for (const right of ['run', 'buy'] as const) {
      const key = randomUUID()
      await assert.rejects(startSiteCrawl(t.app, acting(right), a, key, { pageLimit: 1, ...consent }))
      await assert.rejects(startSiteCrawl(t.app, acting(right), a, key, { pageLimit: 1 }))
      await assert.rejects(startAudit(t.app, acting(right), a, key, { pageLimit: 1 } as never))
    }
    assert.equal(await crawls(), 0)
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  })

  await suite.test('a program buys exactly the crawl of its preview', async () => {
    const shown = await plan(program)
    assert.partialDeepStrictEqual(shown, {
      ...{ ready: true, free: false, maximumCents: 3, startIn: 'purchase' },
      purchase: {
        ...{ kind: 'audit.crawl', state: 'ready', payer: 'wallet', maximumCents: 3 },
        ...{ availableCents: 1000, running: [], reused: { count: 0 }, supplierUsd: null },
        items: [
          { item: 'crawled_pages', quantity: 2000, unitPrice: '0.00001', fee: null, cents: 2 },
          { item: 'lab_measurements', quantity: 10, unitPrice: '0.0002', fee: null, cents: 1 },
        ],
      },
    })
    const id = shown.purchase?.previewId ?? null
    const purchase = await t.confirm(program, id)
    assert.partialDeepStrictEqual(purchase, { state: 'accepted', maximumCents: 3, chargedCents: null })
    assert.equal(purchase.budget?.periodLeftCents, 1997)
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 3 })
    // The answer got lost and the program confirms again.
    samePendingOrder(purchase, await t.confirm(program, id))
    assert.equal(await crawls(), 1)

    const [run] = purchase.runs
    assert.ok(run && purchase.runs.length === 1)
    const progress = await t.server.call(program, 'audit_overview', { view: 'progress', runId: run })
    assert.partialDeepStrictEqual(progress.body.data, { state: 'queued' })
    // The crawl is on its way, so there is nothing to buy a second time.
    const second = await t.server.connect('api')
    assert.partialDeepStrictEqual((await plan(await t.server.connect('mcp'))).purchase, {
      ...{ state: 'nothing_to_buy', previewId: null, running: [run] },
    })
    const again = await t.server.rest(second, 'POST', `/api/v1/sites/${a}/audits/preview`, {})
    assert.partialDeepStrictEqual(again.body.data, { purchase: { running: [run] } })

    await crawl(run)
    assert.equal((await job(run)).status, 'completed')
    const findings = await t.server.call(program, 'audit_findings', { view: 'list' })
    assert.equal(findings.status, 200)
    const assets = {
      checked: 3,
      unchecked: 1,
      robots: 1,
      limit: 0,
      throttled: 0,
      restricted: 0,
      unreachable: 0,
    }
    assert.partialDeepStrictEqual(findings.body.data, { assetRequestLimit: 500, run: { assets } })
    const details = await t.server.call(program, 'page_details', { url: '/', sections: ['resources'] })
    assert.equal(details.status, 200)
    assert.partialDeepStrictEqual(details.body.data, {
      sections: { resources: { assets: [{ path: '/big.js', delivery }] } },
    })
    for (const [rule, severity] of [
      ['asset_broken', 'error'],
      ['asset_large', 'warning'],
      ['asset_empty', 'warning'],
      ['asset_type', 'warning'],
      ['asset_cache', 'warning'],
      ['asset_slow', 'warning'],
    ] as const) {
      const byRule = await t.server.call(program, 'audit_findings', { view: 'rule', rule })
      assert.equal(byRule.status, 200)
      assert.partialDeepStrictEqual(byRule.body.data, { items: [{ path: '/', count: 1 }] })
      const result = await t.server.rest(
        second,
        'GET',
        `/api/v1/sites/${a}/audits/latest/findings/${rule}`,
      )
      assert.equal(result.status, 200)
      assert.partialDeepStrictEqual(result.body.data, {
        assetRequestLimit: 500,
        run: { assets },
        rule: { rule, severity },
        items: [{ path: '/', count: 1 }],
      })
    }
    // 50 pages cost one cent, the rest is free again.
    const done = await t.confirm(program, id)
    assert.partialDeepStrictEqual(done, { chargedCents: 1, budget: { periodLeftCents: 1999 } })
    assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  })

  await suite.test('checking pages again has a price of its own', async () => {
    const args = { view: 'recheck', urls: ['/artikel/1', '/artikel/2'] }
    const shown = await plan(program, args)
    assert.partialDeepStrictEqual(shown, { pageLimit: 2, startIn: 'purchase' })
    const run = await bought(program, args)
    const { rows } = await t.admin.query<{ urls: string[] }>(
      "SELECT input->'urls' AS urls FROM jobs.operation WHERE id=$1",
      [run],
    )
    assert.deepEqual(rows[0]?.urls, ['/artikel/1', '/artikel/2'])
    await crawl(run)
    assert.equal((await job(run)).status, 'completed')
  })

  await suite.test('skipping the file check omits its coverage and limit', async () => {
    const run = await bought(program, { pageLimit: 30, assets: false })
    await crawl(run)
    assert.equal((await job(run)).status, 'completed')
    const result = await t.server.call(program, 'audit_findings', { view: 'list' })
    assert.equal(result.status, 200)
    const data = result.body.data as { run: object }
    assert.ok(!('assetRequestLimit' in data))
    assert.ok(!('assets' in data.run))
  })

  await suite.test('a connection that may not buy sends the person to the app', async () => {
    const reader = await t.server.connect('mcp', { rights: without('audit', 'buy') })
    assert.partialDeepStrictEqual(await plan(reader), {
      ...{ free: false, maximumCents: 3, startIn: 'app', purchase: null },
    })
    assert.deepEqual(codeOf(await start(reader, { pageLimit: 1 })), [409, 'conflict', 'needs_purchase'])
  })

  await suite.test('without a budget a person decides', async () => {
    const poor = await t.server.connect('mcp')
    const { purchase } = await plan(poor)
    assert.partialDeepStrictEqual(purchase, { state: 'needs_approval', reason: 'no_budget' })
    const asked = await t.confirm(poor, purchase?.previewId ?? null)
    assert.equal(asked.state, 'waiting_approval')
    const before = await crawls()
    const number = asked.approval?.number ?? assert.fail()
    const { offerId, preview } = await t.people.price(owner, a, number)
    await t.people.approve(owner, a, number, {
      ...{ offerId: offerId ?? assert.fail(), maximumCents: preview.maximumCents },
      ...{ supplierUsd: preview.supplierUsd, confirmed: true },
    })
    assert.equal(await crawls(), Number(before) + 1)
    const { state, runs } = await t.confirm(poor, asked.previewId)
    assert.equal(state, 'accepted')
    await crawl(runs[0] ?? assert.fail())
    assert.equal((await t.wallet())?.reserved, 0)
  })

  await suite.test('a new price needs a new preview', async () => {
    const { purchase } = await plan(program)
    await t.admin.query('INSERT INTO billing.compute_price VALUES (2,2,6,2,false,1)')
    await t.admin.query('UPDATE billing.compute_price SET active=(version=2)')
    const refused = await t.server.call(program, 'purchases_confirm', { previewId: purchase?.previewId })
    assert.deepEqual(codeOf(refused).slice(0, 2), [409, 'conflict'])
    assert.equal((await t.wallet())?.reserved, 0)
    assert.equal((await plan(program)).maximumCents, 5)
  })

  await suite.test('a connection that ended stops its crawl before the first page', async () => {
    const each = await t.server.connect('mcp')
    await t.agree(each)
    const run = await bought(each)
    await t.server.end(each)
    let pages = 0
    await crawl(run, () => Promise.resolve(++pages))
    assert.deepEqual([(await job(run)).status, pages], ['blocked', 0])
    assert.equal((await t.wallet())?.reserved, 0)
  })

  await suite.test('a crawl that already runs is delivered', async () => {
    const each = await t.server.connect('mcp')
    await t.agree(each)
    const run = await bought(each)
    let pages = 0
    await crawl(run, async () => {
      if (++pages === 2) await t.setBudget(each, 'end')
    })
    assert.equal((await job(run)).status, 'completed')
    assert.equal((await t.wallet())?.reserved, 0)
  })
})
