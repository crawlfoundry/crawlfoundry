import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { KeywordId, Results } from '@crawlfoundry/contracts/keywords'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { agentServer, without, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { publicRun } from './audit-public-run.ts'
import { day, market } from './market-lists-fixture.ts'

function answer<T>(reply: Reply) {
  assert.equal(reply.status, 200, reply.text)
  return {
    data: reply.body.data as T,
    missing: reply.body.missing as Missing[],
    coverage: reply.body.coverage,
  }
}

type Finding = { rule: string; severity: string; since: string | null; count?: number }
type Page = {
  sections: {
    summary: { status: number; warnings: number; notices: number }
    findings: { total: number; items: Finding[] }
  }
}
const answerOf = ({ path, resource }: Parameters<FetchPage>[0]): Awaited<ReturnType<FetchPage>> => {
  if (resource === 'link') return { ok: true, path, html: '', redirects: 0, link: true, status: 200 }
  if (path === '/c') return { ok: true, path, html: '', redirects: 0, status: 404 }
  const links =
    path === '/'
      ? [...'abcdefghi'].map((name) => `<a href="/${name}">Page ${name}</a>`).join('')
      : '<a href="/">Start</a>'
  const title = path === '/b' ? '' : `<title>Gartenpflege im Jahr, Teil ${path}</title>`
  const html = `<html lang="de"><head>${title}</head><body><h1>Pflege ${path}</h1>
    <main><p>${('Rasen und Beete ' + path + ' brauchen Pflege. ').repeat(40)}</p>${links}</main></body></html>`
  return { ok: true, path, html, redirects: 0, status: 200 }
}
const fetchPage: FetchPage = (job) => Promise.resolve(answerOf(job))

await test('audit answers', async (suite) => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const worker = await t.worker()
  use.defer(() => worker.close())
  let program = await server.connect('mcp')
  const call = (name: string, args: object = {}) => server.call(program, name, args)
  const page = async (url: string) =>
    answer<Page>(await call('page_details', { url, sections: ['summary', 'findings'] }))
  const crawl = async (limit: number, checkPending = false) => {
    await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [t.fixture.a])
    const id = await publicRun(t, worker, limit)
    if (checkPending) {
      program = await server.connect('mcp')
      assert.match(answer(await call('audit_pages')).missing[0]?.next ?? '', /wait/i)
    }
    await processAudit(worker, samples(undefined, fetchPage), id)
    program = await server.connect('mcp')
  }

  await suite.test('no completed audit differs from an unknown page', async () => {
    for (const name of ['audit_findings', 'audit_pages', 'audit_links', 'page_details']) {
      const { data, missing } = answer<{ run: null }>(
        await call(name, name === 'page_details' ? { url: '/' } : {}),
      )
      assert.equal(data.run, null)
      assert.equal(missing[0]?.reason, 'not_measured')
      assert.match(missing[0]?.next ?? '', /audit_start/)
    }
    await crawl(35, true)
    const unknown = await call('page_details', { url: '/absent' })
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.error, 'not_found')
  })

  await suite.test('REST and MCP share audit priorities without the search grant', async () => {
    const rights = without('search_console', 'read')
    const api = await server.connect('api', { rights })
    const mcp = await server.connect('mcp', { rights })
    const path = `/api/v1/sites/${t.fixture.a}/audits/latest/priorities`
    const rest = answer(await server.rest(api, 'GET', path))
    const tool = answer(await server.call(mcp, 'audit_pages', { view: 'priorities' }))
    assert.deepEqual(rest.data, tool.data)
    for (const result of [rest, tool]) assert.ok(result.missing.some((gap) => gap.reason === 'no_right'))
    // One kind of finding and the depth of one folder answer alike on both ways.
    for (const [address, name, ask] of [
      ['priorities?kind=duplicate', 'audit_pages', { view: 'priorities', kind: 'duplicate' }],
      ['links/depth?folder=%2F', 'audit_links', { view: 'depth', folder: '/' }],
    ] as const) {
      const way = `/api/v1/sites/${t.fixture.a}/audits/latest/${address}`
      const one = answer<{ items: unknown[] }>(await server.rest(api, 'GET', way))
      assert.deepEqual(one.data, answer(await server.call(mcp, name, ask)).data)
      if (name === 'audit_links') assert.ok(one.data.items.length)
    }
  })

  await suite.test('page details count all findings and show the worst first', async () => {
    const all = (await page('/b')).data.sections.findings.items
    const brief = answer<Page>(await call('page_details', { url: '/b' })).data.sections.findings
    const levels = ['error', 'warning', 'info']
    const ordered = all.toSorted((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity))
    assert.equal(brief.total, all.length)
    assert.equal(brief.items[0]?.severity, 'error')
    assert.deepEqual(brief.items, ordered.slice(0, 5))
    assert.deepEqual(all, ordered)
  })

  await suite.test('notices do not increase warnings', async () => {
    const { summary, findings } = (await page('/b')).data.sections
    assert.ok(summary.notices > 0)
    assert.equal(summary.notices, findings.items.filter((f) => f.severity === 'info').length)
    assert.equal(summary.warnings, findings.items.filter((f) => f.severity === 'warning').length)
  })

  await suite.test('only occurrences have a count', async () => {
    for (const [rule, url, status] of [
      ['http_error', '/c', 404],
      ['title_missing', '/b', 200],
    ] as const) {
      const result = await call('audit_findings', { view: 'rule', rule })
      const row = answer<{ items: { path: string; status: number }[] }>(result).data.items.find(
        (item) => item.path === url,
      )
      assert.ok(row)
      assert.equal(row.status, status)
      assert.ok(!Object.hasOwn(row, 'count'))
      const { summary, findings } = (await page(url)).data.sections
      assert.equal(summary.status, status)
      const finding = findings.items.find((item) => item.rule === rule)
      assert.ok(finding)
      assert.ok(!Object.hasOwn(finding, 'count'))
    }
  })

  await suite.test('a limited audit breaks the comparable series', async () => {
    await crawl(4)
    // Only a complete crawl proves losses, paths and twins. Single rules still count.
    const partial = answer<{ items: { kind: string }[] }>(
      await call('audit_pages', { view: 'priorities' }),
    )
    assert.ok(partial.data.items.length)
    assert.ok(partial.data.items.every((item) => item.kind === 'rule'))
    const { data } = answer<{ points: { complete: boolean }[] }>(
      await call('audit_overview', { view: 'trends' }),
    )
    assert.deepEqual(
      data.points.map((point) => point.complete),
      [true, false],
    )
    const details = await page('/b')
    const items = details.data.sections.findings.items
    assert.equal(items.find((row) => row.rule === 'title_missing')?.since, null)
    assert.ok(details.missing.some((gap) => gap.reason === 'no_comparison'))
  })
})

await test('ranking answers', async (suite) => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const { a, owner } = t.fixture
  await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [a])
  const server = use.use(await agentServer(t))
  const program = await server.connect('mcp')
  const ask = async <T>(name: string, args: object = {}) =>
    answer<T>(await server.call(program, name, args))
  const add = async (phrase: string) => {
    const { ids } = await importKeywords(t.app, owner, a, {
      ...market,
      source: 'manual',
      list: null,
      tracked: true,
      maximumCents: 0,
      entries: [{ phrase, topic: null }],
    })
    return ids[0] ?? assert.fail()
  }
  const measure = (id: KeywordId, ago: number, place: number | null, path = '/a', depth = 100) => {
    const value: Results = {
      depth,
      results: Array.from({ length: depth }, (_, i) => ({
        ...{ absolute: i + 1, organic: i + 1, title: 'Titel' },
        url: i + 1 === place ? 'https://garten.example' + path : `https://andere${i}.example/`,
      })),
    }
    const observedAt = Date.now() - ago * day
    return addReading(t.app, owner, a, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value },
    })
  }

  const old = await add('alt gemessen')
  await measure(old, 80, 2)
  const current = await add('aktuell')
  await measure(current, 1, 4)
  await suite.test('an old position stays visible without counting as new', async () => {
    const summary = await ask<{ verdict: string; current: { top10: number } }>('rankings_get')
    assert.deepEqual(summary.coverage, { known: 1, total: 2, unmeasured: 1 })
    assert.equal(summary.data.current.top10, 1)
    assert.match(summary.data.verdict, /1 keyword was not measured/)
    const { data } = await ask<{
      items: { id: string; position: number | string | null; status: string | null }[]
    }>('rankings_keywords', { baseline: 'previous', fields: ['all'] })
    const row = data.items.find((item) => item.id === old)
    assert.equal(row?.position, 2)
    assert.equal(row?.status, null)
    const movers = await ask<{ new: { id: string }[] }>('rankings_get', {
      view: 'movers',
      baseline: 'previous',
    })
    assert.ok(!movers.data.new.some((item) => item.id === old))
  })

  const switcher = await add('wechsel')
  await measure(switcher, 20, 4)
  await measure(switcher, 10, 5, '/b')
  await measure(switcher, 1, null, '/b', 10)
  await suite.test('the report includes page switches without simultaneous hits', async () => {
    type Section = { chapter: string; text: string; table: { total: number; rows: string[][] } }
    const { data } = await ask<{ sections: Section[] }>('reports_get', {
      view: 'preview',
      period: '1m',
      chapters: ['cannibal'],
      language: 'en',
      rows: 10,
    })
    const section = data.sections.find((s) => s.chapter === 'cannibal')
    assert.ok(section)
    assert.equal(section.table.total, 1)
    assert.match(section.text, /one search term/)
    assert.deepEqual(section.table.rows[0], ['wechsel', '–', '/a → /b'])
  })

  await suite.test('both keyword views respect the last search depth', async () => {
    for (const view of ['cannibalization', 'serp_keywords']) {
      const { data } = await ask<{ items: { phrase: string; position: string }[] }>('rankings_get', {
        view,
        fields: ['all'],
      })
      assert.equal(data.items.find((row) => row.phrase === 'wechsel')?.position, '>10')
    }
  })

  await suite.test('diagnosis needs a measured pair', async () => {
    for (const keywordId of [await add('nie gemessen'), current]) {
      const { data, missing } = await ask<{
        detected: boolean | null
        lost: number | null
        summary: string
        nextStep: string
        gaps: { gap: string }[]
      }>('rankings_keywords', { view: 'diagnosis', keywordId })
      assert.equal(data.detected, null)
      assert.equal(data.lost, null)
      assert.doesNotMatch(data.summary, /show no loss/)
      assert.ok(data.gaps.some(({ gap }) => gap === 'noMeasurementBefore'))
      assert.match(data.nextStep, /measure/i)
      assert.ok(missing.some((gap) => gap.reason === 'no_comparison'))
    }
  })
})
