import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerSizes, pageSizes } from '@crawlfoundry/contracts/agent/common'
import { PageSection } from '@crawlfoundry/contracts/agent/page'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { getOperation, pageDetails, saveAuditExceptions } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { samples } from '@crawlfoundry/worker/sample'
import type { ZodType } from 'zod'
import { agentServer, type Program } from '../agent.ts'
import { setup } from '../setup.ts'
import { publicRun } from './audit-public-run.ts'
import { connectSearch, watchPages } from './index-fixture.ts'
import {
  aiVisits,
  connectVisitors,
  readAt,
  result,
  saveBehavior,
  savePeriod,
  searchOn,
  storeReport,
  traffic,
} from './measured-fixture.ts'

// A website with 100 addresses of about 450 characters. A tool answers briefly all the
// same: fewer rows, and page.next goes on after the last one.
const count = 100
const slug = 'rosen-und-hecken-im-herbst-richtig-schneiden-'.repeat(11).slice(0, 440)
const path = (n: number) => `/ratgeber/${n}-${slug}`
const paths = Array.from({ length: count }, (_, index) => path(index + 1))
const website =
  (round: 1 | 2): FetchPage =>
  ({ path: asked, resource }) => {
    const page = { path: asked, redirects: 0 }
    if (resource === 'link')
      return Promise.resolve({ ...page, ok: true, html: '', link: true, status: 404 })
    const n = asked === '/' ? 0 : paths.indexOf(asked) + 1
    if (asked !== '/' && !n) return Promise.resolve({ ...page, ok: true, status: 404, html: '' })
    const links = [n + 1, n + 2, n + 3].filter((next) => next <= count).map(path)
    const html = `<html lang="de"><head>${round === 1 ? `<title>${slug} ${n}</title>` : ''}
      <link rel="canonical" href="${asked}"></head><body><h1>Pflege ${n}</h1><main>
      <p>${'Rasen, Beete und Hecken brauchen unterschiedliche Pflege. '.repeat(20)}</p>
      ${[...links, `/weg/${n}-${slug}`].map((to) => `<a href="${to}">${slug.slice(0, 90)}</a>`).join('')}
      <a href="https://verband.linkziel.auditfixture/${slug}${n}">Verband</a></main></body></html>`
    return Promise.resolve({ ...page, ok: true, status: 200, html })
  }

await test('tools answer briefly about a website with very long addresses', async (suite) => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  for (const round of [1, 2] as const) {
    await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [a])
    const id = await publicRun(t, worker, count * 2 + 10)
    await processAudit(worker, samples(undefined, website(round)), id)
    assert.ok((await getOperation(t.app, owner, a, id)).auditId)
  }
  await worker.close()
  const { ids } = await saveAuditExceptions(t.app, owner, a, {
    exceptions: paths
      .slice(0, 40)
      .map((one) => ({ rule: 'title_missing', scope: 'page', path: one, reason: slug.slice(0, 200) })),
  })
  const details = await pageDetails(t.app, owner, a, { url: path(5) })
  assert.equal(details.page.path, path(5))
  const exceptionId = ids[4]
  assert.ok(exceptionId)
  const auditIds: Record<string, string> = {
    auditId: details.run.auditId,
    pageId: details.page.urlId,
    exceptionId,
  }

  const url = (one: string) => 'https://garten.auditfixture' + one
  const gsc = await connectSearch(t, a, owner.subject)
  const sitemap = {
    ...{ submittedAt: 1, downloadedAt: 1, pending: false },
    ...{ errors: 0, warnings: 0, pages: 20 },
  }
  const base = searchOn('garten.auditfixture')
  await storeReport(t, gsc, {
    ...base,
    groups: { ...base.groups, page: paths.map((one) => result(url(one), [9, 900, 9], [20, 999, 5])) },
    queryPages: paths.map((one) => ({ ...result('rosen schneiden', [5, 90, 9]), page: url(one) })),
    sitemaps: paths.slice(0, 20).map((one) => ({ path: url(one), ...sitemap })),
  })
  await watchPages(t, a, gsc, paths, readAt)
  const counter = await connectVisitors(t, a)
  const visited = { value: 30, before: 20, share: 1 }
  await storeReport(t, counter, {
    ...traffic,
    groups: { ...traffic.groups, page: paths.map((name) => ({ name, ...visited })) },
    goals: { ...traffic.goals, entries: paths.map((one) => ({ path: one, visits: 28, events: 2 })) },
  })
  await savePeriod(t, counter, 30, {
    ...{ kind: 'traffic', current: traffic.current, previous: traffic.previous },
    ai: { ...aiVisits, pages: paths.slice(0, 50).map((one) => ({ path: one, value: 6, before: 2 })) },
  })
  await saveBehavior(
    t,
    counter,
    paths.flatMap((one) => [
      { path: one, event: 'view', target: '', n: 40 },
      { path: one, event: 'dead', target: '12', n: 8 },
    ]),
  )

  await using server = await agentServer(t)
  const ask = (program: Program, name: string, args: object) =>
    server.call(program, name, { site: a, ...args })
  for (const area of ['audit', 'search_console', 'visitors'] as const)
    await suite.test(area, async () => {
      const program = await server.connect('mcp')
      const over: string[] = []
      for (const { name, choice, uses } of capabilities.tools)
        for (const [way, use] of uses) {
          if (use.area !== area || use.right !== 'read' || use.id === 'audit.progress') continue
          // Without the filters of the example, so that lists are as long as they get.
          const shape: Record<string, ZodType> = use.input.mcp.shape
          const needed = Object.entries(use.example)
            .filter(([field]) => !shape[field]?.safeParse(undefined).success)
            .map(
              ([field, value]) =>
                [field, area === 'audit' ? (auditIds[field] ?? value) : value] as const,
            )
          const args = {
            ...{ ...Object.fromEntries(needed), ...(choice && { [choice]: way }) },
            ...('url' in use.example && { url: path(5) }),
            // A recheck names its pages or a rule.
            ...('urls' in use.example && { urls: [path(5)] }),
          }
          const sizes = [
            [args, answerSizes.usual],
            ...(use.paged ? [[{ ...args, limit: pageSizes.mcp.most }, answerSizes.most] as const] : []),
          ] as const
          for (const [input, room] of sizes) {
            let cursor: string | null = null
            for (const page of [1, 2, 3]) {
              if (page > 1 && !cursor) break
              const { status, body, text } = await server.call(program, name, {
                ...(use.reach === 'site' && { site: a }),
                ...input,
                ...(cursor && { cursor }),
              })
              assert.equal(status, 200, `${use.id}: ${text}`)
              const size = JSON.stringify(body).length
              if (size > room) over.push(`${use.id} answered ${size} characters on page ${page}`)
              cursor = (body as { page: { next: string | null } | null }).page?.next ?? null
            }
          }
        }
      assert.deepEqual(over, [])
    })
  await suite.test('one page with every section stays within the largest answer', async () => {
    const program = await server.connect('mcp')
    const { status, body, text } = await ask(program, 'page_details', {
      ...{ url: path(5), sections: PageSection.options },
    })
    assert.equal(status, 200, text)
    const size = JSON.stringify(body).length
    assert.ok(size <= answerSizes.most, `${size} characters`)
  })
  await suite.test('page.next loses no row', async () => {
    const program = await server.connect('mcp')
    const every = async (name: string, args: object) => {
      const seen: string[] = []
      let answers = 0
      let cursor: string | null = null
      do {
        const { status, body, text } = await ask(program, name, { ...args, ...(cursor && { cursor }) })
        assert.equal(status, 200, text)
        const { data, page } = body as {
          data: { items: Record<string, string>[] }
          page: { next: string | null; total: number }
        }
        assert.ok(data.items.length > 0)
        seen.push(...data.items.map((row) => row.path ?? row.name ?? ''))
        cursor = page.next
        answers++
        if (!cursor) assert.equal(seen.length, page.total)
      } while (cursor)
      assert.equal(new Set(seen).size, seen.length)
      assert.ok(answers > count / pageSizes.mcp.usual, `${name} took ${answers} answers`)
      return seen
    }
    const known = await every('audit_pages', { view: 'list' })
    assert.ok(paths.every((one) => known.includes(one)))
    const entries = await every('visitors', { view: 'conversions' })
    assert.deepEqual(entries, paths)
  })
})
