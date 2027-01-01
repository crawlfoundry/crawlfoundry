import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pictures } from './browser.ts'
import { area, asked, buy, domain, look, question, scene, step } from './content-comparison-area.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

await test('one question leads to a paragraph, a task and a draft', async () => {
  await using t = await product()
  const { page, fake, start, visible } = await area(t)
  await page.goto(start)
  await page.getByRole('heading', { name: 'Was suchen deine Kunden?' }).waitFor()
  assert.equal(asked(fake, 'preview').length, 0, 'an empty field asks for no price')
  assert.ok(await buy(page).isDisabled())
  const field = page.getByRole('textbox', { name: 'Suche oder Frage' })
  const composer = page.locator('.cv-composer')
  const before = (await composer.boundingBox())?.height
  await field.fill(question)
  // Every item, the payer, the maximum and until when it holds stand there before the click.
  await page.getByText(/^Bezahlt aus: .*42,10\s€ verfügbar\./).waitFor()
  const price = page.locator('.cv-price')
  for (const text of ['Antworten von ChatGPT', 'Seiten lesen', 'Höchstens', '0,09\u00a0€'])
    assert.ok((await price.innerText()).includes(text), text)
  const cost = (item: string) =>
    price.getByRole('row').filter({ hasText: item }).locator('td').last().innerText()
  assert.equal(await cost('Seiten lesen'), 'kostenlos')
  assert.equal(await cost('Reserve für längere Antworten'), 'unter 0,01\u00a0€')
  assert.equal((await composer.boundingBox())?.height, before, 'the price takes its own room')
  assert.equal(asked(fake, 'start').length, 0)
  await field.press('Enter')
  await page.waitForTimeout(200)
  assert.equal(asked(fake, 'start').length, 0, 'the return key buys nothing')
  await look(page, 'start')
  fake.delay = 150
  await buy(page).dblclick()
  await page.getByRole('heading', { name: 'Gleich geht es los.' }).waitFor()
  fake.delay = 0
  assert.equal(asked(fake, 'start').length, 1, 'a double click buys once')
  const [consent] = asked(fake, 'start')
  assert.equal(consent?.body.maximumCents, 9)
  assert.match(page.url(), /\/content\/comparisons\/1$/)

  const id = fake.views[0]?.id
  const frame = page.locator('.cv-book')
  const sizes = new Set<number>()
  const size = async () => sizes.add(Math.round((await frame.boundingBox())?.height ?? 0))
  const arrived = (n: number) =>
    fake.views[0]!.parts.map((part, i) => (i < n ? part : { ...part, state: 'waiting' as const }))
  await size()
  fake.change(id, { state: 'asking', parts: arrived(2) })
  await page.getByText('2 von 4 sind da').waitFor()
  await size()
  await look(page, 'laeuft')
  fake.change(id, { state: 'reading', progress: { done: 3, total: 10 }, parts: arrived(4) })
  await page.getByText('3 von 10 Seiten').waitFor()
  await size()
  const made = fake.add({ phrase: question })
  fake.views.pop()
  fake.change(id, { state: 'matching', own: made.own, progress: { done: 10, total: 10 } })
  await page.getByText('/inspektion/', { exact: true }).waitFor()
  await size()
  assert.equal(sizes.size, 1, 'the frame keeps its height: ' + [...sizes].join())
  fake.change(id, { state: 'ready', result: made.result, chargedCents: 7, finishedAt: Date.now() })

  // 1 What people want to know
  await page.getByRole('heading', { name: 'Diese 5 Fragen kommen immer wieder vor.' }).waitFor()
  assert.match(await scene(page).innerText(), /\d von 12 Quellen/)
  assert.match(await scene(page).innerText(), /Eine Seite ließ sich nicht lesen\. Sie zählt nicht mit\./)
  const full = (await frame.boundingBox())?.height
  await look(page, 'schritt1')
  await page.keyboard.press('ArrowRight')
  // 2 Who answers
  await page.getByRole('heading', { name: '1 von 3 KIs nennen dich schon.' }).waitFor()
  assert.match(page.url(), /chapter=2/)
  assert.equal((await frame.boundingBox())?.height, full, 'a step moves nothing')
  await scene(page).getByText('Nennt dich', { exact: true }).waitFor()
  assert.equal(await scene(page).getByText('Ohne dich', { exact: true }).count(), 2)
  await look(page, 'schritt2')
  await scene(page).getByRole('button', { name: 'Was bei dir fehlt' }).click()
  // 3 What is missing. Every passage leads to its source.
  await page
    .getByRole('heading', { name: 'Auf 2 Fragen haben wir bei dir keine Antwort gefunden.' })
    .waitFor()
  assert.equal(await scene(page).getByText('Auf deiner Seite nicht gefunden.').count(), 2)
  for (const quote of await scene(page).locator('q').all())
    assert.match(
      (await quote.locator('xpath=ancestor::a').getAttribute('href')) ?? '',
      /^https:\/\/[a-z-]+\.example\//,
    )
  await page.getByLabel('Vergleichen mit').selectOption({ index: 1 })
  await look(page, 'schritt3')
  // Google, the cited pages and the assistants together can be more than twenty marks in one row.
  const spill = await page.locator('.cv-gaps > ul > li').evaluateAll((rows) =>
    rows.flatMap((row) => {
      const [first] = row.children
      const marks = first?.querySelector('.cv-marks')
      const mark = marks?.lastElementChild
      if (!first || !marks || !mark) return []
      for (let i = 0; i < 14; i++) marks.append(mark.cloneNode())
      const over = marks.getBoundingClientRect().right - first.getBoundingClientRect().right
      for (let i = 0; i < 14; i++) marks.lastElementChild?.remove()
      return [Math.round(over)]
    }),
  )
  assert.ok(
    spill.length > 0 && spill.every((px) => px <= 0),
    'marks stay in their column: ' + spill.join(),
  )
  await step(page, /Was du schreibst/).click()
  // 4 What to write
  await page.getByRole('heading', { name: 'Diese 2 Absätze schließen die Lücken.' }).waitFor()
  await visible('2 Angaben fehlen noch')
  const first = scene(page).getByRole('listitem').first()
  await first.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  await first.getByText('Trag zuerst deine Antwort ein, dann legen wir die Aufgabe an.').waitFor()
  assert.equal(asked(fake, 'task').length, 0)
  await look(page, 'schritt4')
  await page.getByRole('textbox', { name: /Was kostet eine Inspektion/ }).fill('189 Euro')
  await visible('Eine Angabe fehlt noch')
  await first.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  await first
    .getByRole('button', { name: 'Aufgabe öffnen' })
    .or(first.getByRole('link', { name: 'Aufgabe öffnen' }))
    .waitFor()
  const order = fake.asked.map(({ op }) => op).filter((op) => op === 'fill' || op === 'task')
  assert.deepEqual(order, ['fill', 'task'], 'the answer is stored before it is used')
  await scene(page).getByRole('button', { name: 'Alle als Entwurf' }).click()
  const text = page
    .getByRole('textbox', { name: 'Dein Text' })
    .or(page.locator('.cm-left textarea'))
    .first()
  await text.waitFor()
  assert.match(await text.inputValue(), /Eine Inspektion kostet bei uns 189 Euro\./)
  assert.match(await text.inputValue(), /\[Wie lange dauert es\?\]/)
  t.clean()
})

await test('every other outcome says what happened and what to do next', async () => {
  await using t = await product()
  const { page, fake, start } = await area(t)
  const at = (number: number, part = 1) =>
    page.goto(start + '&comparison=' + number + (part > 1 ? '&cvStep=' + part : ''))
  const has = (text: string | RegExp) => page.getByText(text).first().waitFor()
  // No AI answer at Google, one assistant failed and one receipt is missing.
  fake.add(
    { state: 'partial', reason: 'supplier' },
    { answers: { google_ai_overview: 'none', openai: 'failed', gemini: 'unknown' } },
  )
  await page.goto(start)
  await has('Mit Lücken')
  await page
    .getByRole('link', { name: question })
    .or(page.getByRole('button', { name: question }))
    .first()
    .click()
  await has('Nicht alle Antworten sind angekommen.')
  await step(page, /Wer es beantwortet/).click()
  await has('Google zeigt hier keine KI-Antwort. Auch das ist ein Ergebnis.')
  await has('ChatGPT hat nicht geantwortet.')
  await has(
    'Ob Gemini geantwortet hat, ist noch offen. Wir warten auf den Beleg und kaufen nichts doppelt.',
  )
  const again = page.getByRole('button', { name: /^Erneut fragen.*höchstens 0,02/ })
  await again.waitFor()
  await look(page, 'ausfall')
  await again.click()
  await page.getByRole('heading', { name: 'Wir fragen gerade Google und die KIs.' }).waitFor()
  assert.equal(asked(fake, 'retry').length, 1)

  // No page of the website fits. One is chosen in a window and its price stands there.
  const missing = fake.add({}, { own: 'no_match' })
  await at(missing.number, 3)
  await page.getByRole('heading', { name: 'Dazu hast du noch keine passende Seite.' }).waitFor()
  await has('/werkstatt/')
  await has('Nicht gefunden: inspektion, kosten')
  await look(page, 'ohne-seite')
  await step(page, /Deine neue Seite/).click()
  await page.getByRole('button', { name: 'Seite als Entwurf' }).waitFor()
  await look(page, 'neue-seite')
  await step(page, /Warum du fehlst/).click()
  await page.getByRole('button', { name: 'Seite wählen' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Adresse deiner Seite').fill('fremd.example/seite')
  await dialog.getByText(`Das ist keine Seite von ${domain}.`).waitFor()
  await dialog.getByRole('button', { name: '/werkstatt/' }).click()
  await dialog.getByText(/^Bezahlt aus/).waitFor()
  if (pictures) await page.screenshot({ path: '.agent-work/staging/browser/cv-seite-waehlen.png' })
  await dialog.getByRole('button', { name: /^Seite vergleichen/ }).click()
  await page.getByRole('heading', { name: 'Wir vergleichen gerade die Antworten.' }).waitFor()
  assert.equal(asked(fake, 'own')[0]?.body.url, `https://${domain}/werkstatt/`)

  for (const [own, title] of [
    ['no_crawl', 'Wir kennen deine Seiten noch nicht.'],
    ['blocked', 'Deine Seite ließ sich nicht lesen.'],
  ] as const) {
    await at(fake.add({}, { own }).number, 3)
    await page.getByRole('heading', { name: title }).waitFor()
  }
  // Few results and few shared questions are an answer, not a mistake.
  const few = fake.add({ method: 'words' }, { topics: 2, results: 2, unread: 0, method: 'words' })
  await at(few.number)
  await has('Google zeigt hier nur 2 Ergebnisse.')
  await has('Mehr gemeinsame Fragen gab es nicht. Wenige klare Fragen sind völlig in Ordnung.')
  await has(/^Verglichen wurde nach Wörtern/)
  await look(page, 'wenig')
  await at(fake.add({}, { topics: 0, results: 3 }).number)
  await page.getByRole('heading', { name: 'Die Seiten haben hier keine gemeinsame Frage.' }).waitFor()
  // Nothing missing: the page stays as it is.
  const fine = fake.add({}, { own: ['answered', 'answered', 'answered', 'answered', 'answered'] })
  await at(fine.number, 3)
  await page.getByRole('heading', { name: 'Du beantwortest alle Fragen.' }).waitFor()
  await step(page, /Was du jetzt tust/).click()
  await page
    .getByRole('link', { name: 'Frage beobachten' })
    .or(page.getByRole('button', { name: 'Frage beobachten' }))
    .first()
    .waitFor()
  await look(page, 'nichts-fehlt')
  // Stopped with and without anything to show, and failed.
  const running = fake.add({ state: 'reading', finishedAt: null, chargedCents: null }, null)
  await at(running.number)
  await page.getByRole('button', { name: 'Stoppen' }).click()
  await page.getByRole('heading', { name: 'Du hast diesen Vergleich gestoppt' }).waitFor()
  await at(fake.add({ state: 'stopped', reason: 'stopped' }).number)
  await has('Du hast gestoppt. Gezeigt wird, was schon da war.')
  const failed = fake.add({ state: 'failed', reason: 'too_few_pages', chargedCents: 0 }, null)
  await at(failed.number)
  await page.getByRole('heading', { name: 'Dieser Vergleich ist nicht gelungen' }).waitFor()
  await has('Es wurde nichts berechnet.')
  await look(page, 'gescheitert')
  await page.getByRole('button', { name: 'Neu starten' }).click()
  const field = page.getByRole('textbox', { name: 'Suche oder Frage' })
  assert.equal(await field.inputValue(), question, 'the question comes along')
  assert.equal(asked(fake, 'start').length, 0)
  await has('Deine Vergleiche')
  await look(page, 'liste')
  // An unknown one and a deleted one look the same.
  await at(4711)
  await page.getByRole('heading', { name: 'Diesen Vergleich gibt es nicht mehr' }).waitFor()
})

await test('no price, no money and no right are told before the click', async () => {
  await using t = await product()
  const { page, fake, start } = await area(t)
  const field = page.getByRole('textbox', { name: 'Suche oder Frage' })
  const has = (text: string | RegExp) => page.getByText(text).first().waitFor()
  fake.price.state = 'insufficient_funds'
  await page.goto(start)
  await field.fill(question)
  await has('Das Guthaben reicht nicht. Es fehlen 0,07\u00a0€.')
  assert.ok(await buy(page).isDisabled())
  await look(page, 'kein-guthaben')
  fake.price.state = 'limit_reached'
  await field.fill(question + ' Heute')
  await has('Eine Ausgabengrenze ist erreicht.')
  assert.ok(await buy(page).isDisabled())
  // Two accounts cannot pay one comparison, so Google alone is asked.
  fake.price.state = 'ready'
  fake.refuse.set('preview', {
    ...{ status: 400, code: 'invalid_request' },
    more: { fields: [{ path: 'assistants', issue: 'several_payers' }] },
  })
  await field.fill(question + ' Morgen')
  await has('Google-Ergebnisse und KI-Antworten bezahlen hier verschiedene Konten.')
  await has(/^Bezahlt aus/)
  assert.deepEqual(asked(fake, 'preview').at(-1)?.body.assistants, ['google_ai_overview'])
  // The price changed between the look and the click: the new one waits for another click.
  fake.refuse.set('start', { status: 409, code: 'conflict' })
  await buy(page).click()
  await has('Der Preis hat sich geändert. Sieh ihn dir an und klick noch einmal.')
  assert.equal(asked(fake, 'start').length, 1)
  await buy(page).click()
  await page.getByRole('heading', { name: 'Gleich geht es los.' }).waitFor()
  // Everything is stored already: nothing is charged and the button says so.
  fake.change(fake.views[0]?.id, { state: 'failed', reason: 'supplier', chargedCents: 0 })
  fake.price = { state: 'ready', cents: 1, stored: 1 }
  await page.goto(start)
  await field.fill('Was kostet ein Ölwechsel?')
  await has('Schon vorhanden')
  // Somebody who only reads sees the result without anything to click that changes it.
  fake.add()
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch().catch(() => undefined)
    if (!response) return
    const text = await response.text()
    await route.fulfill({ response, body: text.replaceAll('"canStart":true', '"canStart":false') })
  })
  await page.goto(start + '&comparison=2&cvStep=4')
  await page.reload()
  await page.getByRole('heading', { name: 'Diese 2 Absätze schließen die Lücken.' }).waitFor()
  for (const name of ['Aufgabe anlegen', 'Alle als Entwurf', 'Neu abrufen'])
    assert.equal(await page.getByRole('button', { name }).count(), 0, name)
  await look(page, 'nur-lesen')
})

await test('old lab addresses, other areas and English lead here', async () => {
  await using t = await product()
  const { page, fake, start, site, workspaceId } = await area(t)
  fake.add()
  await page.goto(site.origin + '/#/ki/labor?site=' + workspaceId + '&lab=17')
  await page.getByRole('heading', { name: 'Was suchen deine Kunden?' }).waitFor()
  assert.match(page.url(), /\/content\/comparisons$/)
  await page.goto(page.url().replace('/content/comparisons', '/ai/lab/17'))
  await page.getByRole('heading', { name: 'Was suchen deine Kunden?' }).waitFor()
  assert.match(page.url(), /\/content\/comparisons$/)
  await page.goto(start + '&comparison=1')
  await switchLanguage(page, 'EN')
  await page.getByRole('heading', { name: 'These 5 questions come up again and again.' }).waitFor()
  for (const [name, title] of [
    [/Who answers it/, '1 of 3 AI assistants already name you.'],
    [/What is missing on your page/, 'We found no answer to 2 questions on your page.'],
    [/What you write/, 'These 2 paragraphs close the gaps.'],
  ] as const) {
    await step(page, name).click()
    await page.getByRole('heading', { name: title }).waitFor()
  }
  await look(page, 'english')
  await page.getByRole('link', { name: 'All comparisons' }).click()
  await page.getByRole('heading', { name: 'What do your customers search for?' }).waitFor()
  await page.getByRole('button', { name: `Move ${question} to trash` }).click()
  await page.getByRole('heading', { name: 'Your comparisons' }).waitFor({ state: 'detached' })
  assert.equal(fake.views.length, 0)
  t.clean()
})
