import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { product } from './product.ts'
import { back } from './shell.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { featureClient, ok } from '../features.ts'

async function printCustomerCopy(page: Page, endpoint: string) {
  const report = page.getByRole('article')
  await page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset.printRequested = 'yes'
    }
  })
  const [response] = await Promise.all([
    page.waitForResponse(endpoint),
    page.getByRole('button', { name: 'Kundenfassung drucken' }).click(),
  ])
  assert.equal(response.status(), 200)
  await page.locator('html[data-print-requested=yes]').waitFor()
  await page.emulateMedia({ media: 'print' })
  const copies: string[] = []
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 940 })
    assert.ok(await report.isVisible())
    assert.equal(await page.getByRole('button').count(), 0)
    const text = (await report.innerText()).trim()
    assert.match(text, /Mehr Seiten gefunden/)
    assert.match(text, /Suchanfragen\s+25\s+32\s+\+7/)
    assert.doesNotMatch(text, /Quellenangabe|Intern|Freigabe|Kundenfassung/)
    assert.equal((await page.locator('body').innerText()).trim(), text)
    copies.push(text)
  }
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => {
    delete document.documentElement.dataset.printRequested
  })
  return copies
}

await test('an authenticated customer sees only a reviewed report and loses it while the page is open', async () => {
  await using p = await product()
  const { site, page, dialog, click, visible, accept, screens } = p
  const { reader, org, a } = site.fixture
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query(
      "UPDATE app.membership SET level='customer' WHERE user_id=$1 AND organization_id=$2",
      [reader.subject, org],
    )
  } finally {
    await db.end()
  }
  const owner = await featureClient(site, 'owner')
  const id = crypto.randomUUID()
  const draft = {
    id,
    title: 'Ergebnisse der Gartensaison',
    maximumCents: 0,
    version: null,
    body: {
      kind: 'report',
      language: 'de',
      layout: 'ledger',
      period: { from: '2026-03-01', to: '2026-03-31' },
      intro: 'Die Saison hat begonnen.',
      sections: [
        {
          heading: 'Sichtbarkeit',
          text: 'Mehr Seiten gefunden.',
          date: '2026-03-31',
          source: 'Interne Quellenangabe',
          metrics: [{ label: 'Suchanfragen', value: '32', previous: '25', change: '+7' }],
        },
      ],
    },
  }
  await ok(await owner.call('documents/save', draft))
  await ok(
    await owner.call('documents/save', { ...draft, id: crypto.randomUUID(), title: 'Interner Entwurf' }),
  )
  const browser = page.context().browser()
  assert.ok(browser)
  const customer = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => customer.close())
  const response = await customer.request.post(site.origin + '/api/v1/login', {
    headers: { origin: site.origin },
    data: { email: 'reader@demo.example', password: site.password },
  })
  assert.equal(response.status(), 200)
  const readerPage = await customer.newPage()
  const errors: string[] = []
  readerPage.on('pageerror', (e) => errors.push(e.message))
  readerPage.on('request', (req) => {
    const url = new URL(req.url())
    if (
      url.origin !== site.origin ||
      url.pathname.includes('/documents/') ||
      url.pathname.includes('/report-release')
    )
      errors.push('Unexpected request')
  })
  readerPage.setDefaultTimeout(20_000)
  const area = readerPage.getByRole('main')
  const report = area.getByRole('article')
  async function check(name: string) {
    for (const width of [1440, 1024, 768, 375]) {
      await readerPage.setViewportSize({ width, height: 900 })
      await verifyLayout(readerPage, name)
      if (width === 1440 || width === 375)
        await readerPage.screenshot({
          path: '.agent-work/staging/browser/' + name + '-' + width + '.png',
          fullPage: true,
        })
    }
    await accessibility(readerPage)
    await readerPage.setViewportSize({ width: 1440, height: 940 })
  }
  await readerPage.goto(site.origin + '/#/org/berichte?org=' + org)
  await area.getByText('Für dich sind noch keine Berichte freigegeben.').waitFor()
  const preview = site.origin + '/api/v1/workspaces/' + a + '/report-release/' + id + '/preview'
  let previews = 0
  page.on('request', (req) => {
    if (req.url() === preview) previews++
  })
  await page.goto(site.origin + '/#/berichte?site=' + a + '&entry=' + id)
  await page.getByRole('button', { name: 'Für Kunden freigeben', exact: true }).waitFor()
  await visible('Mit internen Quellen drucken')
  assert.equal(await page.getByRole('button', { name: 'Kundenfassung ansehen' }).count(), 0)
  await click('Für Kunden freigeben')
  const confirmation = dialog.getByRole('button', { name: 'Diese Version freigeben' })
  assert.ok(await confirmation.isDisabled())
  await dialog.getByText(/Derzeit ist eine Person/).waitFor()
  await screens('report-release-confirmation')
  await dialog.getByRole('checkbox').check()
  await confirmation.click()
  await visible('Für Kunden freigegeben')
  await screens('reports-released')
  assert.equal(previews, 0)
  await click('Kundenfassung ansehen')
  await visible('Kundenfassung drucken')
  assert.ok(previews > 0)
  assert.doesNotMatch(
    await page.getByRole('main').innerText(),
    /Interne Quellenangabe|Mit internen Quellen/,
  )
  await screens('reports-customer-preview')
  const internalCopy = await printCustomerCopy(page, preview)
  await back(page, 'Ergebnisse der Gartensaison')
  await page
    .getByRole('article')
    .getByText(/Interne Quellenangabe/)
    .waitFor()
  await readerPage.goto(readerPage.url())
  const item = area.getByRole('button', { name: draft.title, exact: true })
  await item.waitFor()
  assert.equal(await area.getByText('Interner Entwurf').count(), 0)
  await check('shared-reports')
  await item.click()
  await report.getByText('Mehr Seiten gefunden.').waitFor()
  assert.equal(await report.getAttribute('lang'), 'de')
  const shared = site.origin + '/api/v1/organizations/' + org + '/shared-reports/*'
  assert.deepEqual(await printCustomerCopy(readerPage, shared), internalCopy)
  assert.doesNotMatch(
    await area.innerText(),
    /Interner Entwurf|Interne Quellenangabe|Guthaben|Kosten|€|Bearbeiten|Löschen/,
  )
  assert.ok(!readerPage.url().includes(id) && !readerPage.url().includes(a))
  await check('shared-report-detail')
  await area.getByRole('button', { name: 'Zustimmen', exact: true }).click()
  await area.getByRole('button', { name: 'Zugestimmt', disabled: true }).waitFor()
  await area.getByRole('button', { name: 'Frage stellen' }).click()
  const ask = readerPage.getByRole('dialog')
  const question = '<strong>Wie geht es weiter?</strong>'
  await ask.getByRole('textbox').fill(question)
  await check('shared-report-question')
  await readerPage.route(shared + '/reply', (route) => route.abort(), { times: 1 })
  const sendQuestion = ask.getByRole('button', { name: 'Frage senden' })
  await sendQuestion.click({ trial: true })
  await sendQuestion.press('Enter')
  await ask.getByRole('alert').filter({ hasText: 'Der Server antwortet nicht' }).waitFor()
  assert.equal(await ask.getByRole('textbox').inputValue(), question)
  // A failed background check hides the report but keeps the customer's own draft.
  await readerPage.route(shared, (route) => route.abort(), { times: 1 })
  await area.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  assert.equal(await report.count(), 0)
  assert.equal(await area.getByRole('textbox').inputValue(), question)
  await area.getByRole('button', { name: 'Erneut versuchen' }).click()
  assert.equal(await ask.getByRole('textbox').inputValue(), question)
  await ask.getByRole('button', { name: 'Frage senden' }).click()
  await area.getByRole('button', { name: 'Frage gesendet' }).waitFor()
  await area
    .getByRole('status')
    .filter({ hasText: /Zugestimmt.*1 Frage/ })
    .waitFor()
  await page.getByRole('button', { name: /1 Zustimmung.*1 Frage/ }).click()
  await dialog.getByText(question, { exact: true }).waitFor()
  assert.equal(
    await dialog.locator('strong').getByText('Wie geht es weiter?', { exact: true }).count(),
    0,
  )
  await screens('shared-report-answers')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  // A question sent from another tab does not replace the printable edition.
  await readerPage.route(
    shared,
    async (route) => {
      const current = await route.fetch()
      const copy = (await current.json()) as object
      await route.fulfill({
        response: current,
        json: { ...copy, answer: { approved: true, questions: 2 } },
      })
    },
    { times: 1 },
  )
  assert.deepEqual(await printCustomerCopy(readerPage, shared), internalCopy)
  // What the agency knows stays while a later check fails. Only a first failure asks to load again.
  const replies = site.origin + '/api/v1/workspaces/' + a + '/report-release/answers'
  const known = page.getByRole('button', { name: /1 Zustimmung.*1 Frage/ })
  const lost = page.waitForEvent('requestfailed', (request) => request.url() === replies)
  await page.route(replies, (route) => route.abort(), { times: 1 })
  await lost
  assert.ok(await known.isVisible())
  await page.route(replies, (route) => route.abort(), { times: 1 })
  await page.reload()
  await page.getByRole('button', { name: 'Antworten neu laden' }).click()
  await known.waitFor()
  await click('Freigabe aufheben')
  // Hold the final permission check until the owner has withdrawn access.
  const resume = Promise.withResolvers<void>()
  await readerPage.route(shared, async (route) => {
    await resume.promise
    await route.continue()
  })
  try {
    await Promise.all([
      readerPage.waitForRequest(shared),
      area.getByRole('button', { name: 'Kundenfassung drucken' }).click(),
    ])
    await area.getByRole('button', { name: 'Freigabe wird geprüft …', disabled: true }).waitFor()
    await accept('Zugriff beenden')
    await page.getByRole('button', { name: 'Für Kunden freigeben', exact: true }).waitFor()
  } finally {
    resume.resolve()
  }
  await area
    .getByText(
      /Dieser Bericht ist für dich nicht mehr verfügbar|Für dich sind noch keine Berichte freigegeben/,
    )
    .waitFor({ timeout: 23000 })
  assert.equal(await report.count(), 0)
  assert.equal(await readerPage.locator('html').getAttribute('data-print-requested'), null)
  assert.equal(await area.getByRole('button', { name: 'Kundenfassung drucken' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Kundenfassung ansehen' }).count(), 0)
  assert.ok(!(await area.innerText()).includes(draft.title))
  await readerPage.reload()
  await area.getByText('Für dich sind noch keine Berichte freigegeben.').waitFor()
  assert.deepEqual(errors, [])
  p.clean()
})

// The server answers here for real: a command without a body has to reach it.
await test('a public link is created once and revoked with one click', async () => {
  await using p = await product()
  const { site, page, dialog, click, visible } = p
  const { a } = site.fixture
  const id = crypto.randomUUID()
  await ok(
    await (
      await featureClient(site, 'owner')
    ).call('documents/save', {
      ...{ id, title: 'Ergebnisse der Gartensaison', maximumCents: 0, version: null },
      body: {
        ...{ kind: 'report', language: 'de', layout: 'ledger', intro: 'Die Saison hat begonnen.' },
        period: { from: '2026-03-01', to: '2026-03-31' },
        sections: [
          { heading: 'Sichtbarkeit', text: 'Mehr Seiten.', date: '2026-03-31', source: 'Intern' },
        ],
      },
    }),
  )
  await page.goto(site.origin + '/#/berichte?site=' + a + '&entry=' + id)
  await click('Öffentliche Links')
  await click('Link erzeugen')
  await visible('Kopiere den Link jetzt. Er wird nur einmal angezeigt.')
  const link = (await dialog.locator('code').innerText()).trim()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
  })
  await dialog.getByRole('button', { name: 'Link kopieren', exact: true }).click()
  await dialog.getByText('Bitte von Hand kopieren').waitFor()
  assert.equal((await dialog.locator('code').innerText()).trim(), link)
  await dialog.getByText('Aktiv', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Widerrufen', exact: true }).click()
  await dialog.getByRole('button', { name: 'Widerrufen', exact: true }).waitFor({ state: 'detached' })
  await dialog.getByText('Widerrufen', { exact: true }).waitFor()
  assert.equal(await dialog.locator('code').count(), 0)
  await dialog.getByRole('button', { name: 'Link erzeugen' }).waitFor()
  assert.equal(await dialog.getByRole('alert').count(), 0)
  // Nobody opens it any more.
  const path = new URL(link)
  const opened = await page.request.post(
    site.origin + '/api/v1/public-reports/' + path.pathname.split('/').at(-1),
    { headers: { origin: site.origin }, data: { secret: path.hash.slice(1) } },
  )
  assert.equal(opened.ok(), false)
})
