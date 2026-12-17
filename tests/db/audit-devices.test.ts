import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { auditPerformance, getAuditSummary, getOperation, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { listScopes, work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

// Rule set 13. Synthetic pages only, no adapter opens a connection. The shop template
// carries more text, structured data and links on desktop, the tips are identical.
// The contact page is noindex only on mobile.
const garden = 'geraete.auditfixture'
const text = (n: number) => '<p>' + 'Rasen und Beete brauchen Pflege. '.repeat(n) + '</p>'
const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">'
const shops = Array.from({ length: 6 }, (_, i) => '/shop/' + (i + 1))
const tips = Array.from({ length: 6 }, (_, i) => '/tipps/' + (i + 1))
const html = (path: string, desktop: boolean) =>
  path === '/'
    ? `<html lang="de"><title>Gartenbedarf Start</title>${viewport}<main><h1>Garten</h1>${text(30)}` +
      [...shops, ...tips, '/kontakt'].map((p) => `<a href="${p}">${p}</a>`).join('') +
      '</main></html>'
    : path === '/kontakt'
      ? `<html lang="de"><title>Gartenbedarf Kontakt</title>${viewport}` +
        (desktop ? '' : '<meta name="robots" content="noindex">') +
        `<main><h1>Kontakt</h1>${text(25)}</main></html>`
      : path.startsWith('/shop/')
        ? `<html lang="de"><title>Gartenbedarf ${path}</title>${viewport}` +
          (desktop
            ? '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Spaten"}</script>'
            : '') +
          `<div class="shop"><h1>Produkt</h1>${text(desktop ? 60 : 8)}` +
          (desktop
            ? ['a', 'b', 'c', 'd'].map((x) => `<a href="/zubehoer/${x}">${x}</a>`).join('')
            : '') +
          '</div></html>'
        : `<html lang="de"><title>Gartentipp ${path}</title>${viewport}<main><h1>Tipp</h1>${text(25)}</main></html>`
const site: FetchPage = ({ path, resource, device }) =>
  Promise.resolve(
    resource
      ? { ok: false, reason: 'unsupported' }
      : { ok: true, path, status: 200, redirects: 0, html: html(path, device === 'desktop') },
  )

await test('a site crawl stores differing desktop values, one device summary and scoped desktop reads', async () => {
  await using t = await setup()
  const { a, c, owner, other } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, garden])
    await work.markSiteCrawl(worker, true)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const { operationId } = await startSiteCrawl(t.app, owner, a, randomUUID(), {
      pageLimit: 20,
      rendering: 'off',
    })
    await processAudit(worker, samples(undefined, site), operationId)
    const operation = await getOperation(t.app, actor, a, operationId)
    assert.equal(operation.status, 'completed')
    assert.ok(operation.auditId)
    const target = { workspaceId: a, auditId: operation.auditId }
    const summary = await getAuditSummary(t.app, actor, target)
    const device = summary.device
    assert.ok(device, JSON.stringify(summary).slice(0, 400))
    assert.equal(device.state, 'complete')
    assert.ok(device.differing >= shops.length)
    assert.equal(device.list.find((group) => group.pattern.startsWith('/shop'))?.decision, 'desktop')
    assert.equal(device.list.find((group) => group.pattern.startsWith('/tipps'))?.decision, 'same')
    // The desktop view counts one noindex page less than the mobile one.
    assert.equal(device.desktop?.noindex, -1, JSON.stringify(device.desktop))

    const rows = (
      await t.admin.query<{ path: string; device: Record<string, unknown> | null; rules: string[] }>(
        `SELECT u.path,p.facts->'device' AS device,p.issues AS rules
         FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
         WHERE p.audit_id=$1 ORDER BY p.ordinal`,
        [operation.auditId],
      )
    ).rows
    const shop = rows.find((row) => row.path === '/shop/1')
    assert.ok(shop?.device?.words)
    assert.ok(shop.rules.includes('device_content_delta'), shop.rules.join(','))
    assert.ok(shop.rules.includes('device_structured_missing'))
    assert.ok(shop.rules.includes('device_links_missing'))
    // Identical pages store at most why they were compared.
    for (const row of rows.filter((item) => item.path.startsWith('/tipps/')))
      assert.ok(!row.device || Object.keys(row.device).join() === 'why', row.path)
    // Desktop link targets are evidence only, never crawled pages.
    assert.ok(!rows.some((row) => row.path.startsWith('/zubehoer/')))

    const view = await auditPerformance.getAuditDevices(t.app, actor, target)
    assert.equal(view.summary?.differing, device.differing)
    assert.ok(view.pages.some((page) => page.path === '/shop/1' && page.device.structured))
    assert.ok(view.pages.every((page) => !page.path.startsWith('/tipps/')))

    // Another organization's member and another workspace see nothing.
    await assert.rejects(
      auditPerformance.getAuditDevices(t.app, { ...other, expectedAccess: scope.stamp }, target),
    )
    await assert.rejects(
      auditPerformance.getAuditDevices(t.app, actor, { workspaceId: c, auditId: operation.auditId }),
    )
    // A second or forged summary is refused, and only the worker may store one.
    await assert.rejects(
      t.admin.query(`SET ROLE cf_worker; SELECT data.store_device($1,'{}'::jsonb)`, [operationId]),
    )
    await t.admin.query('RESET ROLE')
    await assert.rejects(
      t.admin.query(`SET ROLE cf_app; SELECT data.store_device($1,$2::jsonb)`, [
        operationId,
        JSON.stringify(device),
      ]),
    )
    await t.admin.query('RESET ROLE')
  } finally {
    await worker.close()
  }
})
