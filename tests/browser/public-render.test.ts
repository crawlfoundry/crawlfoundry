import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { processAudit } from '@crawlfoundry/core/worker'
import { renderPage } from '@crawlfoundry/renderer/browser'
import { samples } from '@crawlfoundry/worker/sample'
import { ok } from '../features.ts'
import {
  Accepted,
  Operation,
  PublicAudit,
  PublicStatus,
  renderPageLimit,
} from '@crawlfoundry/contracts/audit'
import { publicGoogle, publicSite } from '../public-https.ts'
import { product } from './product.ts'

await test('Public JavaScript rendering requires fresh consent and only limits the selected audit', async () => {
  await using p = await product()
  await using handles = new AsyncDisposableStack()
  const { site, page, click, dialog } = p
  const domain = 'garten.auditfixture'
  const { fileGrant } = await publicSite(handles, site, { domain, origin: 'https://' + domain })
  const grant = await fileGrant()
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https'
  await page.route(api, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const status = PublicStatus.parse(await response.json())
    await route.fulfill({ response, json: { ...status, rendering: true } })
  })
  // Keep the dialog open after each attempt without sending an audit to the server.
  await page.route(api + '/start', (route) => route.abort())
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Website über HTTPS prüfen')
  const htmlLimit = 100
  assert.ok(htmlLimit > renderPageLimit)
  await dialog.getByLabel('Seitenlimit für diese Prüfung').selectOption(String(htmlLimit))
  const render = dialog.getByRole('checkbox', {
    name: 'JavaScript auf höchstens ' + renderPageLimit + ' Seiten',
  })
  const consent = dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ })
  const start = dialog.getByRole('button', { name: 'Prüfung starten' })
  const attempt = async () => {
    assert.ok(await start.isDisabled())
    assert.ok(!(await consent.isChecked()))
    await consent.check()
    const sent = page.waitForRequest(api + '/start')
    await start.click()
    await dialog.getByRole('alert').waitFor()
    return sent
  }
  assert.ok(!(await render.isChecked()))
  await consent.check()
  assert.ok(await start.isEnabled())
  await render.check()
  await dialog
    .getByRole('definition')
    .filter({ hasText: new RegExp('^' + renderPageLimit + '$') })
    .waitFor()
  await dialog.getByText(/vier JavaScript-Dateien/).waitFor()
  const sitemap = dialog.getByRole('checkbox', { name: /sitemap\.xml/ })
  assert.ok(!(await sitemap.isChecked()))
  await consent.check()
  await sitemap.check()
  await dialog.getByText(/interne Links Vorrang.*bis zu 500 untergeordnete Sitemaps/).waitFor()
  const rendered = await attempt()
  const request = PublicAudit.parse(rendered.postDataJSON())
  assert.equal(request.approvalId, grant.profile.approvalId)
  assert.equal(request.render, true)
  assert.equal(request.sitemap, true)
  assert.equal(request.pageLimit, renderPageLimit)
  await sitemap.uncheck()
  await render.uncheck()
  await dialog.getByText('Aus · nur HTML').waitFor()
  const plain = await attempt()
  const html = PublicAudit.parse(plain.postDataJSON())
  assert.equal('render' in html, false)
  assert.equal('sitemap' in html, false)
  assert.equal(html.pageLimit, htmlLimit)
  assert.notEqual(
    await plain.headerValue('Idempotency-Key'),
    await rendered.headerValue('Idempotency-Key'),
  )
  assert.deepEqual(grant.received, [])
  p.clean()
})

await test('authorized interactive rendering reaches the stored audit and reports a later HTML fallback', async (t) => {
  const prior = process.env.CF_RENDER_ENABLED
  process.env.CF_RENDER_ENABLED = '1'
  t.after(() => {
    if (prior === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = prior
  })
  const fixture = publicGoogle()
  await using p = await product(fixture.providers)
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog, click, visible } = p
  const { worker, owner, approve, connect, pulse } = await publicSite(handles, site, fixture)
  await connect()
  await pulse(await approve())
  // The service renders in a plain browser, not in the prepared one of the tests.
  const browser = await chromium.launch()
  handles.defer(() => browser.close())
  const root = site.origin + '/#/audit?site=' + site.fixture.a
  const path = '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/start'
  const detail = (name: string) =>
    page
      .getByRole('navigation', { name: 'Bereiche der URL' })
      .getByRole('button', { name, exact: true })
      .click()
  // `rendered`: the start page canonicalizes to a noindex page, so neither is a duplicate.
  // `duplicate`: two indexable pages share only their rendered title.
  for (const mode of ['rendered', 'duplicate', 'fallback'] as const) {
    const online = mode !== 'fallback'
    const pair = mode === 'duplicate'
    await page.goto(root)
    await click('Website über HTTPS prüfen')
    await dialog.getByRole('checkbox', { name: /JavaScript auf höchstens/ }).check()
    if (mode === 'rendered') {
      const confirmed = dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ })
      await confirmed.check()
      await dialog.locator('summary').filter({ hasText: 'Klicktiefe und Pfade' }).click()
      await dialog.getByLabel('Maximale Klicktiefe').selectOption('1')
      assert.equal(await confirmed.isChecked(), false)
      const include = dialog.getByRole('textbox', { name: 'Nur Seiten unter diesen Pfaden' })
      await include.fill('/garten?seite=5')
      assert.ok(await confirmed.isDisabled())
      await include.fill('/garten/')
      await dialog.getByRole('textbox', { name: 'Diese Pfade auslassen' }).fill('/garten/alt')
      await dialog
        .getByText(
          'Klicktiefe 1 · Ein Pfad · 1 ausgeschlossen · Nur Seiten unter diesen Pfaden: /garten · Diese Pfade auslassen: /garten/alt',
          { exact: true },
        )
        .waitFor()
      await p.screens('crawl-selection')
    }
    if (!online) await dialog.getByRole('checkbox', { name: /sitemap\.xml/ }).check()
    await dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ }).check()
    const sent = page.waitForResponse(site.origin + path)
    await dialog.getByRole('button', { name: 'Prüfung starten' }).click()
    const reply = await sent
    assert.equal(reply.status(), 202)
    const { operationId } = Accepted.parse(await reply.json())
    if (mode === 'rendered')
      assert.deepEqual(PublicAudit.parse(reply.request().postDataJSON()).scope, {
        maxDepth: 1,
        include: ['/garten'],
        exclude: ['/garten/alt'],
      })
    const fetches: string[] = []
    const adapter = samples(
      undefined,
      ({ path, resource }) => {
        fetches.push(path)
        // The gateway exposes the sitemap list from its cached robots.txt.
        if (resource === 'robots')
          return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html: '' })
        if (resource === 'sitemap')
          return Promise.resolve({
            ok: true,
            path,
            status: 200,
            redirects: 0,
            html: '<urlset><url><loc>' + fixture.origin + '/garten/</loc></url></urlset>',
          })
        const html =
          path === '/'
            ? '<html lang="de">' +
              (pair
                ? ''
                : '<link rel="canonical" href="/garten/"><link rel="alternate" hreflang="en" href="' +
                  fixture.origin +
                  '/garten/">') +
              '<title>Statischer Garten</title><body><script>document.title="Garten im Browser";document.body.insertAdjacentHTML("beforeend",\'<a href="/garten/">Garten</a>\')</script>'
            : '<html lang="' + (pair ? 'de' : 'en') + '"><title>Garten im Browser</title>'
        return Promise.resolve({
          ok: true,
          path,
          status: 200,
          redirects: 0,
          html,
          ...(path !== '/' && !pair && { robots: { noindex: true, nofollow: false } }),
        })
      },
      {
        ready: () => Promise.resolve(online),
        render: (input, signal) => renderPage(browser, input, signal),
      },
    )
    await processAudit(worker, adapter, operationId)
    assert.deepEqual(
      fetches,
      online ? ['/', '/garten/'] : ['/', '/robots.txt', '/sitemap.xml', '/garten/'],
    )
    const { auditId } = Operation.parse(await ok(await owner.call('operations/' + operationId)))
    assert.ok(auditId)
    if (mode === 'rendered') {
      const summary = (await owner.dashboard()).sites.find(
        (s) => s.workspaceId === site.fixture.a,
      )?.latest
      assert.equal(summary?.auditId, auditId)
      assert.equal(summary.coverage, 'partial')
      assert.deepEqual(summary.crawlLimits, { maxDepth: 1, included: 1, excluded: 1 })
      assert.doesNotMatch(JSON.stringify(summary), /garten\/alt/)
    }
    await page.goto(root + '&report=' + auditId + '&ansicht=urls&auditLens=technical')
    const criterion = page.getByLabel('Prüfmerkmal')
    if (mode === 'rendered') {
      await criterion.selectOption('same_title')
      await visible('Seite 1 von 1 · 0 URLs')
      await criterion.selectOption('canonical_problem')
      await visible('Seite 1 von 1 · 1 URL')
      await criterion.selectOption('missing_return')
      await visible('Seite 1 von 1 · 1 URL')
    }
    if (pair) {
      // An empty filter first proves the later count belongs to the selected criterion.
      await criterion.selectOption('canonical_problem')
      await visible('Seite 1 von 1 · 0 URLs')
      await criterion.selectOption('same_title')
      await visible('Seite 1 von 1 · 2 URLs')
    }
    await click('Beleg ansehen · /')
    await visible(online ? 'Garten im Browser' : 'Statischer Garten')
    if (online) await detail('Befunde')
    if (pair) await visible('Weitere Seiten mit gleichem Titel · 1')
    if (mode === 'rendered') {
      await visible('Fehlende hreflang-Rückverweise')
      const peers = page.getByText(/Weitere Seiten mit gleichem Titel/)
      assert.equal(await peers.count(), 0)
      await detail('Bilder und Ressourcen')
      await click('Hreflang · 1')
      await visible('Ziel hat noindex')
      await visible('Davon ohne Rückverweis')
      assert.equal(await peers.count(), 0)
      await p.screens('rendered-audit')
    } else if (!online) {
      await detail('Technik')
      await visible('Weitere Pfade aufgenommen')
      await visible('Der Renderdienst war nicht verfügbar.')
      await page
        .getByText(/Nur HTML nach Renderfehler/)
        .first()
        .waitFor()
      await p.screens('render-fallback')
    }
  }
  p.clean()
})
