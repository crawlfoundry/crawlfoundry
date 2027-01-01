// Questions in the bar and on their page: only where they are switched on, never without the price
// a person agreed to, never twice, and with the answer read along until it ends.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatServer, everything, receipt, stamp } from './chat-server.ts'
import { accessibility } from './checks.ts'
import { product } from './product.ts'
import { open } from './ranking-fixture.ts'
import { row } from './ranking-rows.ts'

const minute = 60_000

await test('questions about a website', async (t) => {
  await using p = await product()
  const { page, site, clean } = p
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home =
    (await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')) ?? ''
  const server = await chatServer(p)
  const { asked, talks } = server
  const field = page.getByRole('combobox', { name: 'Suchen oder fragen' })
  const dock = page.getByRole('region', { name: 'Fragen', exact: true })
  const log = dock.getByRole('log')
  const question = dock.getByRole('textbox', { name: 'Deine Frage' })
  const ask = async (text: string) => {
    await question.fill(text)
    await question.press('Enter')
  }
  const text = (value: string) => ({ kind: 'text', text: value }) as const

  await t.test('switched off, even a stored conversation stays away', async () => {
    server.on = false
    await page.evaluate(
      ([key]) => sessionStorage.setItem(key!, '{"kind":"chat"}'),
      ['cf.dock.' + site.fixture.owner.subject],
    )
    await page.goto(site.origin + home)
    await page.locator('main .page-bar').waitFor()
    await page.waitForFunction(() => !document.documentElement.dataset.dock)
    assert.equal(await page.locator('.dock').count(), 0)
    assert.equal(await field.count(), 0)
    // Its page is as unknown as any other address.
    await page.goto(site.origin + home + '/chat')
    await page.getByText('Dieses Ziel ist nicht verfügbar').waitFor()
    await page.evaluate(() => sessionStorage.clear())
    server.on = true
  })

  await t.test('a model without a price answers at once, with its sources', async () => {
    const [head, ...others] = everything(home)
    server.next = { parts: [text('Die Sicht')], state: 'running' }
    server.rest = { parts: [head!, ...others] }
    await page.goto(site.origin + home + '/rankings')
    await field.fill('Wie stehen Rosen da?')
    await field.press('Enter')
    await log.getByRole('heading', { name: 'Wie stehen Rosen da?' }).waitFor()
    await log.getByText('Die Sichtbarkeit steigt auf').waitFor()
    assert.equal(asked.length, 1)
    const [first] = asked
    assert.deepEqual(first?.view, { area: 'rankings', address: home + '/rankings' })
    assert.ok(first && 'stamp' in first && first.stamp === stamp)
    // A figure names the page that shows it. Two queries of one area are one source, and a query
    // the answer never read stays plain text.
    const marks = log.getByRole('link', { name: /^Quelle: / })
    assert.deepEqual(
      await marks.evaluateAll((all) => all.map((mark) => [mark.ariaLabel, mark.getAttribute('href')])),
      [
        ['Quelle: Rankings', home + '/rankings'],
        ['Quelle: Site Audit', home + '/audit'],
      ],
    )
    assert.ok(await log.getByText('(secrets.list)').isVisible())
    const sources = log.getByRole('navigation', { name: 'Quellen' })
    assert.deepEqual(await sources.getByRole('link').allInnerTexts(), ['1\nRankings', '2\nSite Audit'])
    // Few forms, no links to other websites, and only pages of this one open.
    assert.equal(await log.locator('strong').first().innerText(), '25,0')
    assert.equal(await log.locator('a:not([href^="/o/"])').count(), 0)
    assert.equal(await log.getByRole('link', { name: 'Site Audit öffnen' }).count(), 1)
    assert.equal(await log.getByRole('link', { name: /öffnen$/ }).count(), 2)
    // The display draws the figures the person may read now.
    await log.locator('iframe[title="Anzeige im Chat"][height]').waitFor()
    assert.equal(await dock.getByText('Schreibt …').count(), 0)
    await accessibility(page)
    // The bar and the answer stay when the page behind changes.
    await log.getByRole('link', { name: 'Site Audit öffnen' }).click()
    await page.waitForURL(/\/audit$/)
    assert.ok(await log.getByText('Die Sichtbarkeit steigt auf').isVisible())
    await page.reload()
    await log.getByText('Die Sichtbarkeit steigt auf').waitFor()
    assert.equal(asked.length, 1)
  })

  await t.test('reopening refreshes figures and keeps the draft and context choice', async () => {
    const frame = log.locator('iframe[title="Anzeige im Chat"][height]')
    await frame.waitFor()
    const include = dock.getByRole('checkbox', { name: /Ansicht .* mitgeben/ })
    await include.uncheck()
    await question.fill('Entwurf')
    await dock.getByRole('button', { name: 'Unterhaltungen' }).click()
    await frame.waitFor({ state: 'detached' })
    let reads = 0
    await page.route('**/figures', (route) => {
      reads++
      return route.fallback()
    })
    await page.locator('.dock').getByRole('button', { name: 'Unterhaltungen', exact: true }).click()
    await frame.waitFor()
    assert.equal(reads, 1)
    assert.equal(await question.inputValue(), 'Entwurf')
    assert.equal(await include.isChecked(), false)
    await question.fill('')
    await page.unroute('**/figures')
  })

  await t.test('a tab that comes back keeps the transcript, unless the server refuses it', async () => {
    const access = '**/settings/chat'
    const back = async () => {
      const checked = page.waitForRequest(access)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
      await (await checked).response()
    }
    await log.evaluate((node) => node.setAttribute('data-kept', ''))
    // A lost connection closes nothing.
    await page.route(access, (route) => route.abort(), { times: 1 })
    await back()
    await back()
    assert.equal(await page.locator('[data-kept]').getByText('Die Sichtbarkeit steigt auf').count(), 1)
    const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
    await page.route(access, (route) =>
      route.fulfill({
        status: 403,
        headers: { 'X-Crawl-Release': release },
        json: { error: 'forbidden', requestId: crypto.randomUUID() },
      }),
    )
    await back()
    await page.getByText('Die Sichtbarkeit steigt auf').waitFor({ state: 'detached' })
    await page.unroute(access)
    await back()
    await log.getByText('Die Sichtbarkeit steigt auf').waitFor()
    assert.equal(asked.length, 1)
  })

  await t.test('a person creates the suggested task, once', async () => {
    const card = log.getByRole('region', { name: 'Vorschlag für eine Aufgabe' })
    await card.getByRole('button', { name: 'Aufgabe anlegen' }).click()
    const made = card.getByRole('link', { name: 'Aufgabe ansehen' })
    await made.waitFor()
    await page.reload()
    await made.click()
    await page.waitForURL(/\/actions\//)
    await page.locator('main').getByText('Titel kürzen').first().waitFor()
  })

  await t.test('thumbs say why, in their own place', async () => {
    await log.getByRole('button', { name: 'Nicht hilfreich' }).click()
    await log.getByRole('combobox', { name: 'Grund wählen' }).selectOption('Zahl stimmt nicht')
    await page.waitForFunction(() => !document.querySelector('.chat-verdict select:disabled'))
    await log.getByRole('button', { name: 'Hilfreich', exact: true }).click()
    await log.getByRole('combobox', { name: 'Grund wählen' }).waitFor({ state: 'detached' })
    // The answer to the click leaves its button again.
    await page.waitForFunction(() => !document.querySelector('.chat-verdict [data-answer]'))
    assert.deepEqual(server.votes, [
      { feedback: 'down', feedbackReason: null },
      { feedback: 'down', feedbackReason: 'wrong_figure' },
      { feedback: 'up', feedbackReason: null },
    ])
  })

  await t.test('the own account is asked for every question', async () => {
    server.payer = 'direct'
    server.next = { parts: [text('Drei Seiten.')] }
    await dock.getByRole('checkbox', { name: 'Ansicht „Action Center“ mitgeben' }).uncheck()
    await ask('Welche Seiten fehlen?')
    const pay = dock.getByRole('button', { name: 'Für höchstens 1,00 € fragen' })
    await pay.waitFor()
    const card = dock.getByRole('region', { name: 'Preis dieser Frage' })
    const facts = (await card.innerText()).replace(/\s+/g, ' ')
    assert.doesNotMatch(facts, /USD/)
    await card.locator('[aria-description*="1 USD = 0,9 EUR"]').first().waitFor()
    for (const fact of [
      'maker/model',
      'Eingabe je 1 Mio. Tokens ab 100.000 Tokens 3,60 €',
      'Antwort je 1 Mio. Tokens',
      '9,00 €',
      'Gebühr 0,00 €',
      'Kostenlos wiederverwendet 0,00 €',
      'Höchstens, je Frage bis 8 Schritte 1,00 €',
      'Eigener Anbieterzugang',
      '18,70 €',
      '90 Tage gespeichert',
      'Der Betreiber des Modells speichert nichts.',
    ])
      assert.ok(facts.includes(fact), `${fact} in ${facts}`)
    await accessibility(page)
    // The keyboard is at the price, so a second Enter pays nothing.
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Preis dieser Frage')
    await page.keyboard.press('Enter')
    assert.equal(asked.length, 1)
    // The clock moved before the timer could repaint the button.
    const renewal = page.waitForRequest((request) => request.url().endsWith('/quote'))
    await pay.evaluate((button: HTMLButtonElement) => {
      const clock = Date.now
      try {
        Date.now = () => clock() + 700_000
        button.click()
      } finally {
        Date.now = clock
      }
    })
    await renewal
    await pay.waitFor()
    assert.equal(asked.length, 1)
    await dock.getByRole('button', { name: 'Zurück' }).click()
    assert.ok(await question.evaluate((node) => node === document.activeElement))
    assert.equal(await question.inputValue(), 'Welche Seiten fehlen?')
    await question.press('Enter')
    await pay.click()
    await log.getByText('Drei Seiten.').waitFor()
    assert.equal(asked.length, 2)
    assert.equal(asked[1]?.view, null)
    assert.equal(asked[1]?.priceReceipt, receipt)
    assert.ok(!('wallet' in asked[1]))
    // The decision takes the place of the field, and the price is read from its top.
    const foot = () =>
      dock.locator('.chat-ask').evaluate((node) => Math.round(node.getBoundingClientRect().top))
    const line = await foot()
    await ask('Und wie viele?')
    await pay.waitFor()
    assert.equal(await foot(), line)
    const [bar, top] = await Promise.all([dock.locator('.dock-body'), card].map((x) => x.boundingBox()))
    assert.ok(bar && top && top.y >= bar.y)
    await dock.getByRole('button', { name: 'Zurück' }).click()
    await question.fill('')
  })

  await t.test('from the balance one consent covers the conversation', async () => {
    server.payer = 'wallet'
    server.next = { parts: [text('Vier.')] }
    await dock.getByRole('button', { name: 'Neue Unterhaltung' }).click()
    assert.equal(await log.getByRole('heading').count(), 0)
    await ask('Wie viele Seiten fehlen?')
    const card = dock.getByRole('region', { name: 'Preis dieser Unterhaltung' })
    await card.getByText('Guthaben von Studio Nord').waitFor()
    // Leaving the price leaves no empty conversation behind.
    const before = talks.size
    await dock.getByRole('button', { name: 'Zurück' }).click()
    await page.waitForFunction(() => !document.querySelector('.chat-card'))
    await question.press('Enter')
    await dock.getByRole('button', { name: 'Für höchstens 1,00 € fragen' }).click()
    await log.getByText('Vier.').waitFor()
    assert.equal(talks.size, before)
    const first = asked.at(-1)!
    assert.deepEqual('wallet' in first && first.wallet, { approved: true, maximumCents: 100 })
    server.next = { parts: [text('Fünf.')] }
    await ask('Und gestern?')
    await log.getByText('Fünf.').waitFor()
    assert.ok(!('wallet' in asked.at(-1)!))
    assert.equal(asked.length, 4)
  })

  await t.test('after a rest the next question begins another conversation', async () => {
    const [talk] = [...talks.values()].slice(-1)
    assert.ok(talk)
    talk.chat.lastAt = Date.now() - 31 * minute
    for (const turn of talk.turns) turn.finishedAt = talk.chat.lastAt
    await page.reload()
    await log.getByText('Fünf.').waitFor()
    const { length } = asked
    const { size } = talks
    server.refusal = 'limit_reached'
    await ask('Noch eine?')
    await dock.getByText('Die Grenze für Fragen ist erreicht').waitFor()
    assert.equal(talks.size, size + 1)
    server.refusal = undefined
    await dock.getByRole('button', { name: 'Neu fragen' }).click()
    await dock.getByRole('button', { name: 'Für höchstens 1,00 € fragen' }).click()
    await log.getByText('Fünf.').waitFor()
    assert.equal(asked.length, length + 1)
  })

  await t.test('a lost receipt never asks twice', async () => {
    server.payer = null
    server.lost = 'receipt'
    server.next = { parts: [text('Sechs.')] }
    const { length } = asked
    await ask('Und die Titel?')
    await log.getByText('Sechs.').waitFor()
    assert.equal(asked.length, length + 1)
    server.lost = 'question'
    await ask('Und die Bilder?')
    await dock.getByRole('alert').waitFor()
    assert.equal(asked.length, length + 1)
    server.lost = undefined
    server.next = { parts: [text('Sieben.')] }
    await dock.getByRole('alert').getByRole('button').click()
    await log.getByText('Sieben.').waitFor()
    assert.equal(asked.length, length + 2)
  })

  await t.test('a failed answer says why, what helps and its reference', async () => {
    server.next = { parts: [], reason: 'interrupted' }
    await ask('Und die Links?')
    const alert = log.getByRole('alert')
    await alert.getByText('Die Antwort wurde unterbrochen').waitFor()
    assert.match(await alert.innerText(), /Kennung 00000000/)
    // Nobody claims that it was free, because the server did not say so.
    assert.doesNotMatch(await alert.innerText(), /berechnet/)
    await question.fill('Und die Ladezeit?')
    server.next = { parts: [text('Acht.')] }
    await alert.getByRole('button', { name: 'Neu fragen' }).click()
    await log.getByText('Acht.').waitFor()
    assert.equal(await question.inputValue(), 'Und die Ladezeit?')
  })

  await t.test('a question never slips into the next turn after another tab sent one', async () => {
    const talk = [...talks.values()].at(-1)!
    const last = talk.turns.at(-1)!
    talk.turns.push({
      ...last,
      id: '00000000-0000-4000-8000-000000000033',
      number: last.number + 1,
      question: 'Frage im zweiten Tab',
    })
    const count = asked.length
    await ask('Frage im ersten Tab')
    await log.getByText('Frage im zweiten Tab').waitFor()
    assert.equal(asked.length, count)
    await page.reload()
    await log.getByText('Frage im zweiten Tab').waitFor()
  })

  await t.test('an answer can be stopped', async () => {
    server.next = { parts: [], state: 'running' }
    await ask('Eine lange Frage?')
    await log.getByText('Liest deine Daten …').waitFor()
    await log.and(page.locator('[aria-busy="false"]')).waitFor()
    assert.equal(await log.getAttribute('aria-live'), 'polite')
    await dock.getByRole('button', { name: 'Stoppen' }).click()
    await log.getByText('Gestoppt').waitFor()
  })

  await t.test('the own conversations open, leave and move to a page', async () => {
    const old = Date.now() - 20 * 24 * 60 * minute
    server.add('Alte Frage', 'audit', old, [['Alte Frage', { parts: [text('Alte Antwort.')] }]])
    await dock.getByRole('button', { name: 'Neue Unterhaltung' }).click()
    // Two depths are a choice only before the first question.
    assert.ok(await dock.getByRole('button', { name: 'Gründlich' }).isVisible())
    await page.reload()
    await dock.getByRole('button', { name: 'Unterhaltungen' }).click()
    const past = page.getByRole('region', { name: 'Unterhaltungen', exact: true })
    await past.getByRole('region', { name: 'Heute' }).waitFor()
    const row = past.getByRole('region', { name: 'Älter' }).getByRole('listitem')
    assert.match(await row.innerText(), /Alte Frage\s+Site Audit, /)
    await accessibility(page)
    await row
      .getByRole('button', { name: /Alte Frage/ })
      .first()
      .click()
    await log.getByText('Alte Antwort.').waitFor()
    // Its own page has an address, and the bar waits until somebody comes back.
    await dock.getByRole('button', { name: 'Als Seite öffnen' }).click()
    await page.waitForURL(/\/chat\/~/)
    assert.equal(await page.locator('.dock').count(), 0)
    const main = page.locator('main')
    await main.getByText('Alte Antwort.').waitFor()
    await page.reload()
    await main.getByText('Alte Antwort.').waitFor()
    await accessibility(page)
    server.next = { parts: [text('Neue Antwort.')] }
    await main.getByRole('textbox', { name: 'Deine Frage' }).fill('Und heute?')
    await page.keyboard.press('Enter')
    await main.getByText('Neue Antwort.').waitFor()
    const quoted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const price = '**/chats/*/quote'
    await page.route(price, async (route) => {
      quoted.resolve()
      await release.promise
      await route.fallback()
    })
    const count = asked.length
    const input = main.getByRole('textbox', { name: 'Deine Frage' })
    await input.fill('Späte Frage?')
    await input.press('Enter')
    await quoted.promise
    const list = main.locator('.chat-past')
    await list.getByRole('button', { name: /^Wie stehen Rosen/ }).click()
    await main.getByText('Die Sichtbarkeit steigt auf').waitFor()
    const received = page.waitForResponse((response) => response.url().endsWith('/quote'))
    release.resolve()
    await received
    await page.unroute(price)
    await input.fill('Andere Frage')
    const deleting = Promise.withResolvers<void>()
    const proceed = Promise.withResolvers<void>()
    await page.route('**/chats/*/delete', async (route) => {
      deleting.resolve()
      await proceed.promise
      await route.fallback()
    })
    await list.getByRole('button', { name: '„Wie stehen Rosen da?“ löschen' }).click()
    await list.getByRole('button', { name: '„Wie stehen Rosen da?“ endgültig löschen' }).click()
    await deleting.promise
    await list.getByRole('button', { name: /^Alte Frage/ }).click()
    await main.getByText('Neue Antwort.').waitFor()
    proceed.resolve()
    await list.getByText('Wie stehen Rosen da?').waitFor({ state: 'detached' })
    await page.unroute('**/chats/*/delete')
    assert.ok(await main.getByText('Neue Antwort.').isVisible())
    // The question that was not sent waits in its own conversation, the other one went with its own.
    assert.equal(await input.inputValue(), 'Späte Frage?')
    assert.equal(asked.length, count)
    await main.getByRole('button', { name: 'In die Leiste' }).click()
    await page.waitForURL(/\/w\/[^/]+$/)
    await log.getByText('Neue Antwort.').waitFor()
    // Deleting asks in the button itself and closes the open conversation with it.
    const { size } = talks
    await dock.getByRole('button', { name: 'Unterhaltungen' }).click()
    await past.getByRole('button', { name: '„Alte Frage“ löschen' }).click()
    assert.equal(talks.size, size)
    await past.getByRole('button', { name: '„Alte Frage“ endgültig löschen' }).click()
    await past.getByText('Alte Frage').waitFor({ state: 'detached' })
    assert.equal(talks.size, size - 1)
    await dock.or(past).getByRole('button', { name: 'Unterhaltungen' }).click()
    assert.equal(await log.getByRole('heading').count(), 0)
  })
  await t.test('a withdrawn conversation leaves no answer or active stop button', async () => {
    const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
    await page.route('**/stream?*', (route) =>
      route.fulfill({
        headers: { 'X-Crawl-Release': release, 'Content-Type': 'text/event-stream' },
        body: 'data: {"type":"revoked","reason":"forbidden"}\n\n',
      }),
    )
    server.next = { parts: [text('Private Teilantwort')], state: 'running' }
    await ask('Neue Frage?')
    await dock.getByText('Du kannst hier nicht fragen').waitFor()
    assert.equal(await log.getByText('Private Teilantwort').count(), 0)
    assert.equal(await dock.getByRole('button', { name: 'Stoppen' }).count(), 0)
  })
  clean()
})

async function chatPage(p: Awaited<ReturnType<typeof product>>) {
  const { page, site } = p
  const server = await chatServer(p)
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(home)
  await page.goto(site.origin + home + '/chat')
  const main = page.getByRole('main')
  const field = main.getByRole('textbox', { name: 'Deine Frage' })
  const ask = async () => {
    await field.fill('Wie stehen die Rosen?')
    await field.press('Enter')
  }
  return { server, main, field, ask, log: main.getByRole('log') }
}

for (const outcome of ['network failure', 'access withdrawal'] as const) {
  await test(`returning to the chat page after ${outcome}`, async () => {
    await using p = await product()
    const { page } = p
    const { server, main, field, ask, log } = await chatPage(p)
    await ask()
    const answer = log.getByText('Rosen stehen gut da.')
    await answer.waitFor()
    await field.fill('Und gestern?')
    const access = '**/settings/chat'
    const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
    await page.route(access, (route) =>
      outcome === 'network failure'
        ? route.abort('connectionreset')
        : route.fulfill({
            status: 403,
            headers: { 'X-Crawl-Release': release },
            json: { error: 'forbidden', requestId: crypto.randomUUID() },
          }),
    )
    const check = page.waitForRequest(access)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
      Reflect.deleteProperty(document, 'visibilityState')
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    })
    const response = await (await check).response()
    if (outcome === 'network failure') {
      assert.equal(response, null)
      await field.press('End')
      await field.press('Backspace')
      assert.equal(await field.inputValue(), 'Und gestern')
      assert.ok(await answer.isVisible())
    } else {
      assert.equal(response?.status(), 403)
      await main.getByText('Dieses Ziel ist nicht verfügbar').waitFor()
      assert.equal(await log.count(), 0)
      assert.equal(await field.count(), 0)
    }
    assert.equal(server.asked.length, 1)
    p.clean()
  })
}

await test('the live log exposes a partial answer before the stream ends', async () => {
  await using p = await product()
  const { server, ask, log } = await chatPage(p)
  server.next = { parts: [{ kind: 'text', text: 'Vier Seiten' }], state: 'running' }
  server.rest = { parts: [{ kind: 'text', text: 'Vier Seiten haben keinen Titel.' }] }
  const finish = Promise.withResolvers<void>()
  await p.page.route('**/stream?*', async (route) => {
    await finish.promise
    await route.fallback()
  })
  try {
    await ask()
    const live = log.and(p.page.locator('[aria-busy="false"]'))
    await live.getByText('Vier Seiten', { exact: true }).waitFor()
    assert.equal(await log.getAttribute('aria-live'), 'polite')
    assert.match(await log.ariaSnapshot(), /Vier Seiten/)
  } finally {
    finish.resolve()
  }
  await log.getByText('Vier Seiten haben keinen Titel.').waitFor()
  const snapshot = await log.ariaSnapshot()
  assert.match(snapshot, /Vier Seiten haben keinen Titel\./)
  assert.equal(snapshot.match(/Vier Seiten/g)?.length, 1)
  p.clean()
})

await test('a suggested purchase leads to the window with its price and buys nothing itself', async () => {
  const { p, terms, base } = await open()
  await using session = p
  const { page, site, clean } = session
  const server = await chatServer(session)
  const targets = [{ id: row(1, 'desktop').id, version: 1 }]
  const selection = { kind: 'tracking', depth: 100, fresh: true, targets }
  const { chat } = server.add('Miss neu', 'rankings', Date.now(), [
    ['Miss das neu', { parts: [{ kind: 'offer', product: 'keywords', selection }] }],
    ['Und alles?', { parts: [{ kind: 'offer', product: 'data', selection: { ids: 'all' } }] }],
  ])
  await page.evaluate(
    ([person, website, id]) => {
      sessionStorage.setItem('cf.dock.' + person, '{"kind":"chat"}')
      sessionStorage.setItem(`cf.chat.${person}.${website}`, id!)
    },
    [site.fixture.owner.subject, site.fixture.a, chat.id],
  )
  await page.goto(base)
  const log = page.getByRole('region', { name: 'Fragen', exact: true }).getByRole('log')
  await log.getByText('1 Keyword', { exact: true }).waitFor()
  // A selection no window takes stays without a button.
  await log.getByText('Vorschlag für einen Abruf').waitFor()
  await log.getByRole('button', { name: 'Preis ansehen' }).click()
  const dialog = page.getByRole('dialog', { name: 'Rankings messen' })
  await dialog.getByRole('button', { name: /^Für höchstens 0,03 € messen$/ }).waitFor()
  assert.equal(terms.fake.confirmed.length, 0)
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(terms.fake.confirmed.length, 0)
  clean()
})
