// The window after a top-up. Real purchases run in top-up.test.ts, here the server's answers are
// invented, because the trial provider never celebrates and cannot fail on request.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { PaymentStatus, PaymentView, StartPayment } from '@crawlfoundry/contracts/payments'
import { samplePolar } from '../../tools/sample-payments.ts'
import { accessibility, verifyLayout, windowEverywhere, windowFits } from './checks.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

type Change = Partial<Record<keyof PaymentStatus, unknown>>
const id = randomUUID()
const posted = (cents: number) => ({ balanceCents: cents, availableCents: cents })
const paid = {
  id,
  provider: 'polar',
  mode: 'live',
  netCents: 1000,
  usable: true,
  state: 'paid',
  seller: 'polar',
  paidCents: 1190,
  creditedCents: 1000,
  bonusCents: 500,
  bonusIncluded: true,
  before: posted(320),
  after: posted(1820),
  refundedGrossCents: 0,
  refundedNetCents: 0,
  reversedBonusCents: 0,
  pendingCents: 0,
  dispute: 'none',
  returnPath: null,
  connectId: null,
  celebrate: false,
}
const unpaid = {
  ...{ paidCents: null, creditedCents: 0, bonusCents: 0, bonusIncluded: false },
  ...{ before: null, after: null },
}

// A page whose server answers as told. It gives the celebration out once, like the real one.
async function setUp() {
  const sample = samplePolar()
  const p = await product(undefined, undefined, undefined, { payments: sample.payments })
  await sample.enable(p.site)
  const { context, page, site } = p
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content'))!
  const headers = { 'X-Crawl-Release': release }
  const fake = {
    change: {} as Change,
    available: 320,
    celebrations: 0,
    refuse: undefined as 'not_found' | 'unavailable' | undefined,
    wait: undefined as Promise<void> | undefined,
    claims: [] as boolean[],
  }
  await context.route('**/payments/*/check', async (route) => {
    const body = route.request().postDataJSON() as { claimCelebration?: boolean }
    await fake.wait
    fake.claims.push(!!body.claimCelebration)
    if (fake.refuse)
      return route.fulfill({
        status: fake.refuse === 'not_found' ? 404 : 503,
        headers,
        json: problemBody(fake.refuse, randomUUID()),
      })
    const celebrate = !!body.claimCelebration && fake.celebrations > 0
    if (celebrate) fake.celebrations--
    const json = PaymentStatus.parse({ ...paid, ...fake.change, celebrate })
    await route.fulfill({ headers, json })
  })
  await context.route('**/organizations/*/header-balance', (route) =>
    route.fulfill({
      headers,
      json: {
        organizationId: site.fixture.org,
        balance: { source: 'wallet', availableCents: fake.available },
      },
    }),
  )
  const funds = site.origin + '/o/studio-nord/funds'
  return { ...p, sample, fake, headers, funds, result: funds + '?payment=' + id }
}
const plain = (text: string) => text.replace(/\s+/g, ' ').trim()
// What a screen reader gets. The counting figures are hidden from it.
const said = async (part: Locator) =>
  plain(
    await part.evaluate((node) => {
      const words: string[] = []
      const walk = (at: Node) => {
        if (at instanceof Element && at.getAttribute('aria-hidden') === 'true') return
        if (at instanceof Text) words.push(at.data)
        at.childNodes.forEach(walk)
      }
      walk(node)
      return words.join(' ')
    }),
  )
const header = (page: Page) => page.locator('header .header-funds strong')
// Every amount the header shows from now on.
async function record(page: Page) {
  await header(page).evaluate((node) => {
    const seen = [node.textContent]
    const widths = [node.parentElement!.getBoundingClientRect().width]
    Object.assign(window, { seen, widths })
    new MutationObserver(() => {
      seen.push(node.textContent)
      widths.push(node.parentElement!.getBoundingClientRect().width)
    }).observe(node, { subtree: true, characterData: true, childList: true })
  })
  return () =>
    page.evaluate(() => {
      const { seen, widths } = window as typeof window & { seen: string[]; widths: number[] }
      return { cents: seen.map((text) => Number(text.replace(/\D/g, ''))), widths }
    })
}

await test('the first look celebrates, the header counts up and the way back keeps its filters', async () => {
  await using p = await setUp()
  const { page, site, fake, dialog, click } = p
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // From the rankings with a filter, by the balance in the header, to the provider and back.
  await page.goto(site.origin + '/#/rankings?site=' + site.fixture.a)
  await page.waitForURL(/\/w\/[^/]+\/rankings/u)
  const rankings = new URL(page.url())
  await page.goto(rankings.origin + rankings.pathname + '?view=keywords')
  await page.locator('header .header-funds').click()
  await page.waitForURL(/\/funds/u)
  await click('Guthaben aufladen')
  await dialog.getByRole('radio', { name: /^10,00/ }).check()
  await dialog.getByRole('button', { name: 'Betrag prüfen' }).click()
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/payments'))
  await dialog.getByRole('button', { name: 'Weiter zu Polar' }).click()
  const order = StartPayment.parse((await sent).postDataJSON())
  assert.equal(order.returnPath, rankings.pathname)
  assert.equal(order.connectId, undefined)

  fake.change = { returnPath: rankings.pathname }
  fake.available = 1820
  fake.celebrations = 1
  const answer = Promise.withResolvers<void>()
  fake.wait = answer.promise
  await page.getByText('Bezahlung nachstellen').click()
  // A slow answer shows the check, nothing is celebrated on the word of the address.
  await dialog.getByText('Deine Zahlung wird geprüft').waitFor()
  assert.equal(await dialog.getByText('Guthaben aufgeladen').count(), 0)
  const waiting = await dialog.boundingBox()
  answer.resolve()
  fake.wait = undefined
  await dialog.locator('.pay-result[data-plays=true]').waitFor()
  for (const moment of process.env.CF_SHOTS ? [1, 2, 3, 4, 5] : []) {
    await page.screenshot({ path: `.agent-work/staging/browser/aufladung-ablauf-${moment}.png` })
    await page.waitForTimeout(250)
  }
  await header(page).filter({ hasText: /^3,20/ }).waitFor()
  await dialog.locator('.pay-result[data-plays=false]').waitFor()
  assert.deepEqual(await dialog.boundingBox(), waiting)
  assert.match(
    await said(dialog.locator('.pay-stage')),
    /10,00 € Guthaben aufgeladen Bezahlt: 11,90 € mit Steuer Dein zweiter Bonus von 5,00 € ist auch schon da\.$/,
  )
  assert.match(
    await said(dialog.locator('.pay-course')),
    /^Vorher Danach verfügbar 3,20 € 18,20 € Aufgeladen 10,00 € Zweiter Bonus 5,00 €$/,
  )
  // Behind the window the header waits, then it counts without moving anything.
  const recorded = await record(page)
  await dialog.getByRole('link', { name: 'Zurück zu den Rankings' }).click()
  await page.waitForURL(rankings.origin + rankings.pathname + '?view=keywords')
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('header .header-funds:not(.counting) strong', { hasText: /^18,20/ }).waitFor()
  const { cents, widths } = await recorded()
  assert.equal(cents[0], 320)
  assert.equal(cents.at(-1), 1820)
  assert.ok(new Set(cents).size > 4, cents.join())
  assert.deepEqual(
    cents,
    cents.toSorted((a, b) => a - b),
  )
  assert.ok(Math.max(...widths) - Math.min(...widths) < 1, widths.join())

  // Loaded again the same address shows the final picture at once.
  fake.claims.length = 0
  await page.goto(p.result)
  await dialog.getByText('Guthaben aufgeladen').waitFor()
  assert.equal(await dialog.locator('[data-plays=true]').count(), 0)
  await header(page)
    .filter({ hasText: /^18,20/ })
    .waitFor()
  assert.deepEqual(fake.claims, [true])
  p.clean()
})

await test('only one of two tabs celebrates, a hidden one waits and reduced motion stands still', async () => {
  await using p = await setUp()
  const { page, context, fake, dialog, result } = p
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  fake.available = 1820
  // Confirmed while nobody looks: the page does not claim the celebration yet.
  fake.celebrations = 1
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (Object.hasOwn(window, 'looking') ? 'visible' : 'hidden'),
    })
  })
  await page.goto(result)
  await dialog.getByText('Guthaben aufgeladen').waitFor()
  assert.deepEqual([fake.claims.at(-1), fake.celebrations], [false, 1])
  await page.evaluate(() => {
    Object.assign(window, { looking: true })
    window.dispatchEvent(new Event('visibilitychange'))
  })
  await dialog.locator('.pay-result[data-plays=true]').waitFor()
  assert.equal(fake.celebrations, 0)

  const second = await context.newPage()
  await second.goto(result)
  await second.getByRole('dialog').getByText('Guthaben aufgeladen').waitFor()
  assert.equal(await second.locator('[data-plays=true]').count(), 0)
  await second.close()

  const calm = await context.newPage()
  await calm.emulateMedia({ reducedMotion: 'reduce' })
  fake.celebrations = 1
  await calm.goto(result)
  const box = calm.getByRole('dialog')
  await box.getByText('Guthaben aufgeladen').waitFor()
  assert.equal(fake.celebrations, 0)
  assert.equal(await calm.locator('[data-plays=true]').count(), 0)
  await header(calm).filter({ hasText: /^3,20/ }).waitFor()
  const recorded = await record(calm)
  await box.getByRole('button', { name: 'Fertig' }).click()
  await header(calm)
    .filter({ hasText: /^18,20/ })
    .waitFor()
  assert.deepEqual(new Set((await recorded()).cents), new Set([320, 1820]))
  assert.equal(calm.url(), p.funds)
  p.clean()
})

await test('every state says what happened and what comes next, in both languages and every size', async (t) => {
  await using p = await setUp()
  const { page, fake, dialog, funds, result } = p
  const stage = dialog.locator('.pay-stage')
  const names = async () =>
    (await dialog.locator('.pay-next').getByRole('button').allInnerTexts()).map((text) => plain(text))
  const again = ['Noch einmal versuchen', 'Schließen']
  const done = ['Fertig', 'Weiter aufladen', 'Rechnung']
  const cases: {
    name: string
    change: Change
    text: RegExp
    buttons: string[]
    course?: RegExp
    query?: string
  }[] = [
    {
      name: 'bonus',
      change: {},
      text: /^10,00 € Guthaben aufgeladen .*zweiter Bonus von 5,00 € ist auch schon da\.$/,
      course: /Zweiter Bonus 5,00 €$/,
      buttons: done,
    },
    {
      name: 'bonus-later',
      change: { bonusIncluded: false, after: posted(1320) },
      text: /zweiter Bonus von 5,00 € kam danach noch dazu\.$/,
      course: /^Vorher Danach verfügbar 3,20 € 13,20 € Aufgeladen 10,00 €$/,
      buttons: done,
    },
    {
      name: 'plain',
      change: { bonusCents: 0, bonusIncluded: false, before: null, after: null },
      text: /^10,00 € Guthaben aufgeladen Bezahlt: 11,90 € mit Steuer Du kannst sofort weitermachen\.$/,
      buttons: done,
    },
    {
      // Starting credit has a daily limit, a purchase lifts it.
      name: 'daily-limit',
      change: {
        before: { balanceCents: 500, availableCents: 200 },
        after: { balanceCents: 2000, availableCents: 2000 },
      },
      text: /^10,00 € Guthaben aufgeladen/,
      course: /^Vorher Guthaben danach 5,00 € 20,00 €/,
      buttons: done,
    },
    {
      name: 'debt',
      change: { bonusCents: 0, bonusIncluded: false, before: posted(0), after: posted(700) },
      text: /^10,00 € Guthaben aufgeladen/,
      course:
        /^Vorher Danach verfügbar 0,00 € 7,00 € .*Damit wurde zuerst ein offener Betrag ausgeglichen\.$/,
      buttons: done,
    },
    {
      name: 'checking',
      change: { ...unpaid, state: 'checking' },
      text: /^10,00 € Deine Zahlung wird geprüft Wir warten auf die Bestätigung von Polar/,
      buttons: ['Schließen'],
    },
    {
      name: 'left',
      query: '&left=1',
      change: { ...unpaid, state: 'checking' },
      text: /^10,00 € Du hast die Bezahlseite verlassen Bisher ist keine Zahlung angekommen\./,
      buttons: again,
    },
    {
      name: 'failed',
      change: { ...unpaid, state: 'failed' },
      text: /^10,00 € Aufladung fehlgeschlagen Polar hat die Zahlung nicht angenommen\. Siehst du eine Abbuchung/,
      buttons: again,
    },
    {
      name: 'failed-free',
      change: { ...unpaid, state: 'failed', notCharged: true },
      text: /Aufladung fehlgeschlagen .* Es wurde nichts abgebucht\.$/,
      buttons: again,
    },
    {
      name: 'cancelled',
      change: { ...unpaid, state: 'cancelled' },
      text: /^10,00 € Zahlung abgebrochen Der Kauf wurde bei Polar abgebrochen\./,
      buttons: again,
    },
    {
      name: 'expired',
      change: { ...unpaid, state: 'expired' },
      text: /^10,00 € Die Bezahlseite ist abgelaufen/,
      buttons: again,
    },
    {
      name: 'review',
      change: { ...unpaid, state: 'review' },
      text: /^Wir prüfen diese Zahlung von Hand/,
      buttons: ['Fertig'],
    },
    {
      name: 'trial',
      change: { ...unpaid, usable: false, mode: 'test' },
      text: /^Testkauf über 10,00 € ist angekommen/,
      buttons: ['Fertig'],
    },
    {
      name: 'refunded',
      change: { refundedGrossCents: 1190, refundedNetCents: 1000, reversedBonusCents: 500 },
      text: /^10,00 € Aufladung erstattet 11,90 € gehen mit Steuer an dich zurück\. Vom zweiten Bonus wurden 5,00 € abgezogen\.$/,
      buttons: ['Fertig'],
    },
    {
      name: 'refunded-part',
      change: { refundedGrossCents: 595, refundedNetCents: 500 },
      text: /^5,00 € Aufladung teilweise erstattet 5,95 €/,
      buttons: ['Fertig'],
    },
    {
      name: 'refund-asked',
      change: { pendingCents: 400 },
      text: /^4,00 € Erstattung angefragt/,
      buttons: ['Fertig'],
    },
    {
      name: 'disputed',
      change: { dispute: 'open' },
      text: /^10,00 € .*Bis die Bank entschieden hat/,
      buttons: ['Fertig'],
    },
    {
      name: 'charged-back',
      change: { dispute: 'lost', reversedBonusCents: 500 },
      text: /^10,00 € Zahlung zurückgebucht/,
      buttons: ['Fertig'],
    },
  ]
  const heights = new Set<number>()
  for (const { name, change, text, buttons, course, query } of cases)
    await t.test(name, async () => {
      fake.change = change
      await page.goto(result + (query ?? ''))
      await stage.locator('.pay-what').waitFor()
      await dialog
        .locator('.pay-next button')
        .nth(buttons.length - 1)
        .waitFor()
      // The first answer replaces the general word for the check.
      for (let left = 40; left && !text.test(await said(stage)); left--) await page.waitForTimeout(50)
      const shown = await said(stage)
      assert.match(shown, text)
      assert.equal(/nichts abgebucht/.test(shown), change.notCharged === true)
      assert.deepEqual(await names(), buttons)
      assert.equal(await dialog.locator('.pay-course').count(), course ? 1 : 0)
      if (course) assert.match(await said(dialog.locator('.pay-course')), course)
      assert.equal(await dialog.locator('.pay-bar').count(), course && name !== 'debt' ? 1 : 0)
      assert.equal(await dialog.locator('[data-plays=true]').count(), 0)
      // Only an extra line below the balances may need more room than the other states.
      heights.add((await dialog.boundingBox())!.height)
      if (!['daily-limit', 'debt'].includes(name)) assert.equal(heights.size, 1)
      else heights.clear()
      await windowEverywhere(page, 'aufladung-' + name)
      await page.setViewportSize({ width: 375, height: 812 })
      await windowFits(page, name + ' 375')
      await page.setViewportSize({ width: 1440, height: 900 })
    })

  await t.test('a purchase of somebody else and a failed reading', async () => {
    fake.refuse = 'not_found'
    await page.goto(result)
    await dialog.getByText('Diese Aufladung ist nicht verfügbar').waitFor()
    fake.refuse = 'unavailable'
    await page.goto(result)
    await stage.locator('.pay-what').filter({ hasNotText: 'wird geprüft' }).waitFor()
    assert.equal(await dialog.getByText(/nichts abgebucht/).count(), 0)
    // It reads again by itself.
    fake.refuse = undefined
    fake.change = {}
    await dialog.getByText('Guthaben aufgeladen').waitFor()
  })

  await t.test('another top-up stays in the same window', async () => {
    await page.goto(result)
    const more = dialog.getByRole('button', { name: 'Weiter aufladen' })
    await more.click()
    await dialog.getByRole('button', { name: 'Betrag prüfen' }).waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 1)
    await windowEverywhere(page, 'aufladung-weiter')
    await dialog.getByRole('button', { name: 'Betrag prüfen' }).click()
    await dialog.getByRole('button', { name: 'Weiter zu Polar' }).waitFor()
    await windowEverywhere(page, 'aufladung-weiter-preis')
    await dialog.getByRole('button', { name: 'Zurück', exact: true }).click()
    await more.waitFor()
    await dialog.getByRole('button', { name: 'Schließen' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(page.url(), funds)
  })

  await t.test('English, wide and narrow', async () => {
    fake.change = {}
    await switchLanguage(page, 'EN')
    await page.goto(result)
    await dialog.getByText('Balance topped up').waitFor()
    assert.deepEqual(await names(), ['Done', 'Top up more', 'Invoice'])
    await accessibility(page)
    await windowEverywhere(page, 'aufladung-en')
    for (const width of [1920, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: width === 1920 ? 1080 : 812 })
      await verifyLayout(page, 'result ' + width)
      await windowFits(page, 'result ' + width)
      if (process.env.CF_SHOTS)
        await page.screenshot({ path: `.agent-work/staging/browser/aufladung-en-${width}.png` })
    }
  })
  p.clean()
})

await test('the chosen amount moves the same balance box, with limits, debt and only a certain bonus', async (t) => {
  await using p = await setUp()
  const { page, context, headers, dialog, click, funds, result } = p
  const share = (balanceCents: number, availableCents = balanceCents) => ({
    balanceCents,
    availableCents,
  })
  let more: Record<string, unknown> = {}
  let mode = 'live'
  await context.route('**/payments/page/1', async (route) => {
    const view = PaymentView.parse(await (await route.fetch()).json())
    const accounts = view.accounts.map((account) => ({ ...account, mode }))
    await route.fulfill({ headers, json: PaymentView.parse({ ...view, accounts, ...more }) })
  })
  const until = Date.now() + 9 * 86_400_000
  const box = dialog.locator('.pay-page .pay-course')
  const choose = (euros: string) => dialog.getByRole('textbox', { name: /Wunschbetrag/ }).fill(euros)
  const shows = async (text: RegExp) => {
    for (let left = 40; left && !text.test(await said(box)); left--) await page.waitForTimeout(50)
    assert.match(await said(box), text)
    assert.equal(await dialog.getByRole('table').count(), 0)
  }
  const openWindow = async () => {
    await page.goto(funds)
    await click('Guthaben aufladen')
  }
  const picture = async (name: string) => {
    await windowEverywhere(page, 'auswahl-' + name)
    const tile = await dialog.locator('.pay-packages label').first().boundingBox()
    assert.ok(tile && tile.height >= 44 && tile.height <= 64, name + ' ' + tile?.height)
  }

  await t.test('plain', async () => {
    more = { availableCents: 320, credit: { sources: { paid: share(320) }, qualifyUntil: null } }
    await openWindow()
    await shows(/^Vorher Danach verfügbar 3,20 € 23,20 € Aufgeladen 20,00 €$/)
    await dialog.getByRole('radio', { name: /^50,00/ }).check()
    await shows(/^Vorher Danach verfügbar 3,20 € 53,20 € Aufgeladen 50,00 €$/)
    await choose('')
    await shows(/^Vorher Danach verfügbar 3,20 € 3,20 € Aufgeladen 0,00 €$/)
    await choose('20')
    await picture('normal')
  })
  await t.test('the daily limit and the bonus', async () => {
    more = {
      availableCents: 500,
      credit: { sources: { paid: share(300), start: share(500, 200) }, qualifyUntil: until },
    }
    await openWindow()
    await shows(
      /^Vorher Guthaben danach 8,00 € 33,00 € Aufgeladen 20,00 € Zweiter Bonus 5,00 € Bisher: Gekauft 3,00 € · Startguthaben 5,00 €, heute verfügbar 2,00 € Weitere 5 € Bonus Dieser Betrag reicht für den Bonus\. /,
    )
    await picture('bonus')
    await choose('9')
    await shows(/^Vorher Guthaben danach 8,00 € 17,00 € Aufgeladen 9,00 € Bisher: /)
    await dialog.getByText(/fehlen dieser Aufladung noch 1,00\s*€/).waitFor()
  })
  await t.test('a debt promises no bonus', async () => {
    more = {
      availableCents: 0,
      debtCents: 700,
      credit: { sources: {}, qualifyUntil: until },
    }
    await openWindow()
    await shows(
      /^Vorher Danach verfügbar 0,00 € 13,00 € Aufgeladen 20,00 € Damit wird zuerst ein offener Betrag von 7,00 € ausgeglichen\. Weitere 5 € Bonus /,
    )
    assert.equal(await dialog.locator('.pay-bar').count(), 0)
    await picture('schuld')
  })
  await t.test('a trial adds nothing', async () => {
    mode = 'test'
    more = { availableCents: 320, credit: { sources: { paid: share(320) }, qualifyUntil: until } }
    await openWindow()
    await shows(
      /^Vorher Danach verfügbar 3,20 € 3,20 € .*gibt aber kein nutzbares Guthaben\. Weitere 5 € Bonus Lade /,
    )
    mode = 'live'
  })
  await t.test('after a top-up in a window of the same height', async () => {
    p.fake.change = {}
    for (const [name, credit] of [
      ['weiter', { sources: { paid: share(1820) }, qualifyUntil: null }],
      ['weiter-bonus', { sources: { paid: share(1320), start: share(500) }, qualifyUntil: until }],
    ] as const) {
      more = { availableCents: 1820, credit }
      await page.goto(result)
      const again = dialog.getByRole('button', { name: 'Weiter aufladen' })
      await again.waitFor()
      const before = await dialog.boundingBox()
      await again.click()
      await shows(/^Vorher Danach verfügbar 18,20 € /)
      assert.deepEqual(await dialog.boundingBox(), before)
      await picture(name)
    }
  })
  p.clean()
})

await test('somebody from a connected installation goes back to it', async () => {
  await using p = await setUp()
  const { page, fake, headers, dialog, click, funds, result } = p
  const link = randomUUID()
  const origin = 'https://seo.studio-nord.example'
  let known: string | null = origin
  await page.route('**/installations/' + link + '/origin', (route) =>
    route.fulfill({ headers, json: { origin: known } }),
  )
  await page.goto(funds + '?connect=' + link)
  await click('Guthaben aufladen')
  await dialog.getByRole('radio', { name: /^10,00/ }).check()
  await dialog.getByRole('button', { name: 'Betrag prüfen' }).click()
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/payments'))
  await dialog.getByRole('button', { name: 'Weiter zu Polar' }).click()
  const order = StartPayment.parse((await sent).postDataJSON())
  assert.deepEqual([order.connectId, order.returnPath], [link, '/admin/connect'])
  await page.getByText('Nachgestellte Bezahlseite').waitFor()

  fake.change = { connectId: link, returnPath: '/admin/connect' }
  await page.goto(result)
  const back = dialog.getByRole('link', { name: 'Zurück zur Installation' })
  assert.equal(await back.getAttribute('href'), origin + '/admin/connect')
  await windowFits(page, 'connect')
  // A link that no longer holds leads nowhere.
  known = null
  await page.goto(result)
  await dialog.getByRole('button', { name: 'Fertig' }).waitFor()
  assert.equal(await back.count(), 0)
  p.clean()
})

await test('the phone shows the amount while it counts', async () => {
  await using p = await setUp()
  const { page, fake, dialog, result } = p
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  fake.available = 1820
  fake.celebrations = 1
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(result)
  await dialog.locator('.pay-result[data-plays=false]').waitFor()
  await dialog.getByText('Guthaben aufgeladen').waitFor()
  const wallet = page.locator('header .header-funds')
  const before = await wallet.boundingBox()
  await dialog.getByRole('button', { name: 'Fertig' }).click()
  await page.locator('header .header-funds.counting strong').waitFor()
  if (process.env.CF_SHOTS) {
    await page.waitForTimeout(700)
    await page.screenshot({ path: '.agent-work/staging/browser/aufladung-kopf-375.png' })
  }
  assert.deepEqual(await wallet.boundingBox(), before)
  await page.locator('header .header-funds.counting').waitFor({ state: 'detached' })
  assert.equal(await header(page).isVisible(), false)
  p.clean()
})
