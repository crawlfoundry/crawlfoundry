import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { openDatabase, work } from '@crawlfoundry/database'
import { getOperation, policy, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { searchConsole } from '@crawlfoundry/core/providers'
import { samples } from '@crawlfoundry/worker/sample'
import { connectSearch } from '../db/index-fixture.ts'
import { launch } from './browser.ts'
import type { local } from '../../tools/local.ts'

// A reserved name such as garten.example cannot be crawled.
const domain = 'garten.auditfixture'
const text = (topic: string) =>
  `<p>${`${topic} im Garten braucht Pflege, Wasser und einen guten Platz. `.repeat(30)}</p>`
const link = (path: string) => `<a href="${path}">${path.split('/').at(-2) || 'Start'}</a> `
const paths = (folder: string, count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => `/${folder}/${folder.split('/').at(-1)}-${from + i}/`)

const shop = paths('shop', 18)
const guide = paths('ratgeber', 14)
const service = paths('leistungen', 6)
const island = paths('aktion-2024', 7)
const lost = guide.slice(0, 3)

// A garden shop with a menu, a chain of guide pages and an old campaign nobody links to.
// The relaunch takes the shop out of the menu and blocks the best guides.
function website(relaunch: boolean) {
  const page = (path: string, links: string[], head = '', menu: string[] = []) => {
    const name = path === '/' ? 'Gartenbau Nord' : path.split('/').at(-2)!
    const title =
      relaunch && service.slice(0, 4).includes(path) ? '' : `<title>${name} bei Gartenbau Nord</title>`
    return `<html lang="de"><head>${title}<meta name="description" content="${name} für deinen Garten in Hamburg"><meta name="viewport" content="width=device-width">${head}</head><body><nav>${menu.map(link).join('')}</nav><main><h1>${name}</h1>${text(name)}${links.map(link).join('')}</main></body></html>`
  }
  const pages: Record<string, string> = {
    '/': page('/', [], '', [
      '/ratgeber/',
      '/leistungen/',
      ...(relaunch ? [] : ['/shop/', ...shop.slice(0, 6)]),
    ]),
    '/shop/': page('/shop/', shop),
    '/ratgeber/': page('/ratgeber/', [guide[0]!, guide[1]!]),
    '/leistungen/': page('/leistungen/', [...service, ...(relaunch ? [guide.at(-1)!] : [])]),
  }
  for (const [i, path] of guide.entries())
    pages[path] = page(
      path,
      [guide[i + 2], relaunch && i === 13 ? '/shop/' : undefined].filter((next) => next !== undefined),
      relaunch && lost.includes(path) ? '<meta name="robots" content="noindex">' : '',
    )
  for (const path of [...shop, ...service]) pages[path] = page(path, ['/'])
  for (const [i, path] of island.entries()) pages[path] = page(path, [island[(i + 1) % island.length]!])
  return pages
}

export async function auditSite(
  t: Awaited<ReturnType<typeof local>>,
  cleanup: AsyncDisposableStack,
  options: { runs?: 1 | 2; search?: boolean } = {},
) {
  const { a, owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, domain])
  await work.markSiteCrawl(worker, true)
  const crawl = async (pages: Record<string, string>, pageLimit = 100) => {
    const listed = Object.keys(pages)
    const sample = samples(undefined, ({ path, origin, resource }) => {
      const answer = { ok: true as const, path, redirects: 0 }
      if (path === '/sitemap.xml') {
        const urls = listed.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')
        return Promise.resolve({ ...answer, status: 200, html: `<urlset>${urls}</urlset>` })
      }
      if (resource && resource !== 'sitemap')
        return Promise.resolve({ ...answer, status: resource === 'robots' ? 404 : 200, html: '' })
      return Promise.resolve({ ...answer, status: pages[path] ? 200 : 404, html: pages[path] ?? '' })
    })
    const { operationId } = await startSiteCrawl(t.db, owner, a, randomUUID(), {
      pageLimit,
      rendering: 'off',
    })
    await processAudit(worker, sample, operationId)
    const { auditId } = await getOperation(t.db, owner, a, operationId)
    assert.ok(auditId)
    return auditId
  }
  const before = options.runs === 1 ? undefined : await crawl(website(false))
  const after = await crawl(website(true))
  if (options.search) {
    const clicks: [string, number][] = [
      ...lost.map((path, i): [string, number] => [path, 640 - i * 190]),
      ...shop.map((path, i): [string, number] => [path, 150 - i * 7]),
      ...service.map((path, i): [string, number] => [path, 60 - i * 9]),
      ['/', 410],
    ]
    const values = (count: number) => ({ clicks: count, impressions: count * 18, position: 4 })
    const google = searchConsole('synthetic-token', ({ url, body }) => {
      if (!url.includes('searchAnalytics'))
        return Promise.resolve(
          JSON.stringify({
            siteEntry: [{ siteUrl: 'sc-domain:' + domain, permissionLevel: 'siteOwner' }],
            sitemap: [],
          }),
        )
      const { type, dimensions } = JSON.parse(body ?? '{}') as { type: string; dimensions: string[] }
      if (type !== 'web' || dimensions.length > 1) return Promise.resolve('{}')
      if (!dimensions.length) return Promise.resolve(JSON.stringify({ rows: [values(3000)] }))
      if (dimensions[0] !== 'page') return Promise.resolve('{}')
      const rows = clicks.map(([path, count]) => ({
        keys: ['https://' + domain + path],
        ...values(count),
      }))
      return Promise.resolve(JSON.stringify({ rows }))
    })
    const source = await connectSearch({ admin, epoch: t.epoch }, a, owner.subject)
    const now = Date.now()
    await admin.query('UPDATE data.measurement_source SET snapshot=$2,fetched_at=$3 WHERE id=$1', [
      source,
      await google.report('sc-domain:' + domain, domain, now),
      now,
    ])
  }
  const browser = await launch()
  cleanup.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const route = (report: string, rest = '') => `${t.origin}/#/audit?site=${a}&report=${report}${rest}`
  const open = async (address: string) => {
    await page.goto(address)
    await page.getByRole('button', { name: 'Demo öffnen', exact: true }).first().click()
  }
  return { a, page, errors, before, after, crawl, website, route, open, lost, shop, island }
}
