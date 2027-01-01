import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { Accepted, Operation, PublicAudit } from '@crawlfoundry/contracts/audit'
import {
  AssetRequestPath,
  assetRequestLimit,
  verificationPath,
  type FetchJob,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { processAudit } from '@crawlfoundry/core/worker'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { localFetch } from '@crawlfoundry/worker/fetch-client'
import { publicHttpsGateway } from '@crawlfoundry/worker/gateway'
import { samples } from '@crawlfoundry/worker/sample'
import { ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { publicSite } from '../public-https.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

type Send = NonNullable<Parameters<typeof publicHttpsGateway>[2]>['send']

// A synthetic site behind the real public gateway and bridge. Nothing leaves the process.
const marker = 'asset-body-must-stay-in-gateway'
const image = (path: string) => '<img src="' + path + '" alt="Beet" width="40" height="30">'
const pages: Record<string, string> = {
  '/':
    '<html lang="de"><head><title>Garten</title><link rel="stylesheet" href="/css/garten.css"></head>' +
    '<body><h1>Garten</h1>' +
    image('/bild/fehlt.png') +
    '<script src="/js/app.js"></script>' +
    image('/privat/foto.png') +
    '<a href="/garten/">Garten</a><a href="/kontakt/">Kontakt</a></body></html>',
  '/garten/':
    '<html lang="de"><title>Beete</title><body>' +
    ['g1', 'g2', 'g3', 'g4'].map((n) => image('/medien/' + n + '.png')).join('') +
    '</body></html>',
  '/kontakt/':
    '<html lang="de"><title>Kontakt</title><body>' +
    ['k1', 'k2', 'k3', 'k4'].map((n) => image('/medien/' + n + '.png')).join('') +
    '</body></html>',
}

await test('Resource checks require consent, can be deselected and show measured HTTP codes', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog, visible } = p
  const domain = 'garten.auditfixture'
  const { fileGrant, worker, owner } = await publicSite(handles, site, {
    domain,
    origin: 'https://' + domain,
  })
  const grant = await fileGrant()
  const { profile } = grant

  const sent: { path: string; resource: FetchJob['resource']; device: FetchJob['device'] }[] = []
  const send: Send = (url, _address, _plain, _signal, _contact, resource, _head, device) => {
    sent.push({ path: url.pathname, resource, device })
    if (url.pathname === '/robots.txt')
      return Promise.resolve({ status: 200, body: 'User-agent: *\nDisallow: /privat/' })
    if (url.pathname === '/bild/fehlt.png')
      return Promise.resolve({ status: 404, body: 'Nicht gefunden' })
    if (url.pathname === '/js/app.js')
      return Promise.resolve({ status: 301, body: '', location: '/js/neu.js' })
    if (url.pathname === '/css/garten.css' && resource === 'asset')
      return Promise.resolve({
        status: 200,
        body: marker,
        assetBytes: 0,
        delivery: { type: 'html', cache: false, ttfb: 801 },
      })
    if (resource) return Promise.resolve({ status: 200, body: 'body{color:#123}/*' + marker + '*/' })
    const html = pages[url.pathname]
    return Promise.resolve(html ? { status: 200, body: html } : { status: 404, body: '' })
  }
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cf-' + randomUUID()
      : resolve('.agent-work/staging/' + randomUUID() + '.sock')
  const ip = '93.184.216.10'
  handles.use(
    await serveBridge(
      socket,
      publicHttpsGateway(
        profile,
        {
          approvalId: profile.approvalId,
          nameserver: '93.184.216.11',
          destinations: [ip],
          own: ['93.184.216.12'],
          contact: 'crawler@' + domain,
        },
        { isolated: () => undefined, resolve: () => Promise.resolve([ip]), send },
      ),
    ),
  )
  const bridged = localFetch(socket)
  const jobs: FetchJob[] = []
  const leaked: string[] = []
  const fetchPage: FetchPage = async (job, signal, authorize) => {
    jobs.push(job)
    const result = await bridged(job, signal, authorize)
    if (job.resource === 'asset' && JSON.stringify(result).includes(marker)) leaked.push(job.path)
    return result
  }

  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/start'
  const root = site.origin + '/#/audit?site=' + site.fixture.a
  await page.goto(root)
  await p.click('Website über HTTPS prüfen')
  const assets = dialog.getByRole('checkbox', { name: /Ressourcenstatus prüfen/ })
  const consent = dialog.getByRole('checkbox', {
    name: `Ich bin Inhaber dieser Website und erlaube den öffentlichen Abruf und bis zu ${assetRequestLimit} zusätzliche Dateiabrufe für diese Prüfung.`,
    exact: true,
  })
  const plainConsent = dialog.getByRole('checkbox', {
    name: 'Ich bin Inhaber dieser Website und erlaube den öffentlichen Abruf für diese Prüfung.',
    exact: true,
  })
  const start = dialog.getByRole('button', { name: 'Prüfung starten' })

  // Files are selected by default, but changing the scope cancels consent.
  assert.equal(assetRequestLimit, 500)
  assert.equal(await assets.isChecked(), true)
  assert.equal(await consent.isChecked(), false)
  assert.equal(await start.isDisabled(), true)
  await consent.check()
  await assets.uncheck()
  assert.equal(await assets.isChecked(), false)
  assert.equal(await plainConsent.isChecked(), false)
  assert.equal(await start.isDisabled(), true)
  // This attempt never reaches the server.
  await page.route(api, (route) => route.abort())
  await plainConsent.check()
  const plainSent = page.waitForRequest(api)
  await start.click()
  await dialog.getByRole('alert').waitFor()
  const plain = PublicAudit.parse((await plainSent).postDataJSON())
  assert.equal('assets' in plain, false)
  await page.unroute(api)

  // Adding files back also requires fresh consent.
  await dialog.getByLabel('Seitenlimit für diese Prüfung').selectOption('25')
  await plainConsent.check()
  await assets.check()
  assert.equal(await consent.isChecked(), false)
  assert.equal(await start.isDisabled(), true)
  await dialog.getByText('Bis zu 500 zusätzliche Dateiabrufe · 0 €', { exact: true }).waitFor()
  assert.match(await dialog.innerText(), /(?<![\d,.])0(?:,00)?\s€/)
  await consent.check()
  const response = page.waitForResponse(api)
  await start.click()
  await grant.check()
  const done = await response
  assert.equal(done.status(), 202)
  const request = PublicAudit.parse(done.request().postDataJSON())
  assert.equal(request.assets, true)
  assert.equal(request.approvalId, profile.approvalId)
  assert.equal('render' in request, false)
  assert.equal('packageId' in request, false)
  assert.equal(request.pageLimit, 25)
  assert.notEqual(await done.request().headerValue('Idempotency-Key'), null)
  // Admission checks only robots and the ownership file. No resource is requested yet.
  assert.deepEqual(grant.received, ['/robots.txt', verificationPath])
  assert.equal(sent.length, 0)

  const { operationId } = Accepted.parse(await done.json())
  await processAudit(worker, samples(undefined, fetchPage), operationId)

  // Both devices share one resource check.
  for (const device of [undefined, 'desktop'] as const) {
    const pageRequests = sent.filter(
      (s) => !s.resource && s.path !== '/robots.txt' && s.device === device,
    )
    assert.deepEqual(pageRequests.map((s) => s.path).sort(), ['/', '/garten/', '/kontakt/'])
  }
  const assetRequests = sent.filter((s) => s.resource).map((s) => s.path)
  assert.ok(sent.filter((s) => s.resource).every((s) => s.resource === 'asset'))
  assert.equal(new Set(assetRequests).size, assetRequests.length, 'no repeated resource request')
  assert.ok(assetRequests.length <= assetRequestLimit, assetRequests.join(','))
  assert.ok(assetRequests.includes('/bild/fehlt.png'))
  assert.ok(assetRequests.includes('/css/garten.css'))
  assert.ok(assetRequests.every((path) => AssetRequestPath.safeParse(path).success))
  assert.ok(!sent.some((s) => s.path.startsWith('/privat/')), 'robots still applies')
  assert.ok(!sent.some((s) => s.path === '/js/neu.js'), 'redirects are not followed')
  const assetJobs = jobs.filter((job) => job.resource === 'asset')
  assert.ok(assetJobs.length <= assetRequestLimit)
  assert.ok(assetJobs.every((job) => job.binding && 'kind' in job.binding))
  assert.deepEqual(leaked, [], 'resource bodies never reach the worker')

  const { auditId } = Operation.parse(await ok(await owner.call('operations/' + operationId)))
  assert.ok(auditId)
  await page.goto(root + '&report=' + auditId + '&ansicht=urls')
  await p.click('Beleg ansehen · /')
  await page
    .getByRole('navigation', { name: 'Bereiche der URL' })
    .getByRole('button', { name: 'Bilder und Ressourcen', exact: true })
    .click()
  const sections = page.getByRole('group', { name: 'Bilder und Ressourcen' })
  await sections.waitFor()
  const row = (path: string) =>
    page.getByRole('listitem').filter({ has: page.getByText(path, { exact: true }) })
  await row('/bild/fehlt.png')
    .getByText(/HTTP 404/)
    .waitFor()
  await row('/privat/foto.png')
    .getByText(/Status nicht messbar/)
    .waitFor()
  // A path robots excluded was not measured. It is neither a success nor a 404.
  assert.doesNotMatch(await row('/privat/foto.png').innerText(), /HTTP \d/)
  await sections.getByRole('button', { name: 'Ressourcen · 2' }).click()
  await row('/css/garten.css')
    .getByText(/HTTP 200/)
    .waitFor()
  await row('/js/app.js')
    .getByText(/HTTP 301 · Weiterleitung, nicht verfolgt/)
    .waitFor()
  const css = await row('/css/garten.css').innerText()
  assert.match(css, /0 B · Webseite · 801 ms/)
  assert.match(
    css,
    /Datei ist leer · Falscher Dateityp · Angabe zum Speichern fehlt · Lange Wartezeit auf Datei/,
  )
  assert.doesNotMatch(await row('/js/app.js').innerText(), /Angabe zum Speichern fehlt/)
  // Only the 404 counts. The 301 and the blocked path are no error responses.
  await page
    .getByText('Status gemessen bei 3 von 4 Beispielen · 1 Fehlerantwort', { exact: true })
    .waitFor()
  const body = await page.locator('body').innerText()
  assert.match(
    body,
    /Bildmaße, Alt-Text und Ladeart stammen aus dem HTML\. Der Statuscode stammt aus der HTTP-Antwort/,
  )
  assert.doesNotMatch(body, /Die Dateien wurden dafür nicht abgerufen/)
  assert.doesNotMatch(body, /keine verwertbare HTTP-Antwort/)
  assert.doesNotMatch(body, new RegExp(marker))

  // English, dark and 375px: the same evidence, reached by keyboard, without a status for the blocked path.
  await switchLanguage(p.page, 'EN')
  await switchTheme(p.page, 'dark')
  await page.locator('html[lang=en][data-theme=dark]').waitFor()
  await page.setViewportSize({ width: 375, height: 900 })
  const tabs = page.getByRole('navigation', { name: 'URL sections' })
  await tabs.getByRole('button', { name: 'Images and resources', exact: true }).focus()
  await page.keyboard.press('Enter')
  const groups = page.getByRole('group', { name: 'Images and resources' })
  await groups.getByRole('button', { name: 'Resources · 2' }).press('Enter')
  await row('/js/app.js')
    .getByText(/HTTP 301 · Redirect, not followed/)
    .waitFor()
  assert.match(
    await row('/css/garten.css').innerText(),
    /Empty file · Wrong file type · Missing cache instructions · Slow file response/,
  )
  await verifyLayout(page, 'resource status EN dark 375')
  await groups.getByRole('button', { name: 'Images · 2' }).press('Enter')
  await row('/privat/foto.png')
    .getByText(/Status not measurable/)
    .waitFor()
  assert.doesNotMatch(await row('/privat/foto.png').innerText(), /HTTP \d/)
  await visible('Status measured for 3 of 4 examples · 1 error response')
  await verifyLayout(page, 'resource evidence EN dark 375')
  p.clean()
})
