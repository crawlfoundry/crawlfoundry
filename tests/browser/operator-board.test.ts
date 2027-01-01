// The operator's bill, runs, decisions, organizations and limits. The answers are made up here,
// so every state can be seen. tests/db proves the numbers and the rights behind them.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page, Route } from 'playwright'
import { Client } from 'pg'
import { problemBody } from '@crawlfoundry/contracts/errors'
import type { OperatorBoard } from '@crawlfoundry/contracts/operator-board'
import { accessibility, verifyLayout, windowEverywhere, windowSizes } from './checks.ts'
import * as answers from './operator-answers.ts'
import { product } from './product.ts'

const pictures = !!process.env.CF_SHOTS
// The page in every size and both themes.
async function everywhere(page: Page, name: string) {
  for (const [width, height] of windowSizes) {
    await page.setViewportSize({ width, height })
    for (const theme of pictures ? (['hell', 'dunkel'] as const) : (['dunkel'] as const)) {
      await page.evaluate((dark) => {
        document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      }, theme === 'dunkel')
      await verifyLayout(page, [name, width, theme].join(' '))
      if (width !== 1280) await accessibility(page)
      await page.screenshot({
        path: `.agent-work/staging/browser/${name}-${width}${theme === 'hell' ? '-hell' : ''}.png`,
        animations: 'disabled',
        fullPage: true,
      })
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

async function operator() {
  const app = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = app
  const now = Date.now()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  await pg.query('UPDATE app.installation SET backup_at=$1,verified_at=$2', [now - 2000, now - 1000])
  await pg.end()
  // The app takes an answer only from its own version.
  const own = (await page.request.get(site.origin + '/api/v1/capabilities')).headers()
  const release = { 'X-Crawl-Release': own['x-crawl-release'] ?? '' }
  // Services of a complete installation, so only the states of the test stand out.
  await page.route('**/api/v1/operator', async (route) => {
    const response = await route.fetch()
    const status = (await response.json()) as { diagnostics: object }
    const diagnostics = { ...status.diagnostics, crawl: true }
    await route.fulfill({
      response,
      json: { ...status, worker: true, browser: true, diagnostics, ...extra },
    })
  })
  let extra: object = {}
  const given = new Map<string, unknown>()
  // One answer per address. undefined stands for a server that cannot answer.
  const swap = (path: string, json: unknown) => given.set(path, json)
  const answer = async (path: string, json: unknown) => {
    const known = given.has(path)
    swap(path, json)
    if (known) return
    await page.route(
      (url) => url.pathname === '/api/v1/operator' + path,
      async (route) => {
        const current = given.get(path)
        const body = typeof current === 'function' ? (current as (r: Route) => unknown)(route) : current
        if (body === undefined) await route.fulfill({ status: 503, body: 'Unavailable' })
        else await route.fulfill({ headers: release, json: body })
      },
    )
  }
  return {
    ...app,
    now,
    answer,
    swap,
    release,
    status: (more: object) => (extra = more),
    // A mail server is set up. No message leaves the test.
    mail: () =>
      page.route('**/api/v1/operator/mail', async (route) => {
        const response = await route.fetch()
        const mail = (await response.json()) as object
        await route.fulfill({ response, json: { ...mail, configured: true } })
      }),
    // A new page keeps no answer of the one before.
    open: async (path: string) => {
      await page.goto('about:blank')
      await page.goto(site.origin + path)
      await page.getByRole('heading', { level: 1 }).waitFor()
      await page.waitForFunction(() => !document.querySelector('main .loading'))
    },
    main: page.getByRole('main'),
  }
}
const range = (route: Route) => {
  const { searchParams } = new URL(route.request().url())
  return { from: Number(searchParams.get('from')), until: Number(searchParams.get('until')) }
}
const month = (at: number) => new Date(at).toISOString().slice(0, 7)

await test('the bill separates sales, gifts and purchases and compares equal lengths', async () => {
  await using app = await operator()
  const { page, main, answer, open, clean, now } = app
  const asked: { from: number; until: number }[] = []
  const thisMonth = Date.parse(month(now) + '-01')
  await answer('/board', answers.board())
  await answer('/figures', (route: Route) => {
    const period = range(route)
    asked.push(period)
    return answers.figures(period, 'selling', period.from < thisMonth ? 0.86 : 1)
  })
  await open('/admin/figures')
  const bill = main.getByRole('table', { name: /^Rechnung für/ })
  await bill.waitFor()
  const line = async (name: RegExp) => {
    const cells = bill.getByRole('row').filter({ hasText: name }).getByRole('cell')
    return (await cells.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
  }
  // Gifts leave the usage before it counts as sales. The own access sells nothing.
  assert.deepEqual(await line(/^Verbrauch/), ['1.211,80 €', '431,90 €', '–', '1.643,70 €'])
  assert.deepEqual(await line(/^Geschenkt/), ['-96,40 €', '-24,50 €', '–', '-120,90 €'])
  const [cloud, connect, own, all] = await line(/^Umsatz(?! im)/)
  assert.ok(cloud?.startsWith('1.115,40 €'), cloud)
  assert.ok(connect?.startsWith('407,40 €'), connect)
  assert.equal(own, '–')
  assert.ok(all?.startsWith('1.522,80 €'), all)
  assert.deepEqual((await line(/^Einkauf/))[2], '-18,42 €')
  assert.ok((await line(/^Marge/))[3]?.startsWith('578,41 €'))
  // The month before is asked for the same length and the tip says so.
  assert.equal(asked.length, 2)
  const [running, former] = asked.toSorted((a, b) => b.from - a.from)
  assert.ok(former!.until <= running!.from)
  assert.ok(former!.until - former!.from <= running!.until - running!.from)
  const delta = bill.locator('.db-delta').first()
  await delta.hover()
  await page.getByText(/^Der Monat läuft noch\. Verglichen mit dem gleich langen Zeitraum/).waitFor()
  await page.mouse.move(0, 0)
  // Rare lines are left out until they matter.
  assert.equal(await bill.getByText('Zahlungsgebühren').count(), 0)
  await main.getByRole('table', { name: 'Nach Produkt' }).getByText('KI-Sichtbarkeit').waitFor()
  await everywhere(page, 'rechnung-voll')

  // A phone shows one channel at a time.
  await page.setViewportSize({ width: 390, height: 844 })
  const choice = main.getByRole('group', { name: 'Kanal' }).first()
  await choice.getByRole('button', { name: 'Eigener' }).click()
  await bill.getByText('-18,42 €').filter({ visible: true }).first().waitFor()
  assert.equal(await bill.getByText('1.522,80 €').filter({ visible: true }).count(), 0)
  await page.setViewportSize({ width: 1440, height: 900 })

  // The month before stands in the address and survives a reload.
  await main.getByRole('button', { name: 'Monat davor' }).click()
  const earlier = month(thisMonth - 1)
  await page.waitForURL((url) => url.searchParams.get('month') === earlier)
  await page.reload()
  await bill.waitFor()
  await main.getByRole('button', { name: 'Monat danach' }).click()
  await page.waitForURL((url) => !url.searchParams.has('month'))

  // The daily email. The button names the state and who gets it, and never moves the month.
  const daily = main.getByRole('button', { name: 'Tägliche E-Mail' })
  const stepper = main.getByRole('group', { name: 'Monat', exact: true })
  // The tip takes the text of a button under the pointer.
  const says = async (text: string | RegExp) => {
    await page.mouse.move(2, 2)
    await page.getByTitle(text).waitFor()
  }
  const places = async () => [await daily.boundingBox(), await stepper.boundingBox()]
  await says(/^Für die tägliche E-Mail fehlt noch der E-Mail-Versand/)
  const before = await places()
  const switched: unknown[] = []
  let refuse = true
  await page.route('**/api/v1/operator/daily', async (route) => {
    if (refuse) return route.fulfill({ status: 503, body: 'Unavailable' })
    const body = route.request().postDataJSON() as { enabled: boolean }
    switched.push(body)
    app.swap('/board', answers.board({ dailyMail: body.enabled }))
    await route.fulfill({ headers: app.release, json: { changed: true } })
  })
  // Without a mail server it leads on in a window of this page.
  await daily.click()
  await app.dialog.getByRole('heading').first().waitFor()
  assert.equal(new URL(page.url()).pathname, '/admin/figures')
  await page.keyboard.press('Escape')
  await app.dialog.waitFor({ state: 'detached' })
  assert.deepEqual(switched, [])
  await app.mail()
  await open('/admin/figures')
  await says('Der Bericht zum Vortag ist aus. Täglich an betreiber@seo.example schicken')
  await daily.click()
  await main.getByRole('alert').waitFor({ state: 'attached' })
  assert.deepEqual(await places(), before)
  refuse = false
  await daily.click()
  await says('Der Bericht zum Vortag geht jeden Tag an betreiber@seo.example. Ausschalten')
  assert.equal(await daily.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await places(), before)
  await everywhere(page, 'rechnung-taeglich')
  await daily.click()
  await says(/^Der Bericht zum Vortag ist aus/)
  assert.deepEqual(switched, [{ enabled: true }, { enabled: false }])
  assert.ok(await main.getByRole('button', { name: 'Monat danach' }).isDisabled())

  await answer('/figures', (route: Route) => answers.figures(range(route), 'empty'))
  await open('/admin/figures')
  await main.getByText(/^Noch kein Umsatz im /).waitFor()
  await everywhere(page, 'rechnung-leer')
  await answer('/figures', undefined)
  await open('/admin/figures')
  await main.getByText('Die Zahlen ließen sich nicht laden', { exact: true }).waitFor()
  await everywhere(page, 'rechnung-fehler')

  // An own server sells nothing. Only the bills of the providers count.
  await answer('/board', answers.board({}, 'own'))
  await answer('/figures', (route: Route) => {
    const period = range(route)
    return answers.figures(period, 'own', period.from < thisMonth ? 1.2 : 1)
  })
  await open('/admin/figures')
  await main.getByText('38,72 €').first().waitFor()
  await main.getByText('Abrufe bei OpenRouter').waitFor()
  assert.equal(await main.getByRole('table', { name: /^Rechnung/ }).count(), 0)
  assert.equal(await main.getByText('Umsatz', { exact: true }).count(), 0)
  await everywhere(page, 'rechnung-eigen')
  clean()
})

await test('runs stand by cause, with the next step beside the list', async () => {
  await using app = await operator()
  const { page, main, answer, open, clean, now, site } = app
  const { org } = site.fixture
  await answer('/board', answers.board())
  await answer('/queue', answers.queues)
  await answer('/causes', answers.causes(now))
  await answer('/runs', answers.runs(now, org, 3))
  await open('/admin/runs')
  const list = main.getByRole('region', { name: 'Was hängt oder scheitert' })
  const receipt = list.getByRole('button', { name: /Beleg vom Anbieter fehlt/ })
  await receipt.getByText('4,20 €').waitFor()
  await main
    .getByRole('listitem')
    .filter({ hasText: 'Rankings und Suchdaten' })
    .getByText('41')
    .waitFor()
  await everywhere(page, 'ursachen-voll')

  await receipt.click()
  const pane = main.getByRole('complementary', { name: 'Beleg vom Anbieter fehlt' })
  await pane.getByText('Suche den Kauf in der Abrechnung des Anbieters.').waitFor()
  await pane.getByText('Studio Nord').first().waitFor()
  await everywhere(page, 'ursachen-beleg')
  // Another row replaces the pane, the cross closes it.
  await list.getByRole('button', { name: /Anbieterguthaben reicht nicht/ }).click()
  await main
    .getByRole('complementary', { name: 'Anbieterguthaben reicht nicht' })
    .getByRole('link', { name: 'Zum Anbieter' })
    .waitFor()
  await everywhere(page, 'ursachen-offen')
  await main.getByRole('complementary').getByRole('button', { name: 'Schließen' }).click()
  assert.equal(await main.getByRole('complementary').count(), 0)

  await answer('/causes', { since: now - answers.day, items: [] })
  await open('/admin/runs')
  await main.getByText('Kein Lauf braucht dich', { exact: true }).waitFor()
  await everywhere(page, 'ursachen-leer')
  await answer('/causes', undefined)
  await answer('/queue', undefined)
  await open('/admin/runs')
  await main.getByText('Die Läufe ließen sich nicht laden', { exact: true }).waitFor()
  await main.getByText('Die Warteschlange ließ sich nicht laden', { exact: true }).waitFor()
  await everywhere(page, 'ursachen-fehler')
  clean()
})

await test('the overview settles what waits without leaving the list', async () => {
  await using app = await operator()
  const { page, main, answer, swap, open, clean, now, site, status } = app
  const { org, owner } = site.fixture
  const waiting: Partial<OperatorBoard['attention']> = { refunds: 1, signups: 1, giftReviews: 1 }
  await answer('/board', answers.board(waiting))
  await answer('/causes', { ...answers.causes(now), items: answers.causes(now).items.slice(0, 2) })
  await answer('/runs', answers.runs(now, org, 3))
  await answer('/payments', answers.payments(now))
  await answer('/registration', answers.signups(now))
  await answer('/welcome', answers.gifts(now, org))
  await answer(
    '/organizations/' + org,
    answers.organization(now, { id: org, owner: owner.subject, full: true }),
  )
  status({ update: answers.offer(now) })
  const preview = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/v1/operator',
  )
  await open('/admin')
  const headers = (await preview).headers()
  assert.equal(headers['x-crawl-diagnostics'], '1')
  assert.equal(headers['x-crawl-update-preview'], '1')
  const desk = main.getByRole('region', { name: 'Zu tun' })
  const row = (name: RegExp) => desk.getByRole('button', { name })
  // The most urgent entry stands open beside the list, a phone starts with the list.
  await desk.getByRole('complementary', { name: 'Beleg vom Anbieter fehlt' }).waitFor()
  const open7 = page.locator('.settings-nav').getByLabel('7 offen')
  await open7.first().waitFor()
  await everywhere(page, 'pult-voll')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await row(/3 Käufe ohne Beleg/).isVisible())
  assert.equal(await desk.getByRole('complementary').count(), 0)
  await page.setViewportSize({ width: 1440, height: 900 })

  // A customer waits since the request, not since the payment.
  await desk.getByRole('complementary').getByRole('button', { name: 'Schließen' }).click()
  await row(/Erstattung für Büro Beispiel/)
    .getByText('seit 26 Std.')
    .waitFor()
  await row(/Erstattung für Büro Beispiel/).click()
  const refund = desk.getByRole('complementary', { name: 'Erstattung für Büro Beispiel' })
  const pay = refund.getByRole('button', { name: 'Erstatten · 23,80 €' })
  assert.ok(await pay.isDisabled(), 'a refund needs its reason')
  await refund.getByRole('button', { name: 'Auf Wunsch' }).click()
  assert.ok(await pay.isEnabled())
  await everywhere(page, 'pult-erstattung')
  let sent: unknown
  await page.route('**/api/v1/operator/payments/command', async (route) => {
    sent = route.request().postDataJSON()
    const settled = { ...answers.payments(now), refunds: [] }
    swap('/board', answers.board({ ...waiting, refunds: 0 }))
    swap('/payments', settled)
    await route.fulfill({ headers: app.release, json: { result: 'ok', board: settled } })
  })
  await pay.click()
  await row(/Erstattung für Büro Beispiel/).waitFor({ state: 'detached' })
  assert.deepEqual(sent, {
    action: 'decideRefund',
    id: answers.refund(now).id,
    version: 2,
    approve: true,
    note: 'Auf Wunsch',
    checked: false,
  })
  // The next entry opens by itself.
  const signup = desk.getByRole('complementary', { name: 'Neues Konto wartet' })
  await row(/Adresse unbestätigt.*neu@optik\.example/).waitFor()
  await signup.getByRole('button', { name: 'Freigeben' }).waitFor()
  await everywhere(page, 'pult-konto')
  await row(/verein@beispiel\.example/).click()
  const gift = desk.getByRole('complementary', { name: /Startguthaben/ })
  await gift.getByRole('button', { name: 'Schenken · 5,00 €' }).waitFor()
  await gift.getByText('Studio Nord').waitFor()
  await everywhere(page, 'pult-geschenk')
  await row(/^Connect-Grenze zu 84/).click()
  await everywhere(page, 'pult-grenze')
  await row(/Version 0\.0\.7 ist bereit/).click()
  await everywhere(page, 'pult-version')
  await open('/admin/system')
  await main.getByText('Version 0.0.7 ist bereit').waitFor()
  await main
    .locator('code')
    .filter({ hasText: /update --home/ })
    .waitFor()

  const expired = answers.signups(now)
  expired.requests[0]!.expiresAt = now - 1
  swap('/registration', expired)
  await open('/admin')
  await row(/Anfrage abgelaufen.*neu@optik\.example/).click()
  const closed = desk.getByRole('complementary', { name: /Anfrage abgelaufen/ })
  for (const name of ['Freigeben', 'Ablehnen'])
    assert.ok(await closed.getByRole('button', { name }).isDisabled())

  // A part that is missing is named, nothing claims to be complete.
  status({})
  await answer('/board', answers.board({ connectLow: false }))
  await answer('/causes', undefined)
  await open('/admin')
  await main.getByText('Kein Stand für: Läufe und Fehler. Alles andere ist aktuell.').waitFor()
  await everywhere(page, 'pult-teils')
  await answer('/board', undefined)
  await open('/admin')
  await main.getByText('Die Übersicht ließ sich nicht laden', { exact: true }).waitFor()
  await everywhere(page, 'pult-fehler')
  await answer('/board', answers.board({ connectLow: false }))
  await answer('/causes', { since: now - answers.day, items: [] })
  await open('/admin')
  await main.getByText('Alles läuft', { exact: true }).waitFor()
  await everywhere(page, 'pult-leer')
  clean()
})

await test('refund drafts stay with their request and a late reply keeps the pane closed', async () => {
  await using app = await operator()
  const { page, main, answer, swap, open, clean, now } = app
  const first = answers.refund(now)
  const other = { ...first, id: '60fb7975-c748-494a-83e4-a39accedab12', organization: 'Studio Nord' }
  await answer('/board', answers.board({ refunds: 2 }))
  await answer('/causes', { since: now - answers.day, items: [] })
  await answer('/payments', { ...answers.payments(now), refunds: [first, other] })
  await open('/admin')
  const desk = main.getByRole('region', { name: 'Zu tun' })
  const pane = desk.getByRole('complementary')
  const pay = pane.getByRole('button', { name: 'Erstatten · 23,80 €' })
  await pane.getByRole('button', { name: 'Auf Wunsch' }).click()
  assert.ok(await pay.isEnabled())
  await desk.getByRole('button', { name: /Erstattung für Studio Nord/ }).click()
  assert.ok(await pay.isDisabled())
  await pane.getByRole('button', { name: 'Auf Wunsch' }).click()
  const reply = Promise.withResolvers<void>()
  await page.route('**/api/v1/operator/payments/command', async (route) => {
    await reply.promise
    const board = answers.payments(now)
    swap('/payments', board)
    swap('/board', answers.board({ refunds: 1 }))
    await route.fulfill({ headers: app.release, json: { result: 'ok', board } })
  })
  await pay.click()
  await pane.getByRole('button', { name: 'Schließen' }).click()
  const refreshed = page.waitForResponse('**/api/v1/operator/board')
  reply.resolve()
  await refreshed
  await desk.getByRole('button', { name: /Erstattung für Studio Nord/ }).waitFor({ state: 'detached' })
  assert.equal(await pane.count(), 0)
  clean()
})

await test('an organization has its own page and takes a gift', async () => {
  await using app = await operator()
  const { page, main, answer, open, clean, now, site, dialog } = app
  const { org, owner } = site.fixture
  const path = '/admin/organizations/~' + org
  await answer('/board', answers.board())
  await answer('/causes', { since: now - answers.day, items: [] })
  const team = answers.organization(now, { id: org, owner: owner.subject, full: true })
  team.limits = [
    { unit: 'cents', period: 'daily', used: 0, maximum: 0 },
    { unit: 'cents', period: 'monthly', used: team.monthCents, maximum: 12000 },
  ]
  team.links[0]!.dailyCents = 2500
  await answer('/organizations/' + org, team)
  await open('/admin/organizations')
  await main.getByRole('link', { name: 'Studio Nord', exact: true }).click()
  await page.waitForURL((url) => url.pathname === path)
  await main.getByRole('heading', { name: 'Studio Nord', level: 2 }).waitFor()
  await main.getByText(/^kontakt@studio-nord\.example, dabei seit \d+\. /).waitFor()
  await main.getByText('davon 10,00 € geschenkt').waitFor()
  const origins = main.getByRole('table', { name: 'Guthaben' })
  const paid = origins.getByRole('row').filter({ hasText: 'Eingezahlt' })
  assert.deepEqual(
    (await paid.getByRole('cell').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()),
    ['Eingezahlt', '74,60 €', '71,40 €'],
  )
  const link = main.getByRole('listitem').filter({ hasText: 'seo.studio-nord.example' })
  await link.getByText('zuletzt vor 6 Min.').waitFor()
  await link.getByText('Tageslimit 25,00 €').waitFor()
  await main.getByRole('listitem').filter({ hasText: 'Heute' }).getByText('von 0,00 €').waitFor()
  await main
    .getByRole('listitem')
    .filter({ hasText: 'In diesem Monat' })
    .getByText('von 120,00 €')
    .waitFor()
  await link.getByText('31,40 €').waitFor()
  await link.getByText('von 100,00 €').waitFor()
  await everywhere(page, 'orgseite-voll')

  await main.getByRole('button', { name: 'Guthaben schenken' }).click()
  await dialog.getByLabel(/^Betrag in Euro/).waitFor()
  await dialog.getByRole('button', { name: '25 €', exact: true }).click()
  await dialog.getByRole('button', { name: 'Kulanz' }).click()
  await dialog.getByText('106,40 €').waitFor()
  await dialog.getByRole('button', { name: 'Schenken · 25,00 €' }).waitFor()
  await windowEverywhere(page, 'orgseite-schenken')
  await accessibility(page)
  // A click beside the window discards nothing that was typed.
  await page.mouse.click(4, 4)
  await dialog.getByText('106,40 €').waitFor()
  await page.keyboard.press('Escape')

  await answer(
    '/organizations/' + org,
    answers.organization(now, { id: org, owner: owner.subject, full: false }),
  )
  await open(path)
  await main.getByText('Keine Installation gekoppelt').waitFor()
  await everywhere(page, 'orgseite-neu')
  // Without a matching book the origin stays open instead of showing a zero.
  const known = answers.organization(now, { id: org, owner: owner.subject, full: true })
  await answer('/organizations/' + org, { ...known, origins: null })
  await open(path)
  await main.getByRole('listitem').filter({ hasText: 'Geschenkt' }).getByText('–').waitFor()
  await answer('/organizations/' + org, undefined)
  await open(path)
  await main.getByText('Die Angaben ließen sich nicht laden', { exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: 'Guthaben schenken' }).count(), 0)
  await everywhere(page, 'orgseite-fehler')
  clean()
})

await test('selling stops at once, opens only on the server, and more money needs a proof', async () => {
  await using app = await operator()
  const { page, main, answer, swap, open, clean, dialog } = app
  let attention = answers.board().attention
  const show = (change: Partial<OperatorBoard['attention']>) => {
    attention = { ...attention, ...change }
    swap('/board', answers.board(attention))
  }
  await answer('/board', answers.board(attention))
  await open('/admin/sales')
  const cloud = main.getByRole('region', { name: 'Cloud', exact: true })
  await cloud.getByText('Offen').first().waitFor()
  await everywhere(page, 'grenzen-laeuft')

  // One supplier of one channel.
  const stopped: unknown[] = []
  await answer('/sales/stop', (route: Route) => {
    const body = route.request().postDataJSON() as { channel: string; supplier: string }
    stopped.push(body)
    show({
      sales: attention.sales.map((item) =>
        item.channel === body.channel && item.supplier === body.supplier
          ? { ...item, open: false }
          : item,
      ),
    })
    return { changed: true }
  })
  await cloud.getByRole('button', { name: 'Cloud, SE Ranking stoppen' }).click()
  await dialog.getByText('sind sofort gesperrt').waitFor()
  await windowEverywhere(page, 'grenzen-stoppen')
  assert.equal(stopped.length, 0, 'nothing stops before the click')
  await dialog.getByRole('button', { name: 'Jetzt stoppen' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(stopped, [{ channel: 'cloud', supplier: 'seranking', confirmed: true }])
  // Opening again shows the command of the server and sends nothing.
  await cloud.getByRole('button', { name: 'Cloud, SE Ranking wieder öffnen' }).click()
  await dialog.getByText(/open-sales --channel cloud --supplier seranking --confirm/).waitFor()
  await windowEverywhere(page, 'grenzen-oeffnen')
  await dialog.getByRole('button', { name: 'Fertig' }).click()

  let all = 0
  await answer('/sales/stop-all', () => {
    all++
    show({ sales: answers.switches(false) })
    return { closed: 5 }
  })
  await main.getByRole('button', { name: 'Alles stoppen' }).click()
  await dialog.getByRole('button', { name: 'Jetzt stoppen' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(all, 1)
  await main.getByText('Alles gestoppt', { exact: true }).waitFor()
  await cloud.getByText('Neue Käufe bei Anbietern sind gesperrt.').waitFor()
  await everywhere(page, 'grenzen-gestoppt')

  // Less money takes one step, more money the password, and the code once the account has one.
  const limits: Record<string, unknown>[] = []
  let refuse = true
  await page.route('**/api/v1/operator/connect/limit', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    limits.push(body)
    if (body.password && refuse) {
      refuse = false
      return route.fulfill({
        status: 403,
        headers: app.release,
        json: problemBody('forbidden', '6f1d8c14-3df5-4c0e-8a35-5b0a0b6a0c12'),
      })
    }
    show({ connectLimitCents: Number(body.cents) })
    await route.fulfill({ headers: app.release, json: { changed: true } })
  })
  const change = main.getByRole('button', { name: 'Grenze ändern' })
  const amount = dialog.getByLabel('Neue Grenze im Monat, in Euro')
  await change.click()
  await amount.waitFor()
  await dialog.getByText('Das ist die heutige Grenze.').waitFor()
  await dialog.getByRole('button', { name: '450 €' }).click()
  await dialog.getByText(/^Gilt sofort\. Danach sind noch 28,70/).waitFor()
  await windowEverywhere(page, 'grenzen-senken')
  await dialog.getByRole('button', { name: 'Senken auf 450 €' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(limits, [{ confirmed: true, cents: 45_000, expectedCents: 50_000 }])

  await page.route('**/api/v1/account/factor', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ headers: app.release, json: { enabled: true, required: false, codesLeft: 8 } })
      : route.fallback(),
  )
  await open('/admin/sales')
  await change.click()
  await amount.fill('750')
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  const raise = dialog.getByRole('button', { name: 'Erhöhen auf 750 €' })
  await dialog.getByLabel('Dein Passwort').fill('nur-fuer-den-test')
  assert.ok(await raise.isDisabled(), 'the code is missing')
  await dialog.getByLabel('Code aus deiner App').fill('123 456')
  await windowEverywhere(page, 'grenzen-erhoehen')
  await accessibility(page)
  await raise.click()
  await dialog.getByText('Passwort oder Code stimmt nicht. Die Grenze ist unverändert.').waitFor()
  await windowEverywhere(page, 'grenzen-falsch')
  await dialog.getByLabel('Code aus deiner App').fill('654321')
  await raise.click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(limits.at(-1), {
    confirmed: true,
    cents: 75_000,
    expectedCents: 45_000,
    password: 'nur-fuer-den-test',
    code: '654321',
  })

  // Nothing to stop on an own server, and no claim while the state is unknown.
  await answer('/board', answers.board({}, 'own'))
  await open('/admin/sales')
  await main.getByText('Hier wird nichts verkauft', { exact: true }).waitFor()
  await everywhere(page, 'grenzen-leer')
  await answer('/board', undefined)
  await open('/admin/sales')
  await main.getByText('Der Stand ließ sich nicht laden', { exact: true }).waitFor()
  for (const channel of ['cloud', 'connect'])
    for (const supplier of ['dataforseo', 'seranking', 'openrouter'])
      await main.getByText(`close-sales --channel ${channel} --supplier ${supplier} --confirm`).waitFor()
  await everywhere(page, 'grenzen-fehler')
  clean()
})

await test('nobody else reaches these pages, also not by address', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { site, page, clean } = app
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/operator')) asked.push(request.url())
  })
  for (const path of [
    '/admin/figures',
    '/admin/runs',
    '/admin/sales',
    '/admin/organizations/~' + site.fixture.org,
  ]) {
    await page.goto(site.origin + path)
    await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  }
  assert.deepEqual(asked, [])
  for (const path of ['board', 'figures', 'causes', 'queue', 'organizations/' + site.fixture.org]) {
    const status = (await page.request.get(site.origin + '/api/v1/operator/' + path)).status()
    assert.ok(status >= 400 && status < 500, path + ' answers ' + status)
  }
  clean()
})
