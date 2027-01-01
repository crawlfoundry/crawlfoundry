// The first setup of an own installation, from the code of the installer to the tiles. Everything
// but Connect and the offline crawl service answers for real. Nothing leaves the machine.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { BrowserContextOptions, Page } from 'playwright'
import { Dashboard, SiteCrawlStatus } from '@crawlfoundry/contracts/audit'
import type { ConnectAction, ConnectView } from '@crawlfoundry/contracts/connect-installation'
import type { MailSettings } from '@crawlfoundry/contracts/mail'
import type { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import type { SetupProgress } from '@crawlfoundry/contracts/session'
import { issueCode } from '@crawlfoundry/database/operator'
import type { z } from 'zod'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { bingApp, bingWorld } from '../bing.ts'
import { modelProbe } from '../visibility-model.ts'
import { launch, pictures } from './browser.ts'
import { accessibility, verifyLayout, windowFits, windowSizes } from './checks.ts'
import { guided } from './guide.ts'

type Sources = z.infer<typeof SetupSources>
type Installation = Awaited<ReturnType<typeof blankInstallation>>

const desktop = { width: 1440, height: 900 }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const choose = (page: Page, name: string) =>
  page.getByRole('radio', { name: new RegExp('^' + name) }).check()
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true }).waitFor()
const next = (page: Page, name = 'Weiter') => button(page, name).click()

// Every page fits into every screen without scrolling, in both colors. All findings of a way come
// together at its end, so one run shows every page that is off.
let found: string[] = []
const settled = () => {
  const all = found
  found = []
  assert.deepEqual(all, [])
}
const note = (name: string) => (error: unknown) =>
  void found.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
async function look(page: Page, name: string) {
  // Nothing lies under the pointer, so no hint covers the page.
  await page.mouse.move(0, 0)
  for (const [width, height] of windowSizes) {
    const place = `${name} ${width}`
    await page.setViewportSize({ width, height })
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme)
      if (pictures)
        await page.screenshot({
          path: `.agent-work/staging/browser/einrichtung-${name}-${width}${theme === 'light' ? '-hell' : ''}.png`,
          animations: 'disabled',
        })
      if (width === 1440) await accessibility(page).catch(note(place + ' ' + theme))
    }
    await verifyLayout(page, place).catch(note(place))
    const scrolling = await page.evaluate(() =>
      [...document.querySelectorAll('*')].flatMap((part) => {
        const { overflowY } = getComputedStyle(part)
        const free = part === document.documentElement || overflowY === 'auto' || overflowY === 'scroll'
        const more = part.scrollHeight - part.clientHeight
        return free && more > 1 ? [`${part.localName}.${part.className} scrolls by ${more}`] : []
      }),
    )
    found.push(...scrolling.map((problem) => `${place}: ${problem}`))
  }
  await page.setViewportSize(desktop)
}
// The last look at every open page shows where a way ended.
async function end(browser: Awaited<ReturnType<typeof launch>>, name: string) {
  // A way that stopped early still says what it found, and leaves nothing to the next one.
  if (found.length) console.error(name, found)
  found = []
  const pages = browser.contexts().flatMap((context) => context.pages())
  if (pictures)
    for (const [index, page] of pages.entries())
      await page
        .screenshot({ path: `.agent-work/staging/browser/ende-${name}-${index}.png` })
        .catch(() => undefined)
  await browser.close()
}
async function visit(
  browser: Awaited<ReturnType<typeof launch>>,
  t: Installation,
  options: BrowserContextOptions = {},
) {
  const context = await browser.newContext({ viewport: desktop, ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(t.origin)
  return page
}
// The account of the operator without its two pages. The code is never part of an address.
async function operator(t: Installation, page: Page) {
  const created = await page.request.post(t.origin + '/api/v1/setup', {
    headers: { origin: t.origin },
    data: {
      code: await issueCode(t.urls.migrate, t.epoch),
      name: 'Rhea Kern',
      language: 'de',
      email: 'rhea@owner.example',
      password: secret(),
    },
  })
  assert.equal(created.status(), 200)
}
const progressOf = async (t: Installation, page: Page) => {
  const { identity } = (await (await page.request.get(t.origin + '/api/v1/dashboard')).json()) as {
    identity: { session: string }
  }
  const headers = { origin: t.origin, 'X-Crawl-Session': identity.session }
  const url = t.origin + '/api/v1/operator/setup'
  return {
    headers,
    read: async () => (await (await page.request.get(url, { headers })).json()) as SetupProgress,
    write: async (data: SetupProgress) =>
      assert.equal((await page.request.post(url, { headers, data })).status(), 200),
  }
}

await test('setup keeps the dark system appearance through the first sign-in', async () => {
  await using t = await blankInstallation({ web: true })
  const browser = await launch()
  try {
    const page = await visit(browser, t, { locale: 'de-DE', colorScheme: 'dark' })
    await heading(page, 'Willkommen bei Crawl Foundry')
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    await page.evaluate(() => {
      const root = document.documentElement
      new MutationObserver((changes) => {
        if (changes.some((change) => change.oldValue !== 'dark') || root.dataset.theme !== 'dark')
          root.dataset.switched = 'yes'
      }).observe(root, { attributeFilter: ['data-theme'], attributeOldValue: true })
    })
    await page.getByLabel('Einmalcode', { exact: true }).fill(await issueCode(t.urls.migrate, t.epoch))
    await next(page)
    await page.getByLabel('Name', { exact: true }).fill('Rhea Kern')
    await page.getByLabel('E-Mail', { exact: true }).fill('rhea@owner.example')
    await page.getByLabel('Passwort', { exact: true }).fill(secret())
    await next(page, 'Konto anlegen')
    await heading(page, 'Wofür nutzt du Crawl Foundry?')
    assert.equal(await page.locator('html').getAttribute('data-switched'), null)
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    const dashboard = Dashboard.parse(
      await (await page.request.get(t.origin + '/api/v1/dashboard')).json(),
    )
    // The new account keeps following the device instead of what it showed on this day.
    assert.equal(dashboard.appearance?.choice?.theme, 'system')
  } finally {
    await end(browser, 'dunkel')
  }
})

await test('the whole way of a platform choosing own accounts, with a wrong code and in English', async () => {
  await using t = await blankInstallation({ web: true })
  const browser = await launch()
  try {
    const page = await visit(browser, t, { locale: 'en-GB' })
    // The browser speaks English, so does the first page. The choice moves nothing.
    await heading(page, 'Welcome to Crawl Foundry')
    assert.equal(new URL(page.url()).pathname, '/setup')
    await look(page, 'code-en')
    await next(page, 'Deutsch')
    await heading(page, 'Willkommen bei Crawl Foundry')
    await look(page, 'code')
    await next(page)
    await page.getByText('Hier fehlt noch der Code.').waitFor()
    const code = page.getByLabel('Einmalcode', { exact: true })
    await code.fill('falsch')
    await next(page)
    await page.getByText('Der Code ist ungültig oder abgelaufen.').waitFor()
    await code.fill('A'.repeat(32))
    await next(page)
    await page.getByText('Der Code ist ungültig oder abgelaufen.').waitFor()
    await look(page, 'code-falsch')
    const valid = await issueCode(t.urls.migrate, t.epoch)
    await code.fill(valid)
    await next(page)
    await heading(page, 'Wer bist du?')
    assert.equal(new URL(page.url()).pathname, '/setup/account')
    assert.ok(!page.url().includes(valid))
    await look(page, 'konto')
    await next(page, 'Konto anlegen')
    await page.getByText('Das ist noch keine E-Mail-Adresse.').waitFor()
    await look(page, 'konto-fehlt')
    await page.getByLabel('Name', { exact: true }).fill('Rhea Kern')
    await page.getByLabel('E-Mail', { exact: true }).fill('rhea@owner.example')
    await page.getByLabel('Passwort', { exact: true }).fill(secret())
    // Going back keeps what was typed, and the language does too.
    await next(page, 'Zurück')
    await heading(page, 'Willkommen bei Crawl Foundry')
    await next(page)
    await next(page, 'English')
    await heading(page, 'Who are you?')
    assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Rhea Kern')
    await next(page, 'Deutsch')
    await look(page, 'konto-gut')
    await next(page, 'Konto anlegen')

    await heading(page, 'Wofür nutzt du Crawl Foundry?')
    assert.equal(new URL(page.url()).pathname, '/setup/mode')
    await look(page, 'zweck')
    await choose(page, 'Als Plattform')
    await look(page, 'zweck-plattform')
    await next(page)
    await heading(page, 'Was soll zu sehen sein?')
    await look(page, 'module')
    await page.getByRole('switch', { name: 'Backlinks' }).click()
    await next(page)
    await heading(page, 'Wer darf hier ein Konto anlegen?')
    await page.getByText('Solange der E-Mail-Versand fehlt').waitFor()
    await look(page, 'zugang-jeder')
    await choose(page, 'Jeder, mit deiner Freigabe')
    await look(page, 'zugang-freigabe')
    await next(page)
    await page.locator('[data-page=services] h1').waitFor()
    await page.getByText('Website-Crawls').first().waitFor()
    await look(page, 'dienste')
    await next(page)

    await heading(page, 'Wer liefert Daten, KI und E-Mail?')
    await next(page, 'Eigene Zugänge')
    await heading(page, 'Wer liefert Daten, KI und E-Mail?')
    assert.equal(await page.locator('[data-source]').count(), 3)
    await button(page, 'Connect nutzen').waitFor()
    await look(page, 'daten-ohne')
    // Skipping is always possible, and only then the button says so.
    await next(page, 'Später')
    await heading(page, 'Was du selbst verbindest')
    await look(page, 'selbst')
    await next(page)
    await heading(page, 'Wie bezahlen deine Kunden?')
    await button(page, 'Polar: Einrichten').waitFor()
    await look(page, 'zahlen')
    await button(page, 'Polar: Einrichten').click()
    await page.getByRole('dialog').waitFor()
    await windowFits(page, 'zahlen-fenster')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await next(page, 'Später')

    await heading(page, 'Hast du rechtliche Seiten?')
    await look(page, 'recht')
    const imprint = page.getByLabel('Impressum', { exact: true })
    await imprint.fill('rheinwerk impressum')
    await next(page)
    await page.getByText('Der Link muss mit https:// beginnen.').waitFor()
    await look(page, 'recht-falsch')
    // Whoever leaves the beginning out means it.
    await imprint.fill('studio-nord.example/impressum')
    await next(page)
    await heading(page, 'Welche Website zuerst?')
    await look(page, 'website')
    let publicOrigin: string | null = null
    await page.route('**/api/v1/workspaces/*/crawl', async (route) => {
      const response = await route.fetch()
      const status = SiteCrawlStatus.parse(await response.json())
      publicOrigin = status.origin
      await route.fulfill({ response, json: { ...status, online: false } })
    })
    await page.getByLabel('Domain', { exact: true }).fill('https://www.studio-nord.de/seite')
    await look(page, 'website-gut')
    await next(page, 'Prüfung starten')
    await heading(page, 'Deine Website ist angelegt')
    await page.getByText('Prüfungen öffentlicher Websites sind noch nicht eingeschaltet').waitFor()
    await page.getByText('Die erste Prüfung ist nicht gestartet').waitFor()
    assert.match(publicOrigin ?? '', /^https:\/\/(www\.)?studio-nord\.de$/)
    await look(page, 'website-wartet')
    await next(page)

    await heading(page, 'Fertig, Rhea')
    await look(page, 'fertig')
    const tile = (id: string) => page.locator(`[data-tile=${id}]`)
    assert.equal(await page.locator('[data-tile]').count(), 8)
    assert.match(await tile('registration').innerText(), /Mit deiner Freigabe/)
    assert.match(await tile('legal').innerText(), /1 von 3 Links/)
    assert.match(await tile('sources').innerText(), /SEO-Daten fehlen/)
    assert.match(await tile('website').innerText(), /studio-nord\.de/)
    // A tile opens its one page and leads back.
    await tile('modules').click()
    await heading(page, 'Was soll zu sehen sein?')
    await look(page, 'aendern')
    assert.equal(
      await page.getByRole('switch', { name: 'Backlinks' }).getAttribute('aria-checked'),
      'false',
    )
    await next(page, 'Abbrechen')
    await heading(page, 'Fertig, Rhea')
    await next(page, 'Plattform öffnen')
    await page.waitForURL(t.origin + '/')

    // Nothing asks again, and the tiles stay in the settings of the operator.
    assert.equal(await page.getByText('Weiter geht es bei').count(), 0)
    await page.goto(t.origin + '/setup')
    await page.waitForURL(t.origin + '/admin')
    await tile('legal').click()
    await heading(page, 'Hast du rechtliche Seiten?')
    await page
      .getByLabel('Datenschutzerklärung', { exact: true })
      .fill('https://studio-nord.example/daten')
    await next(page, 'Übernehmen')
    await page.waitForURL(t.origin + '/admin')
    await page.getByText('2 von 3 Links').waitFor()
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      if (pictures)
        await page.screenshot({
          path: `.agent-work/staging/browser/einrichtung-wieder-${width}.png`,
          fullPage: true,
        })
      await verifyLayout(page, 'overview ' + width)
      await accessibility(page)
    }
    await page.setViewportSize(desktop)
    // Visitors see the links and the way in that was chosen.
    const visitor = await visit(browser, t)
    await visitor.goto(t.origin + '/signup')
    await visitor.getByRole('heading', { name: 'Konto anfragen' }).waitFor()
    for (const path of ['/signup', '/', '/forgot']) {
      await visitor.goto(t.origin + path)
      const link = visitor.getByRole('link', { name: 'Impressum', exact: true })
      assert.equal(await link.getAttribute('href'), 'https://studio-nord.example/impressum')
      await visitor.getByRole('link', { name: 'Datenschutzerklärung', exact: true }).waitFor()
      for (const [width, height] of windowSizes) {
        await visitor.setViewportSize({ width, height })
        await verifyLayout(visitor, path + ' ' + width)
        if (pictures)
          await visitor.screenshot({
            path: `.agent-work/staging/browser/einrichtung-besucher${path.replace('/', '-')}-${width}.png`,
          })
      }
      await accessibility(visitor)
    }
    settled()
  } finally {
    await end(browser, 'plattform')
  }
})

await test('setup keeps a reserved website without promising a later public audit', async () => {
  await using t = await blankInstallation({ web: true })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: desktop })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await operator(t, page)
    await page.goto(t.origin + '/setup/website')
    await heading(page, 'Welche Website zuerst?')
    await page.getByLabel('Domain', { exact: true }).fill('https://www.studio-nord.example/seite')
    await next(page, 'Prüfung starten')
    await heading(page, 'Deine Website ist angelegt')
    await page.getByText('Diese Adresse ist für öffentliche Crawls gesperrt.').waitFor()
    await page.getByText('Wähle eine öffentliche Domain oder lade einen Website-Export hoch.').waitFor()
    assert.equal(await page.getByText('Die erste Prüfung ist nicht gestartet').count(), 0)
    assert.equal(await page.getByText('crawler --enable').count(), 0)
    assert.equal(await page.locator('.sw-scan.waits, .sw-prog').count(), 0)
    await look(page, 'website-reserviert')
    await next(page)
    await heading(page, 'Fertig, Rhea')
    assert.match(await page.locator('[data-tile=website]').innerText(), /studio-nord\.example/)
    settled()
  } finally {
    await end(browser, 'reserviert')
  }
})

await test('pause, go on from the dashboard and merge a step of another window', async () => {
  await using t = await blankInstallation({ web: true })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: desktop })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await operator(t, page)
    // Every page can be left, and only the account was mandatory.
    await page.goto(t.origin + '/setup')
    await heading(page, 'Wofür nutzt du Crawl Foundry?')
    await choose(page, 'Für mein Team')
    await next(page)
    await heading(page, 'Was soll zu sehen sein?')
    await next(page, 'Pause')
    await page.getByRole('heading', { name: 'Weiter geht es bei „Module“' }).waitFor()
    await page.getByText('Noch 7 Seiten, alle freiwillig.').waitFor()
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      await verifyLayout(page, 'dashboard ' + width)
      await accessibility(page)
      if (pictures)
        await page.screenshot({ path: `.agent-work/staging/browser/einrichtung-spaeter-${width}.png` })
    }
    await page.setViewportSize(desktop)
    // An unfinished setup closes no other page.
    for (const path of ['/account', '/admin', '/admin/providers', '/admin/connect']) {
      await page.goto(t.origin + path)
      await page.getByRole('main').getByRole('heading').first().waitFor()
      assert.equal(new URL(page.url()).pathname, path)
    }
    await page.goto(t.origin)
    await page.getByRole('link', { name: 'Weiter einrichten' }).click()
    await heading(page, 'Was soll zu sehen sein?')

    // Somebody finishes another page meanwhile. Nothing of it and nothing typed here is lost.
    const server = await progressOf(t, page)
    const before = await server.read()
    await server.write({ ...before, done: [...before.done, 'legal'] })
    await page.getByRole('switch', { name: 'Berichte' }).click()
    await next(page)
    await heading(page, 'Wer darf hier ein Konto anlegen?')
    const after = await server.read()
    assert.ok(after.done.includes('legal') && after.done.includes('modules'))
    assert.deepEqual([after.mode, after.last, after.finished], ['team', 'registration', false])

    // A page of the platform does not exist here, an unknown one leads to where it stopped.
    await page.goto(t.origin + '/setup/payments')
    await heading(page, 'Wer darf hier ein Konto anlegen?')
    // Skip to the end.
    for (const title of [
      'Das läuft schon|Fast alles läuft|Noch läuft nicht alles',
      'Wer liefert Daten, KI und E-Mail?',
      'Was du selbst verbindest',
      'Hast du rechtliche Seiten?',
      'Welche Website zuerst?',
    ]) {
      await page.locator('.su-page footer .btn.primary, .su-page footer button').last().click()
      await page
        .getByRole('heading', { level: 1, name: new RegExp(`^(${title.replace('?', '\\?')})$`) })
        .waitFor()
    }
    await next(page)
    await heading(page, 'Fertig, Rhea')
    assert.equal(await page.locator('[data-tile]').count(), 7)
    await look(page, 'fertig-offen')
    const end = await server.read()
    assert.ok(end.skipped.includes('sources') && end.skipped.includes('website'))
    // Without a website the dashboard still offers one.
    await next(page, 'Plattform öffnen')
    await button(page, 'Website hinzufügen').waitFor()
    assert.equal(await page.getByText('Weiter geht es bei').count(), 0)
    settled()
  } finally {
    await end(browser, 'pause')
  }
})

await test('suggestions need a source before the switch can be used', async () => {
  let checks = 0
  await using t = await blankInstallation({
    web: true,
    providers: {
      external: true,
      externalSend: (request) => {
        if (request.url.startsWith('https://suggestqueries.google.com/')) checks++
        return modelProbe(request)
      },
    },
  })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: desktop })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await operator(t, page)
    await page.goto(t.origin + '/setup/services')
    const open = button(page, 'Autovervollständigung: Einrichten')
    const toggle = page.getByRole('switch', { name: 'Autovervollständigung' })
    await open.waitFor()
    await page.getByText('Quelle fehlt.').waitFor()
    assert.equal(await toggle.count(), 0)
    const guide = guided(page, 'erst-vorschlaege')
    await open.click()
    await guide.title('Woher kommen Vorschläge?')
    await guide.window.getByText(/Google erhält Suchbegriff, Land und Sprache/).waitFor()
    await page.keyboard.press('Escape')
    await guide.window.waitFor({ state: 'hidden' })
    await open.waitFor()
    assert.equal(checks, 0)
    await open.click()
    await guide.title('Woher kommen Vorschläge?')
    await guide.press('Einschalten')
    await guide.title('Vorschläge sind eingerichtet')
    await guide.press('Fertig')
    await toggle.waitFor()
    assert.equal(checks, 1)
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await toggle.click()
    await page.getByText('Aus. Nichts geht an Google.').waitFor()
    await page.reload()
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    assert.equal(await open.count(), 0)
    assert.equal(checks, 1)
  } finally {
    await end(browser, 'vorschlaege')
  }
})

await test('an access is set up in place, and a missing website holds nobody up', async () => {
  await using t = await blankInstallation({
    web: true,
    providers: { external: true, externalSend: bingWorld().send },
  })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: desktop })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await operator(t, page)
    await page.goto(t.origin + '/setup/providers')
    await heading(page, 'Was du selbst verbindest')
    const names = page.locator('.su-page').getByRole('button', { name: /: Einrichten$/ })
    await names.first().waitFor()
    assert.deepEqual(
      await names.evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label'))),
      ['Google-Zugang', 'Bing Webmaster Tools', 'Chrome-Ladezeiten', 'GitHub'].map(
        (name) => name + ': Einrichten',
      ),
    )
    await look(page, 'zugaenge')
    const guide = guided(page, 'erst-zugang')
    await button(page, 'Google-Zugang: Einrichten').click()
    await guide.title('Search Console aktivieren')
    await guide.looks('google')
    // A reload opens it again, closing leads back to the page.
    await page.reload()
    await guide.title('Search Console aktivieren')
    assert.equal(new URL(page.url()).pathname, '/setup/providers/google')
    await page.keyboard.press('Escape')
    await guide.window.waitFor({ state: 'hidden' })
    await page.waitForURL(t.origin + '/setup/providers')

    await button(page, 'Bing Webmaster Tools: Einrichten').click()
    await guide.next()
    await guide.next()
    await guide.paste('id', bingApp.clientId)
    await guide.paste('secret', bingApp.clientSecret)
    await guide.says('Gespeichert.')
    await guide.next()
    await guide.title('Einmal selbst anmelden')
    await guide.says('Dafür fehlt noch eine Website.')
    await guide.looks('ohne-website')
    await guide.next()
    await guide.press('Fertig')
    await guide.window.waitFor({ state: 'hidden' })
    await button(page, 'Bing Webmaster Tools: Ansehen').waitFor()
    await next(page)
    await heading(page, 'Hast du rechtliche Seiten?')
    settled()
  } finally {
    await end(browser, 'zugaenge')
  }
})

const none: ConnectView = {
  at: Date.now(),
  available: true,
  reachable: true,
  attempt: null,
  link: null,
  monthCents: 0,
  waiting: 0,
  organizations: [],
  uses: {},
  sources: {
    data: { source: 'own_key', revision: 0, login: null },
    answers: { source: 'own_key', revision: 0, stored: false },
  },
}
const connected: ConnectView = {
  ...none,
  link: {
    id: randomUUID(),
    payer: 'Studio Nord',
    state: 'active',
    ended: null,
    since: Date.now(),
    contactAt: Date.now(),
    availableCents: 5000,
    stopped: null,
    fundsUrl: null,
    monthlyLimit: 10000,
    payerLimit: 10000,
    products: ['organic', 'visibility'],
  },
  sources: {
    data: { source: 'connect', revision: 1, login: null },
    answers: { source: 'connect', revision: 1, stored: false },
  },
}
const uses = {
  seo: 'missing',
  answers: 'missing',
  texts: 'missing',
  agents: 'missing',
  mail: 'missing',
} as const satisfies Sources['uses']
const today: Sources = {
  available: true,
  connected: false,
  offers: { seo: true, answers: true, texts: false, agents: false, mail: false },
  offersModels: ['openai', 'anthropic', 'perplexity', 'openrouter'],
  offersSuppliers: ['dataforseo'],
  uses,
  providers: [],
}

await test('a fresh installation can choose Connect before its first price list', async () => {
  await using t = await blankInstallation({ web: true })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: desktop })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await operator(t, page)
    const server = await progressOf(t, page)
    await server.write({ ...(await server.read()), mode: 'agency', last: 'sources' })
    const response = await page.request.get(t.origin + '/api/v1/operator/setup/sources', {
      headers: server.headers,
    })
    assert.equal(response.status(), 200)
    const sources = (await response.json()) as Sources
    assert.deepEqual(
      [sources.available, sources.connected, Object.values(sources.offers).some(Boolean)],
      [true, false, false],
    )
    const headers = { 'X-Crawl-Release': response.headers()['x-crawl-release'] ?? '' }
    const actions: ConnectAction[] = []
    let view = none
    let refuses = true
    await page.route('**/api/v1/operator/connect', (route) => {
      if (route.request().method() === 'POST') {
        const action = route.request().postDataJSON() as ConnectAction
        if (refuses) return route.fulfill({ headers, json: { issue: 'unavailable', view } })
        actions.push(action)
        if (action.action === 'start')
          view = {
            ...none,
            attempt: { url: t.origin + '/admin/connect#asked', expiresAt: Date.now() + 3600000 },
          }
        if (action.action === 'collect') view = connected
        return route.fulfill({ headers, json: { issue: null, view } })
      }
      return route.fulfill({ headers, json: view })
    })
    await page.goto(t.origin + '/setup')
    await heading(page, 'Wer liefert Daten, KI und E-Mail?')
    await button(page, 'Crawl Foundry Connect: Verbinden').waitFor()
    // What Connect is made for shows as a preview, never as something this installation has.
    assert.equal(await page.locator('.su-card.solo [data-use]').count(), 0)
    assert.deepEqual(await page.locator('.su-card.preview li strong').allInnerTexts(), [
      'SEO-Daten',
      'KI-Sichtbarkeit',
      'Texte',
      'E-Mail',
    ])
    await page.getByText('Anfragen und Antworten gehen durch Connect.').waitFor()
    await look(page, 'connect-start')
    await next(page, 'Eigene Zugänge')
    await button(page, 'DataForSEO: Einrichten').waitFor()
    await button(page, 'SE Ranking: Einrichten').waitFor()
    assert.equal(await page.locator('[data-source]').count(), 3)
    await next(page, 'Connect nutzen')
    // A refused start stays in the card with its reason and one way on.
    await next(page, 'Crawl Foundry Connect: Verbinden')
    const refused = page.locator('.su-card').getByRole('alert')
    await refused.waitFor()
    assert.notEqual(await refused.innerText(), '')
    await button(page, 'Crawl Foundry Connect: Erneut verbinden').waitFor()
    await look(page, 'connect-fehler')
    refuses = false
    assert.equal(actions.length, 0)
    const outgoing = page.waitForURL('**/admin/connect#asked', { waitUntil: 'commit' })
    await next(page, 'Crawl Foundry Connect: Erneut verbinden')
    await outgoing
    await page.waitForURL('**/setup/sources')
    await page.getByText('Studio Nord, höchstens 100').waitFor()
    assert.deepEqual([...new Set(actions.map((x) => x.action))], ['start', 'collect'])
    assert.equal(await page.locator('.su-card.solo [data-use]').count(), 0)
    await look(page, 'connect-paired')
    settled()
  } finally {
    await end(browser, 'connect-start')
  }
})

for (const { name, offers, offersModels, models, offersSuppliers, supplied, tiles, done } of [
  {
    name: 'heute',
    offers: today.offers,
    offersModels: today.offersModels,
    models: 'Google-KI, GPT, Claude, Perplexity',
    offersSuppliers: today.offersSuppliers,
    supplied: ['Keywords, Rankings, Backlinks'],
    tiles: ['SEO-Daten', 'KI-Sichtbarkeit'],
    done: 'E-Mail fehlt',
  },
  {
    name: 'voll',
    offers: { seo: true, answers: true, texts: true, agents: true, mail: true },
    offersModels: [...today.offersModels, 'gemini' as const],
    models: 'GPT, Claude, Gemini, Perplexity',
    offersSuppliers: ['dataforseo' as const, 'seranking' as const],
    supplied: ['DataForSEO Keywords, Rankings, Backlinks', 'SE Ranking Suchvolumen und Schwierigkeit'],
    tiles: ['SEO-Daten', 'KI-Sichtbarkeit', 'Texte', 'Agenten', 'E-Mail'],
    done: 'Über Connect',
  },
])
  await test(`Connect is chosen, shows what it offers (${name}) and gives way to own accesses`, async () => {
    await using t = await blankInstallation({ web: true })
    const browser = await launch()
    try {
      const context = await browser.newContext({ viewport: desktop })
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      await operator(t, page)
      // The page only trusts answers of its own release.
      const answered = await page.request.get(t.origin + '/api/v1/capabilities')
      const headers = { 'X-Crawl-Release': answered.headers()['x-crawl-release'] ?? '' }
      let view = none
      let ownMail = false
      const quiet = 'Eigener Mailserver für Kundenberichte'
      const actions: ConnectAction[] = []
      await page.route('**/api/v1/operator/connect', (route) => {
        if (route.request().method() === 'POST') {
          const action = route.request().postDataJSON() as ConnectAction
          actions.push(action)
          if (action.action === 'start')
            view = {
              ...none,
              attempt: { url: t.origin + '/admin/connect#asked', expiresAt: Date.now() + 3_600_000 },
            }
          if (action.action === 'collect') view = connected
          return route.fulfill({ headers, json: { issue: null, view: { ...view, at: Date.now() } } })
        }
        return route.fulfill({ headers, json: { ...view, at: Date.now() } })
      })
      await page.route('**/api/v1/operator/setup/sources', (route) =>
        route.fulfill({
          headers,
          json: {
            ...today,
            offers,
            offersModels,
            offersSuppliers,
            connected: !!view.link,
            uses: Object.fromEntries(
              Object.entries(offers).map(([part, offered]) => [
                part,
                part === 'mail' && ownMail ? 'own' : offered && view.link ? 'connect' : 'missing',
              ]),
            ) as Sources['uses'],
          } satisfies Sources,
        }),
      )
      const server = await progressOf(t, page)
      await server.write({ ...(await server.read()), mode: 'agency', last: 'sources' })
      await page.goto(t.origin + '/setup')
      await heading(page, 'Wer liefert Daten, KI und E-Mail?')
      const card = page.locator('.su-card.solo')
      assert.deepEqual(await card.locator('li strong').allInnerTexts(), tiles)
      // Only the models that the server names.
      await card.getByText(models, { exact: true }).waitFor()
      // The second supplier of SEO data has its own line only where the server offers it.
      assert.deepEqual(await card.locator('[data-use=seo] small').allTextContents(), supplied)
      // Emails only go through Connect where it sends them.
      const through = offers.mail ? 'Anfragen, Texte und E-Mails' : 'Anfragen und Antworten'
      await card.getByText(through + ' gehen durch Connect.').waitFor()
      const state = name === 'voll' ? 'daten' : 'daten-heute'
      await look(page, state)

      // Own accesses take the place of the card, one source each. Emails only have a choice where
      // Connect sends them.
      await button(page, 'Eigene Zugänge').click()
      const sources = page.locator('[data-source]')
      assert.equal(await sources.count(), 3)
      assert.equal(await page.getByText('Eigener Zugang', { exact: true }).count(), offers.mail ? 3 : 2)
      // Both suppliers of SEO data are set up in a line of their own, whatever Connect offers.
      const rows = sources.first().locator('.su-source')
      assert.deepEqual(await rows.locator('strong').allInnerTexts(), ['DataForSEO', 'SE Ranking'])
      assert.equal(
        await rows.getByRole('button', { name: /^(DataForSEO|SE Ranking): Einrichten$/ }).count(),
        2,
      )
      await look(page, name === 'voll' ? 'daten-eigene' : 'daten-eigene-heute')
      await sources.first().getByText('Connect', { exact: true }).click()
      await button(page, 'Crawl Foundry Connect: Verbinden').waitFor()
      assert.deepEqual(await rows.locator('small').allInnerTexts(), [
        offersSuppliers.length > 1 ? 'DataForSEO, SE Ranking' : 'Keywords, Rankings, Backlinks',
      ])
      await look(page, name === 'voll' ? 'daten-gemischt' : 'daten-gemischt-heute')
      await button(page, 'Doch alles über Connect').click()
      await card.waitFor()

      // Connecting agrees to no purchase and leads back to this page.
      await next(page, 'Crawl Foundry Connect: Verbinden')
      await page.waitForURL('**/setup/sources')
      await page.getByText('Studio Nord, höchstens 100').waitFor()
      assert.deepEqual([...new Set(actions.map(({ action }) => action))], ['start', 'collect'])
      // Without emails from Connect the own mail server asks for them.
      await button(page, offers.mail ? quiet : 'Eigener Mailserver: Eintragen').waitFor()
      assert.equal(
        await page.getByText('Connect verschickt gerade keine E-Mails.').count(),
        offers.mail ? 0 : 1,
      )
      await look(page, name === 'voll' ? 'daten-bereit' : 'daten-bereit-heute')
      // An own mail server sends everything, whatever Connect offers, and says so with its address.
      await page.route('**/api/v1/operator/mail', async (route) => {
        const settings = (await (await route.fetch()).json()) as MailSettings
        const kinds = settings.kinds.map(({ kind }) => ({ kind, way: 'smtp', today: 0, limit: null }))
        const server = { configured: true, version: 1, host: 'smtp.garten.example', port: 587 }
        const login = { security: 'starttls', username: null, sender: 'post@garten.example' }
        await route.fulfill({ headers, json: { ...settings, ...server, ...login, kinds } })
      })
      ownMail = true
      await page.reload()
      await page.getByText('post@garten.example verschickt alles').waitFor()
      await button(page, 'Eigener Mailserver: Ändern').waitFor()
      assert.equal(await page.locator('[data-use="mail"]').count(), 0)
      await look(page, name === 'voll' ? 'daten-mailserver' : 'daten-mailserver-heute')
      ownMail = false
      await page.unroute('**/api/v1/operator/mail')
      await page.reload()
      await button(page, offers.mail ? quiet : 'Eigener Mailserver: Eintragen').waitFor()
      await next(page)
      await heading(page, 'Was du selbst verbindest')
      // What Connect leaves out stands here.
      assert.equal(await page.getByText('Agenten und Texte').count(), offers.agents ? 0 : 1)
      // The mail server stands on the page of the sources and nowhere else.
      assert.equal(await page.getByText('Eigener Mailserver').count(), 0)
      await look(page, name === 'voll' ? 'selbst-voll' : 'selbst-heute')
      await page.goto(t.origin + '/setup/finish')
      await heading(page, 'Fertig, Rhea')
      const tile = page.locator('[data-tile=sources]')
      assert.match(await tile.innerText(), /Daten, KI, E-Mail/)
      assert.match(await tile.innerText(), new RegExp(done))
      await look(page, name === 'voll' ? 'fertig-voll' : 'fertig-heute')
      settled()
    } finally {
      await end(browser, name)
    }
  })
