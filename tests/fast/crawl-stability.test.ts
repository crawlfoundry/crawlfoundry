import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Fetched, FetchPage } from '@crawlfoundry/contracts/fetch'
import { collect } from '@crawlfoundry/core/worker'
import { csvCell } from '../../packages/core/src/audit-export.ts'

const origin = 'https://garten.auditfixture'
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const text = 'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(30)
const html = (n: string, links: string[], filler = '') =>
  '<html lang="de"><title>Gartenpflege ' +
  n +
  '</title><meta name="description" content="Tipps zur Gartenpflege im Jahreslauf, Teil ' +
  n +
  '"><h1>Gartenpflege ' +
  n +
  '</h1><main><p>' +
  text +
  '</p>' +
  links.map((path) => '<a href="' + path + '">Weiter zu ' + path + '</a>').join('') +
  filler +
  '</main></html>'

// Page n links the next three pages, so click depth grows with n. Answers arrive
// after a random delay, so parallel requests finish in a different order each run.
function site(size: number, jitter = 0, extra: Record<string, Fetched> = {}) {
  const fetch: FetchPage = async ({ path }) => {
    if (jitter) await wait(Math.floor(Math.random() * jitter))
    const known = extra[path]
    if (known) return known
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    if (path !== '/' && !(n >= 1 && n <= size))
      return { ok: true, path, status: 404, html: '', redirects: 0 }
    const links = [1, 2, 3].map((step) => n + step).filter((next) => next <= size)
    return {
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html: html(
        String(n),
        links.map((k) => '/seite/' + k),
      ),
    }
  }
  return fetch
}
const paths = (result: Awaited<ReturnType<typeof collect>>) => {
  assert.ok(result.ok)
  return result.details.pages.map((page) => page.path)
}
const rules = (result: Awaited<ReturnType<typeof collect>>) => {
  assert.ok(result.ok)
  return new Set(result.details.pages.flatMap((page) => page.issues.map((issue) => issue.rule)))
}

await test('the same site and limit yield the same pages in the same order, whatever answers first', async () => {
  const signal = AbortSignal.timeout(30_000)
  const sequential = await collect(origin, randomUUID(), 40, site(80), signal, {})
  const runs = await Promise.all(
    [4, 8, 8].map((parallel) => collect(origin, randomUUID(), 40, site(80, 15), signal, { parallel })),
  )
  for (const run of runs) {
    assert.deepEqual(paths(run), paths(sequential))
    assert.ok(run.ok && sequential.ok)
    assert.deepEqual(
      run.details.pages.map((page) => page.issues),
      sequential.details.pages.map((page) => page.issues),
    )
  }
  // A smaller limit checks the first pages of a larger one: breadth first, then link order.
  const small = await collect(origin, randomUUID(), 15, site(80, 10), signal, { parallel: 6 })
  assert.deepEqual(paths(small), paths(sequential).slice(0, 15))
})

await test('a cut run omits incoming counts, so weak and orphan findings are not reported', async () => {
  const signal = AbortSignal.timeout(30_000)
  const cut = await collect(origin, randomUUID(), 20, site(80), signal, {})
  assert.ok(cut.ok)
  assert.equal(cut.crawl.stop, 'limit')
  assert.equal(cut.coverage, 'partial')
  assert.ok(cut.details.pages.every((page) => page.facts?.links?.incoming === undefined))
  assert.ok(!rules(cut).has('links_weak') && !rules(cut).has('links_orphan'))
  // The complete run of the same site counts incoming links and reports the weak first page.
  const whole = await collect(origin, randomUUID(), 200, site(80), signal, {})
  assert.ok(whole.ok)
  assert.equal(whole.coverage, 'complete')
  assert.equal(whole.details.pages.find((page) => page.path === '/seite/1')?.facts?.links?.incoming, 1)
  assert.ok(rules(whole).has('links_weak'))
})

await test('a links run checks sitemap pages without a link last and marks every listed page', async () => {
  const signal = AbortSignal.timeout(30_000)
  const orphan = '/verwaist'
  const extra: Record<string, Fetched> = {
    [orphan]: { ok: true, path: orphan, status: 200, redirects: 0, html: html('verwaist', ['/']) },
  }
  const sitemap = () => Promise.resolve({ paths: new Set(['/', '/seite/2', orphan]), limited: false })
  const run = await collect(origin, randomUUID(), 100, site(12, 5, extra), signal, {
    sitemap,
    parallel: 4,
  })
  const order = paths(run)
  // Every page found by links comes before the listed page no link reaches.
  assert.equal(order.at(-1), orphan)
  assert.equal(order.length, 14)
  assert.ok(run.ok)
  const byPath = new Map(run.details.pages.map((page) => [page.path, page]))
  assert.equal(byPath.get('/')?.facts?.sitemap, 'added')
  // Listed pages carry fromSitemap whether links or the sitemap found them first.
  assert.equal(byPath.get('/')?.facts?.fromSitemap, true)
  assert.equal(byPath.get('/seite/2')?.facts?.fromSitemap, true)
  assert.equal(byPath.get('/seite/3')?.facts?.fromSitemap, undefined)
  assert.equal(byPath.get(orphan)?.facts?.fromSitemap, true)
  assert.equal(byPath.get(orphan)?.facts?.links?.incoming, 0)
  assert.ok(byPath.get(orphan)?.issues.some((issue) => issue.rule === 'links_orphan'))
  assert.equal(run.crawl.sitemapUnchecked, 0)
  // With a limit below the linked pages the sitemap-only page waits and the run is cut.
  const cut = await collect(origin, randomUUID(), 8, site(12, 5, extra), signal, {
    sitemap,
    parallel: 4,
  })
  assert.deepEqual(paths(cut), order.slice(0, 8))
  assert.ok(cut.ok)
  assert.equal(cut.crawl.stop, 'limit')
})

await test('pages above 512 KiB are checked and reported as large instead of skipped', async () => {
  const signal = AbortSignal.timeout(30_000)
  const big = html('gross', ['/'], '<div>' + 'x'.repeat(700_000) + '</div>')
  const extra: Record<string, Fetched> = {
    '/seite/2': { ok: true, path: '/seite/2', status: 200, redirects: 0, html: big },
  }
  const run = await collect(origin, randomUUID(), 50, site(5, 0, extra), signal, {})
  assert.ok(run.ok)
  const large = run.details.pages.find((page) => page.path === '/seite/2')
  assert.ok(large?.facts)
  assert.ok((large.facts.technical?.bytes ?? 0) > 524288)
  assert.ok(large.issues.some((issue) => issue.rule === 'html_large'))
  assert.equal(run.crawl.stop, undefined)
})

await test('export cells are quoted and spreadsheet formulas stay text', () => {
  assert.equal(csvCell('/a,b'), '"/a,b"')
  assert.equal(csvCell('say "hi"'), '"say ""hi"""')
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"')
  assert.equal(csvCell('-1'), "'-1")
  // Spreadsheets skip spaces before a formula, so these need the same protection.
  assert.equal(csvCell(' =1+1'), "' =1+1")
  assert.equal(csvCell('\u00a0\t@SUM(A1)'), "'\u00a0\t@SUM(A1)")
  assert.equal(csvCell('\uFEFF  +HYPERLINK("x")'), '"\'\uFEFF  +HYPERLINK(""x"")"')
  assert.equal(csvCell(' /pfad'), ' /pfad')
  assert.equal(csvCell(null), '')
  assert.equal(csvCell(200), '200')
})
