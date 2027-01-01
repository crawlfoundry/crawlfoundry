// The accesses of the whole installation: email, Google, Bing and GitHub. Every window checks
// at the service itself and never shows an access again.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { compactDecrypt, exportSPKI, generateKeyPair } from 'jose'
import { Client } from 'pg'
import type { Page, Route } from 'playwright'
import type { MailSettings, MailSetup } from '@crawlfoundry/contracts/mail'
import type { GithubSetup } from '@crawlfoundry/contracts/provider-settings'
import { ProviderResponse, type Transport } from '@crawlfoundry/core/providers'
import { bingApp, bingWorld } from '../bing.ts'
import { googleFixture } from '../google.ts'
import { fakeSmtp } from '../smtp.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

async function operator(...options: Parameters<typeof product>) {
  await using open = new AsyncDisposableStack()
  const p = open.use(await product(...options))
  const admin = new Client({ connectionString: p.site.urls.migrate })
  await admin.connect()
  open.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [p.site.fixture.owner.subject])
  const moved = open.move()
  return {
    ...p,
    admin,
    main: p.page.getByRole('main'),
    [Symbol.asyncDispose]: () => moved.disposeAsync(),
  }
}

await test('email goes from the server to a test email, and a wrong entry names its field', async () => {
  let refuse: string | undefined
  await using smtp = await fakeSmtp({
    reply: (line) =>
      refuse && line.startsWith(refuse) ? (refuse === 'AUTH' ? '535 no' : '550 no') : undefined,
  })
  await using p = await operator(undefined, undefined, undefined, {
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true },
  })
  const { page, site, admin, main } = p
  const guide = guided(page, 'mail')
  await page.goto(site.origin + '/admin/providers')
  await main.getByRole('button', { name: 'Einrichten: Eigener Mailserver' }).click()
  await guide.title('Mailserver eintragen')
  await guide.looks('server')
  await guide.field('host').fill('kein server')
  await guide.says('Das ist keine Serveradresse.')
  await guide.field('port').fill('1')
  await guide.field('host').fill('smtp.garten.example')
  await guide.says('Der Server antwortet nicht.')
  await guide.looks('server-stumm')
  await guide.field('port').fill(String(smtp.port))
  await guide.press('Prüfen')
  await guide.says('Der Server antwortet, verschlüsselt.')
  await guide.next()

  await guide.title('Beim Mailserver anmelden')
  await guide.field('user').fill('post@garten.example')
  refuse = 'AUTH'
  await guide.field('password').fill('falsches-passwort')
  await guide.says('Passwort abgelehnt.')
  await guide.looks('anmeldung-falsch')
  refuse = undefined
  await guide.field('password').fill('nur-fuer-den-test')
  await guide.says('Angemeldet.')
  await guide.next()

  await guide.title('Absender wählen')
  assert.equal(await guide.field('sender').inputValue(), 'post@garten.example')
  refuse = 'MAIL'
  await guide.next()
  await guide.says('Der Server erlaubt diesen Absender nicht.')
  await guide.looks('absender-falsch')
  refuse = undefined
  await guide.field('sender').fill('berichte@garten.example')
  await guide.next()

  // Stored now. Whoever comes back later goes on with the test email.
  await guide.title('Testmail an dich')
  await page.reload()
  await guide.title('Testmail an dich')
  assert.doesNotMatch(await page.content(), /nur-fuer-den-test/)
  const outcome = async (state: string, failure: string | null) => {
    await guide.says('Übergibt an den Mailserver')
    // The window says so before the server has filed the message.
    while (
      !(
        await admin.query(
          'UPDATE app.mail_outbox SET state=$1,failure=$2,finished_at=created_at+1 WHERE state=$3',
          [state, failure, 'pending'],
        )
      ).rowCount
    )
      await setTimeout(50)
  }
  await guide.press('Testmail senden')
  await outcome('failed', 'auth')
  await guide.says('Passwort abgelehnt.')
  await guide.press('Nochmal senden')
  await outcome('sent', null)
  await guide.says('Verschickt.')
  await guide.looks('testmail')
  await guide.next()
  await guide.title('E-Mails gehen raus')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })

  // The same window is the overview. The old server counts until the new one answered.
  await main.getByText('berichte@garten.example verschickt alles.', { exact: true }).waitFor()
  await page.goto(site.origin + '/admin/providers/mail')
  await guide.title('E-Mail-Versand ist verbunden')
  await guide.looks('laeuft')
  // While Connect sends some notices, the window says what still needs an own server.
  let own = true
  await page.route('**/api/v1/operator/mail', async (route) => {
    const response = await route.fetch()
    const settings = (await response.json()) as MailSettings
    const kinds = settings.kinds.map((row) => ({ ...row, way: 'connect', reason: undefined }))
    const none = { configured: false, host: null, username: null, sender: null, test: null, kinds }
    await route.fulfill({ response, json: { ...settings, ...(!own && none), connect: true } })
  })
  await page.reload()
  await guide.window.getByText('Über Connect: Bereit. Dein eigener Mailserver hat Vorrang.').waitFor()
  own = false
  await page.route('**/api/v1/operator/mail/setup', async (route) => {
    const response = await route.fetch()
    const { steps, ...rest } = (await response.json()) as MailSetup
    const open = steps.map((step) => ({ ...step, state: 'open', reason: null }))
    await route.fulfill({ response, json: { ...rest, steps: open } })
  })
  await page.reload()
  await guide.title('Mailserver eintragen')
  await guide.window.getByText('Connect verschickt schon für dich.').waitFor()
  await guide.looks('ueber-connect')
  await page.unrouteAll({ behavior: 'wait' })
  await page.reload()
  await guide.title('E-Mail-Versand ist verbunden')
  await guide.press('Mailserver: Ändern')
  await guide.title('Mailserver eintragen')
  await guide.press('Nicht ändern')
  await guide.press('Entfernen')
  const sure = page.locator('dialog[open] > .dialog-page')
  await sure.locator('h2:focus').waitFor()
  await page.keyboard.press('Escape')
  await guide.title('E-Mail-Versand ist verbunden')
  await guide.press('Entfernen')
  await sure.getByRole('button', { name: 'Entfernen', exact: true }).click()
  await guide.window.waitFor({ state: 'hidden' })
  await main.getByRole('button', { name: 'Einrichten: Eigener Mailserver' }).waitFor()
  p.clean()
})

await test('Google is set up once for all websites and proven by a sign-in of the operator', async () => {
  const fixture = googleFixture()
  const { externalSend } = fixture.providers
  const client = { id: '1048-garten.apps.googleusercontent.com', secret: 'fixture-client' }
  // Google tells a wrong pair from a wrong code.
  const send: Transport = (request) => {
    const form = new URLSearchParams(request.body)
    if (!request.url.endsWith('/token')) return externalSend?.(request) ?? assert.fail()
    if (form.get('client_id') !== client.id || form.get('client_secret') !== client.secret)
      throw new ProviderResponse(400, '{"error":"invalid_client"}')
    if (form.get('code') === 'invalid-authorization-code')
      throw new ProviderResponse(400, '{"error":"invalid_grant"}')
    form.set('client_id', fixture.providers.google?.clientId ?? '')
    form.set('client_secret', fixture.providers.google?.clientSecret ?? '')
    return externalSend?.({ ...request, body: form.toString() }) ?? assert.fail()
  }
  const { now } = fixture.providers
  let answer = 'cancelled'
  await using p = await operator(
    { external: true, externalSend: send, ...(now && { now }) },
    undefined,
    undefined,
    { leaves: ['https://accounts.google.com'] },
  )
  const { page, site, context, main } = p
  await context.route('https://accounts.google.com/**', async (route) => {
    const args = new URL(route.request().url()).searchParams
    assert.equal(args.get('client_id'), client.id)
    assert.match(args.get('scope') ?? '', /webmasters.readonly/)
    assert.doesNotMatch(args.get('scope') ?? '', /analytics/)
    const back = new URLSearchParams({ state: args.get('state') ?? '' })
    if (answer === 'cancelled') back.set('error', 'access_denied')
    else back.set('code', 'fixture-' + answer)
    const location = args.get('redirect_uri') + '?' + back.toString()
    await route.fulfill({ status: 303, headers: { location } })
  })
  const guide = guided(page, 'google-zugang')
  const leads = (name: string, href: string) =>
    guide.window
      .getByRole('link', { name })
      .first()
      .getAttribute('href')
      .then((found) => assert.ok(found?.startsWith(href), `${name}: ${String(found)}`))
  const cloud = 'https://console.cloud.google.com/'
  await page.goto(site.origin + '/admin/providers')
  await main.getByRole('button', { name: 'Einrichten: Google-Zugang' }).click()
  await guide.title('Search Console aktivieren')
  await leads('Search Console', cloud + 'apis/library/searchconsole.googleapis.com')
  await leads('Analytics Admin', cloud + 'apis/library/analyticsadmin.googleapis.com')
  await leads('Analytics Data', cloud + 'apis/library/analyticsdata.googleapis.com')
  await guide.looks('dienste')
  await guide.next()
  await guide.title('Crawl Foundry eintragen')
  await guide.looks('app')
  await guide.next()
  await guide.title('Für alle Google-Konten öffnen')
  await guide.next()
  await guide.title('App veröffentlichen')
  await leads('Google öffnen', cloud + 'auth/audience')
  await guide.looks('freigeben')
  // Somebody closes the window here and finds the same page again.
  await page.reload()
  await guide.title('App veröffentlichen')
  await guide.next()
  await guide.title('Zugang anlegen')
  await leads('Google öffnen', cloud + 'auth/clients')
  await guide.looks('zugang')
  await guide.next()
  await guide.title('Kennung und Geheimnis holen')
  await guide.paste('id', 'garten')
  await guide.paste('secret', client.secret)
  await guide.says('Die Client ID ist nicht vollständig.')
  await guide.paste('id', client.id)
  await guide.paste('secret', 'falsches-geheimnis')
  await guide.says('Google lehnt die Werte ab.')
  await guide.looks('werte-falsch')
  await guide.paste('secret', client.secret)
  await guide.says('Gespeichert.')
  assert.ok(!(await page.content()).includes(client.secret))
  await guide.next()

  await guide.title('Einmal selbst anmelden')
  await guide.looks('probe')
  await guide.press('Bei Google anmelden')
  await guide.says('Starte die abgebrochene Anmeldung erneut.')
  assert.equal(new URL(page.url()).pathname, '/admin/providers/google')
  answer = 'gsc'
  await guide.press('Nochmal bei Google anmelden')
  await guide.says('Der Zugang stimmt.')
  await guide.looks('probe-gut')
  await guide.next()
  await guide.title('Google steht allen Websites offen')
  await guide.looks('fertig')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  const access = main.getByRole('listitem').filter({ hasText: 'Google-Zugang' })
  await access.getByText('Funktioniert').waitFor()
  await page.reload()
  await access.getByText('Funktioniert').waitFor()
  await page.goto(site.origin + '/admin/providers/google')
  await guide.title('Google steht allen Websites offen')
  await guide.window.getByText(/^Angemeldet am /).waitFor()
  await guide.looks('laeuft')
  p.clean()
})

await test('Bing is set up once for all websites and proven by a sign-in of the operator', async () => {
  const bing = bingWorld()
  bing.accounts.set('own', [{ Url: 'https://garten.example/', IsVerified: true }])
  await using p = await operator({ external: true, externalSend: bing.send }, undefined, undefined, {
    leaves: ['https://www.bing.com'],
  })
  const { page, site, context, main } = p
  await context.route('https://www.bing.com/webmasters/OAuth/authorize?**', async (route) => {
    const args = new URL(route.request().url()).searchParams
    const back = new URLSearchParams({ state: args.get('state') ?? '', code: 'own' })
    const location = args.get('redirect_uri') + '?' + back.toString()
    await route.fulfill({ status: 303, headers: { location } })
  })
  const guide = guided(page, 'bing-zugang')
  await page.goto(site.origin + '/admin/providers')
  await main.getByRole('button', { name: /^Einrichten: Bing/ }).click()
  await guide.title('Zugang bei Bing anlegen')
  await guide.looks('anlegen')
  await guide.next()
  await guide.title('Name und Adresse eintragen')
  await guide.looks('adresse')
  await guide.next()
  await guide.title('Kennung und Geheimnis holen')
  await guide.paste('id', bingApp.clientId)
  await guide.paste('secret', 'falsches-geheimnis')
  await guide.says('Bing lehnt die Werte ab.')
  await guide.paste('secret', bingApp.clientSecret)
  await guide.says('Gespeichert.')
  await guide.looks('werte')
  await guide.next()
  await guide.title('Einmal selbst anmelden')
  await guide.press('Bei Bing anmelden')
  await guide.says('Der Zugang stimmt, und garten.example ist schon mit Bing verbunden.')
  assert.equal(new URL(page.url()).pathname, '/admin/providers/bing')
  await guide.looks('probe-gut')
  await guide.next()
  await guide.title('Bing steht allen Websites offen')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  await main.getByRole('listitem').filter({ hasText: 'Bing-Zugang' }).getByText('Funktioniert').waitFor()
  p.clean()
})

// GitHub as its own service reports it.
async function reports(page: Page, setup: () => GithubSetup, asked: unknown[]) {
  const answer = async (route: Route, json: unknown) => {
    const release = await page.locator('meta[name=cf-release]').getAttribute('content')
    await route.fulfill({ headers: { 'X-Crawl-Release': release ?? '' }, json })
  }
  await page.route('**/api/v1/operator/github/setup', (route) => answer(route, setup()))
  await page.route('**/api/v1/operator/github', (route) => {
    asked.push(route.request().postDataJSON())
    return answer(route, { url: 'https://github.com/settings/apps/new?state=test', manifest: '{}' })
  })
}
const hub = (app: 'off' | 'open' | 'done'): GithubSetup => ({
  provider: 'github',
  steps: (['app', 'installation'] as const).map((id) => ({
    id,
    state: id === 'app' && app === 'done' ? 'done' : 'open',
    reason: app === 'off' ? 'unavailable' : null,
    checkedAt: null,
    copy: [],
  })),
})

await test('GitHub waits for its service, and a page from before it loads again', async () => {
  await using p = await operator()
  const { page, site, main } = p
  const guide = guided(page, 'github-zugang')
  await page.goto(site.origin + '/admin/providers')
  await main.getByRole('button', { name: /^Einrichten: GitHub/ }).click()
  // Nothing runs beside this test, and the window says exactly that.
  await guide.title('GitHub auf dem Server einschalten')
  await guide.looks('dienst')
  await guide.press('Prüfen')
  await guide.says('Der Dienst antwortet noch nicht.')
  await guide.looks('dienst-stumm')

  const asked: unknown[] = []
  await reports(page, () => hub('open'), asked)
  const again = page.waitForEvent('load')
  await guide.press('Nochmal prüfen')
  await again
  await guide.title('App bei GitHub anlegen')
  // This server still knows no GitHub, so its page may not lead there. It never just waits.
  const once = page.waitForEvent('load')
  await guide.press('Bei GitHub anlegen')
  await once
  await guide.title('App bei GitHub anlegen')
  await guide.window.getByRole('button', { name: 'Bei GitHub anlegen' }).waitFor()
  assert.deepEqual(asked, [{}])
  p.clean()
})

await test('GitHub needs one app, and comes back to the same window', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cf-github-'))
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => rm(directory, { recursive: true, force: true }))
  await using p = await operator(undefined, undefined, undefined, {
    github: directory,
    leaves: ['https://github.com'],
  })
  const { page, site, context } = p
  const guide = guided(page, 'github-zugang')
  let made = false
  const asked: unknown[] = []
  await reports(page, () => hub(made ? 'done' : 'open'), asked)
  await context.route('https://github.com/**', async (route) => {
    const word = asked.length > 1 ? 'ready' : 'cancelled'
    made = word === 'ready'
    const location = site.origin + '/admin/providers/github?github=' + word
    await route.fulfill({ status: 303, headers: { location } })
  })
  await page.goto(site.origin + '/admin/providers/github')
  await guide.title('App bei GitHub anlegen')
  await guide.looks('app')
  await guide.press('Bei GitHub anlegen')
  await guide.says('Starte die abgebrochene Anmeldung erneut.')
  await guide.press('Bei GitHub anlegen')
  await guide.title('GitHub steht allen Websites offen')
  // No website is named, so GitHub leads back to the operator.
  assert.deepEqual(asked, [{}, {}])
  await guide.looks('fertig')
  // Checking again asks the service and leaves the page as it is.
  const checked = page.waitForResponse('**/api/v1/operator/github/setup')
  await guide.press('Jetzt prüfen')
  await checked
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  p.clean()
})

await test('the first setup opens the same windows and gets them back after a sign-in', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cf-github-'))
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => rm(directory, { recursive: true, force: true }))
  const bing = bingWorld()
  bing.accounts.set('own', [{ Url: 'https://garten.example/', IsVerified: true }])
  await using p = await operator({ external: true, externalSend: bing.send }, undefined, undefined, {
    github: directory,
    leaves: ['https://www.bing.com', 'https://github.com'],
  })
  const { page, site, context } = p
  await context.route('https://www.bing.com/webmasters/OAuth/authorize?**', async (route) => {
    const args = new URL(route.request().url()).searchParams
    const back = new URLSearchParams({ state: args.get('state') ?? '', code: 'own' })
    const location = args.get('redirect_uri') + '?' + back.toString()
    await route.fulfill({ status: 303, headers: { location } })
  })
  const guide = guided(page, 'erst')
  const row = (name: string) => page.getByRole('button', { name, exact: true })
  const at = async (path: string) => {
    await page.waitForURL(site.origin + path)
    await page.getByRole('heading', { level: 1, name: 'Was du selbst verbindest' }).waitFor()
  }
  await page.goto(site.origin + '/setup/providers')
  await row('Bing Webmaster Tools: Einrichten').click()
  await guide.title('Zugang bei Bing anlegen')
  await at('/setup/providers/bing')
  await guide.next()
  await guide.next()
  await guide.title('Kennung und Geheimnis holen')
  await guide.paste('id', bingApp.clientId)
  await guide.paste('secret', bingApp.clientSecret)
  await guide.says('Gespeichert.')
  await guide.next()
  await guide.press('Bei Bing anmelden')
  // The answer of Bing arrives at the website. The window opens where somebody left.
  await guide.says('Der Zugang stimmt, und garten.example ist schon mit Bing verbunden.')
  assert.match(new URL(page.url()).pathname, /^\/setup\/providers\/bing$/)
  await guide.next()
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  await at('/setup/providers')
  await row('Bing Webmaster Tools: Ansehen').waitFor()

  let made = false
  const asked: unknown[] = []
  await reports(page, () => hub(made ? 'done' : 'open'), asked)
  await context.route('https://github.com/**', async (route) => {
    made = asked.length > 1
    const location = `${site.origin}/admin/providers/github?github=${made ? 'ready' : 'cancelled'}`
    await route.fulfill({ status: 303, headers: { location } })
  })
  await row('GitHub: Einrichten').click()
  await guide.press('Bei GitHub anlegen')
  await guide.says('Starte die abgebrochene Anmeldung erneut.')
  assert.equal(new URL(page.url()).pathname, '/setup/providers/github')
  await guide.press('Bei GitHub anlegen')
  await guide.title('GitHub steht allen Websites offen')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  await at('/setup/providers')
  await row('GitHub: Ansehen').click()
  await guide.title('GitHub steht allen Websites offen')
  await guide.press('Fertig')
  // Later the same window belongs to the settings of the operator again.
  await page.goto(site.origin + '/admin/providers/github?github=ready')
  await guide.title('GitHub steht allen Websites offen')
  assert.equal(new URL(page.url()).pathname, '/admin/providers/github')
  p.clean()
})

await test('Cloud and Connect prepare a credential change only for the selected recipient', async () => {
  await using p = await operator()
  const { page, site, main } = p
  let leaked = false
  const secret = 'fixture-password-1234'
  page.on('request', (request) => {
    if (request.url().includes(secret) || request.postData()?.includes(secret)) leaked = true
  })
  await page.route('**/api/v1/operator/providers', async (route) => {
    const response = await route.fetch()
    const json: unknown = await response.json()
    await route.fulfill({
      response,
      json: { ...(json as object), directMarket: false, cloudMarket: 'missing' },
    })
  })
  await page.goto(site.origin + '/admin/providers')
  await main.getByRole('button', { name: 'Einrichten: DataForSEO' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Cloud-Tarif fehlt').waitFor()
  assert.equal(new URL(page.url()).pathname, '/admin/providers/dataforseo')
  const { publicKey, privateKey } = await generateKeyPair('ECDH-ES', { crv: 'P-256' })
  const key = (await exportSPKI(publicKey)).split('\n').slice(1, -1).join('')
  async function enter(code: string, ranking = false) {
    await dialog.getByLabel(/Einmalcode/).fill(code)
    await dialog.getByLabel(ranking ? 'Anbieterkonto' : 'API-Login').fill('operator@example.test')
    await dialog.getByLabel(ranking ? 'API-Schlüssel' : 'API-Passwort').fill(secret)
    await dialog.getByRole('button', { name: 'Änderung verschlüsseln' }).click()
  }
  await enter('connect.dataforseo.' + key)
  await dialog.getByRole('alert').waitFor()
  await enter('shared.dataforseo.' + key)
  const response = dialog.locator('code.ad-transfer')
  async function verify(code: string, account: object) {
    await dialog.getByRole('button', { name: 'Verschlüsselte Antwort kopieren' }).waitFor()
    const token = await response.innerText()
    assert.ok(!token.includes(secret))
    const { plaintext } = await compactDecrypt(token, privateKey)
    assert.deepEqual(JSON.parse(new TextDecoder().decode(plaintext)), { code, account })
    assert.equal(await dialog.locator('input').count(), 0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Verwerfen', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await verify('shared.dataforseo.' + key, { login: 'operator@example.test', password: secret })
  await page.locator('.settings-nav').getByRole('link', { name: 'Crawl Foundry Connect' }).click()
  await main.getByRole('button', { name: 'Zugang wechseln: DataForSEO' }).click()
  const shared = dialog.getByRole('checkbox', { name: 'Ein Zugang für Cloud und Connect' })
  assert.equal(await shared.isChecked(), true)
  await dialog.getByLabel('API-Passwort').fill(secret)
  await shared.uncheck()
  assert.equal(await dialog.getByLabel('API-Passwort').inputValue(), '')
  await enter('connect.dataforseo.' + key)
  await verify('connect.dataforseo.' + key, { login: 'operator@example.test', password: secret })
  await main.getByRole('button', { name: 'Zugang wechseln: SE Ranking' }).click()
  await page.setViewportSize({ width: 375, height: 820 })
  await enter('connect.seranking.' + key, true)
  await verify('connect.seranking.' + key, { account: 'operator@example.test', apiKey: secret })
  assert.equal(leaked, false)
  p.clean()
})
