import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Transport } from '@crawlfoundry/core/providers'
import { bingApp, bingWorld } from '../bing.ts'
import { chromeKey, chromeReport } from '../chrome-ux.ts'
import { indexNowWorld } from '../index-now.ts'
import { analyticsFixture } from '../tracking.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

await test('a person connects Bing and IndexNow in place and sees the loading times of Chrome users', async () => {
  const bing = bingWorld()
  const ping = indexNowWorld()
  const { providers } = analyticsFixture()
  const chrome: { send?: Transport } = {}
  await using p = await product({
    ...providers,
    now: () => Date.parse('2026-12-25T09:00:00Z'),
    externalSend: (request) => {
      const { hostname } = new URL(request.url)
      if (hostname.endsWith('.bing.com')) return bing.send(request)
      if (hostname === 'chromeuxreport.googleapis.com' && chrome.send) return chrome.send(request)
      return ping.send(request)
    },
  })
  const { site, page, context, click, accept, dialog, visible, screens } = p
  const { a, owner } = site.fixture
  const { identity, sites } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const { domain } = sites.find((row) => row.workspaceId === a) ?? assert.fail()
  const origin = 'https://' + domain
  const report = chromeReport(
    {
      [origin]: {
        ALL: { lcp: [3100, null, 2600, 2400], cls: [0.2, null, 0.12, 0.08] },
        PHONE: { lcp: [3900, null, 3100, 2900] },
      },
    },
    '2026-12-19',
  )
  chrome.send = report.send
  bing.accounts.set('own', [{ Url: origin + '/', IsVerified: true }])

  // Without a key the view of real visitors says what is missing.
  const speed = site.origin + '/#/audit?site=' + a + '&ansicht=leistung&spView=real'
  await page.goto(speed)
  await visible('Noch keine Ladezeiten echter Besucher')
  await screens('chrome-speed-off')
  await using handles = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const configure = async (data: object) => {
    const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
      headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
      data: { version: 0, ...data },
    })
    assert.equal(saved.status(), 200, (await saved.text()).slice(0, 200))
  }
  await configure({ kind: 'crux', settings: {}, secret: chromeKey })
  await configure({
    kind: 'bing',
    settings: { clientId: bingApp.clientId },
    secret: bingApp.clientSecret,
  })
  await page.reload()
  await click('Werte abrufen')
  await page.getByRole('button', { name: /^LCP Hauptinhalt/ }).waitFor()
  await screens('chrome-speed')

  // The key file first, then the proof.
  await page.goto(site.origin + '/#/einstellungen?s=connections&site=' + a)
  await click('IndexNow verbinden')
  await accept('Schlüsseldatei anlegen')
  await dialog.getByText('Unter dieser Adresse liegt noch keine Datei.').waitFor()
  await screens('index-now-file')
  const address = (await dialog.locator('.url-path').textContent()) ?? ''
  ping.files.set(address, address.split('/').at(-1)?.replace('.txt', '') ?? '')
  await accept('Datei prüfen')
  await dialog.getByText(`Die Datei steht auf ${domain}. Meldungen sind möglich.`).waitFor()
  await page.keyboard.press('Escape')

  // The sign-in at Bing never leaves the test. Only the local callback receives the code.
  let answer = 'cancelled'
  await context.route('https://www.bing.com/webmasters/OAuth/authorize?**', async (route) => {
    const args = new URL(route.request().url()).searchParams
    assert.equal(args.get('redirect_uri'), site.origin + '/api/v1/bing/callback')
    const back = new URLSearchParams({ state: args.get('state') ?? '' })
    if (answer === 'cancelled') back.set('error', 'access_denied')
    else if (answer === 'refused') back.set('error', 'invalid_client')
    else back.set('code', answer)
    const location = site.origin + '/api/v1/bing/callback?' + back.toString()
    await route.fulfill({ status: 303, headers: { location } })
  })
  const guide = guided(page, 'bing')
  const sign = async (as: string) => {
    answer = as
    await guide.press('Bei Bing anmelden')
  }
  await click('Bing Webmaster Tools verbinden')
  await guide.title('Bei Bing anmelden')
  const look = guide.window.getByRole('link', { name: 'Bing Webmaster' })
  assert.equal(await look.getAttribute('href'), 'https://www.bing.com/webmasters')
  await guide.looks('login')
  await sign('cancelled')
  await guide.says('Du hast die Anmeldung abgebrochen.')
  await guide.looks('abgebrochen')
  // Going on later opens the window at the same place.
  await guide.press('Später weiter')
  await guide.window.waitFor({ state: 'hidden' })
  await click('Bing Webmaster Tools verbinden')
  await sign('refused')
  await guide.says('Die Anmeldung hat nicht geklappt.')
  // An account without this website.
  bing.accounts.set('empty', [{ Url: 'https://fremd.example/', IsVerified: true }])
  await sign('empty')
  await guide.says(`${domain} fehlt im Konto.`)
  await guide.looks('fehlt')
  await sign('own')
  await guide.says(`${domain} ist gefunden`)
  await guide.next()
  await guide.title('Bing ist verbunden')
  await guide.looks('fertig')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  assert.equal(new URL(page.url()).pathname, '/o/studio-nord/w/garten-example/settings/connections')
  await visible(origin + '/')
  await page
    .getByText(/^Stand /)
    .first()
    .waitFor()
  await screens('webmaster-connections')
  await click('Verwalten · Bing Webmaster Tools')
  await guide.title('Bing ist verbunden')
  await guide.looks('laeuft')

  // The sign-in ends. The window says so and signs in again, the numbers so far stay.
  bing.revoked.add('own')
  await admin.query('UPDATE data.bing_site SET attempted_at=NULL')
  await guide.press('Jetzt prüfen')
  await guide.title('Bing liefert keine Zahlen')
  await guide.says('Bing lehnt den Zugang ab.')
  await guide.window.getByText('Deine bisherigen Zahlen bleiben, auch mit neuem Zugang.').waitFor()
  await guide.looks('problem')
  await guide.press('Schließen')
  await visible('Bing lehnt den Zugang ab.')
  await screens('bing-expired')
  // The same without a failed fetch, when whoever signed in left.
  await admin.query('UPDATE data.bing_site SET account=NULL,failure=NULL')
  await page.reload()
  await visible('Bing lehnt den Zugang ab.')
  bing.revoked.clear()
  await click('Beheben · Bing Webmaster Tools')
  await guide.title('Bing liefert keine Zahlen')
  answer = 'own'
  await guide.press('Neu anmelden')
  await guide.says(`${domain} ist gefunden`)
  await guide.next()
  await guide.press('Fertig')
  await click('Verwalten · Bing Webmaster Tools')
  await guide.press('Trennen')
  await dialog
    .locator('.dialog-page')
    .getByRole('button', { name: 'Verbindung trennen', exact: true })
    .click()
  await page.getByRole('button', { name: 'Bing Webmaster Tools verbinden', exact: true }).waitFor()
})
