// A suggested answer to a review: its price, the way back to the own text, every refusal and
// nothing that moves. The server is played here, tests/db/review-answers.test.ts covers it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import type { Route } from 'playwright'
import { Client } from 'pg'
import { problemBody, type ErrorCode } from '@crawlfoundry/contracts/errors'
import {
  AnswerOffer,
  longestAnswer,
  WriteAnswer,
  WrittenAnswer,
} from '@crawlfoundry/contracts/evaluations'
import { storeBusiness } from '../business-rows.ts'
import { aiServer } from './ai-server.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/review-suggestion/'
const review =
  'Beratung war gut, aber das Hochbeet kam mit einem gebrochenen Brett an. Auf die Mail an […] kam seit fünf Tagen keine Antwort.'
const first =
  'Vielen Dank für die offene Rückmeldung. Schön, dass die Beratung gepasst hat. Das gebrochene Brett und die fehlende Antwort tun uns leid.'
const next =
  'Danke, dass Sie uns davon erzählen. Ein gebrochenes Brett darf nicht ankommen, und eine Mail darf nicht so lange liegen bleiben.'
const own = 'Mein eigener Text.'
const offered: AnswerOffer = {
  ...{ text: null, open: false, missing: null },
  offer: { maximumCents: 2, payer: 'balance', short: false },
}

await test('a suggested answer shows its price first, keeps the own text and moves nothing', async () => {
  await using p = await product()
  const { page, site, dialog, context } = p
  await mkdir(shots, { recursive: true })
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  const base = site.origin + (overview ?? assert.fail()) + '/local/profiles'
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await storeBusiness(pg, site.fixture.a, {
      ...{ name: 'Garten Example', cid: '1001', measured: [[0, 4.3]] },
      facts: { website: 'https://www.garten.example/' },
      reviews: [
        { days: 3, rating: 2, text: review },
        {
          ...{ days: 7, rating: 1 },
          text: 'Vor verschlossener Tür gestanden. Bei Google steht bis 18 Uhr geöffnet, geschlossen war schon um 16 Uhr.',
        },
      ],
    })
  } finally {
    await pg.end()
  }
  const main = page.getByRole('main')
  const field = dialog.getByRole('textbox')
  const row = dialog.locator('.lp-suggest')
  const status = row.getByRole('status')
  const write = row.locator('button').first()
  const undo = dialog.getByRole('button', { name: 'Rückgängig' })
  const parts =
    'dialog[open], dialog[open] textarea, dialog[open] .lp-under, .lp-suggest, .lp-suggest > .btn, dialog[open] .actions'
  // The window stands still, whatever the page behind it scrolled to.
  const frame = () =>
    page.locator(parts).evaluateAll((all) =>
      all.map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return [x, y, width, height].map(Math.round).join(' ')
      }),
    )
  const open = async (text = 'gebrochenen Brett', name = 'Antworten') => {
    await main.locator('.lp-reviews li').filter({ hasText: text }).getByRole('button', { name }).click()
    await field.waitFor()
  }
  const close = async (name = 'Schließen') => {
    await dialog.getByRole('button', { name }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const looks = async (name: string) => {
    for (const mode of ['light', 'dark'] as const) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), mode)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, `${name} ${mode} ${width}`)
        const look = mode === 'dark' ? 'dunkel' : 'hell'
        if (pictures) await page.screenshot({ path: `${shots}${name}-${width}-${look}.png` })
      }
      await accessibility(page)
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await page.setViewportSize({ width: 1440, height: 940 })
  }

  // The real server of this installation has no model yet.
  await page.goto(base)
  await open()
  await row.getByText('Für Vorschläge fehlt der KI-Zugang').waitFor()
  assert.equal(await write.isDisabled(), true)
  await looks('ohne-ki')
  // Writing by hand works all the same.
  await field.fill(own)
  await dialog.getByRole('button', { name: 'Kopieren und bei Google öffnen' }).isEnabled()
  await close()

  // From here on the server is played.
  let view: AnswerOffer = offered
  let result: WrittenAnswer | ErrorCode | 'lost' = { status: 'ready', text: first }
  let gate: Promise<void> | undefined
  const hold = () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    gate = promise
    return () => {
      gate = undefined
      resolve()
    }
  }
  const clicks: WriteAnswer[] = []
  const ai = await aiServer(p)
  const reply = (route: Route, json: unknown, code = 200) =>
    route.fulfill({ status: code, headers: { 'X-Crawl-Release': release }, json })
  await context.route('**/evaluations/reviews/*/answer/quote', (route) => {
    assert.deepEqual(route.request().postDataJSON(), { payWith: 'wallet' })
    return reply(route, AnswerOffer.parse(view))
  })
  await context.route('**/evaluations/reviews/*/answer', async (route) => {
    if (route.request().method() === 'GET') {
      await gate
      return reply(route, AnswerOffer.parse(view))
    }
    clicks.push(WriteAnswer.parse(route.request().postDataJSON()))
    await gate
    const now = result
    if (now === 'lost') return route.abort()
    if (typeof now === 'string') {
      const body = problemBody(now, randomUUID())
      return reply(route, body, body.status)
    }
    if (now.status === 'ready') view = { ...view, text: now.text }
    return reply(route, WrittenAnswer.parse(now))
  })

  // The price and who pays stand there before the first click.
  let release1 = hold()
  await page.reload()
  await open()
  const still = await frame()
  const calm = async (what: string) => assert.deepEqual(await frame(), still, what)
  assert.equal(await write.isDisabled(), true)
  release1()
  await row.getByText(/^Höchstens 0,02\s€, Guthaben von /).waitFor()
  await status.getByText('Nur ein brauchbarer Text wird berechnet.').waitFor()
  assert.equal(await write.innerText(), 'Vorschlag schreiben')
  await calm('price')
  await looks('preis')

  // One click, no second window. A second one during the call does nothing.
  release1 = hold()
  await write.click()
  await status.getByText(/Der Vorschlag entsteht/).waitFor()
  assert.equal(await write.isDisabled(), true)
  await calm('writing')
  await looks('entsteht')
  release1()
  await status.getByText('Lies den Text, bevor du ihn bei Google einfügst.').waitFor()
  assert.equal(await field.inputValue(), first)
  assert.equal(await write.innerText(), 'Neuer Vorschlag')
  assert.deepEqual([clicks.length, clicks[0]?.maximumCents], [1, 2])
  await calm('written')
  await looks('vorschlag')
  // The field was empty before, so there is nothing to go back to.
  assert.equal(await undo.count(), 0)

  // The own text comes back with one click, and the suggestion too, without a payment.
  await field.fill(own)
  result = { status: 'ready', text: next }
  await write.click()
  await undo.waitFor()
  assert.equal(await field.inputValue(), next)
  assert.notEqual(clicks[1]?.request, clicks[0]?.request)
  await calm('undo')
  await looks('rueckgaengig')
  await undo.click()
  assert.equal(await field.inputValue(), own)
  await dialog.getByRole('button', { name: 'Letzten Vorschlag einsetzen' }).click()
  assert.equal(await field.inputValue(), next)
  assert.equal(clicks.length, 2)
  await calm('last')

  // A failure stands in the place of the result, with the reason and what to do.
  const fails = async (outcome: typeof result, text: RegExp, name?: string) => {
    result = outcome
    await write.click()
    await status.getByText(text).waitFor()
    assert.equal(await field.inputValue(), next, 'a failure keeps the text')
    await calm(String(text))
    if (name) await looks(name)
  }
  await fails(
    { status: 'little', free: true },
    /Kein Text passte zu deinen bestätigten Angaben.*Berechnet wurde nichts/,
    'kein-text',
  )
  // Without the word of the server nothing is said about money.
  await fails({ status: 'failed', free: false }, /Die KI hat keinen Text geliefert\. .*einmal\.\s*$/)
  await fails('lost', /Der Server antwortet nicht/)
  // The same purchase again after a lost answer.
  const lost = clicks.at(-1)?.request
  await fails('unavailable', /Der Server antwortet nicht/, 'fehler')
  assert.equal(clicks.at(-1)?.request, lost)
  view = { ...view, offer: { maximumCents: 3, payer: 'balance', short: false } }
  await fails('conflict', /Der Preis hat sich geändert/)
  await row.getByText(/^Höchstens 0,03\s€/).waitFor()
  result = { status: 'ready', text: 'a'.repeat(longestAnswer) }
  await write.click()
  await dialog.getByText('4.096 von 4.096 Zeichen').waitFor()
  assert.equal(clicks.at(-1)?.maximumCents, 3)
  await calm('longest')

  // Another tab writes one. Its text arrives by itself.
  result = { status: 'open' }
  view = { ...view, text: first, open: true }
  await write.click()
  await status.getByText(/Der Vorschlag entsteht/).waitFor()
  await calm('elsewhere')
  view = { ...view, text: next, open: false }
  await status.getByText('Lies den Text, bevor du ihn bei Google einfügst.').waitFor()
  assert.equal(await field.inputValue(), next)

  // Closing the window during the call loses nothing.
  release1 = hold()
  result = { status: 'ready', text: first }
  await write.click()
  await status.getByText(/Der Vorschlag entsteht/).waitFor()
  await close()
  release1()
  await page.waitForResponse((response) => response.url().endsWith('/answer'))
  await open()
  await page.waitForFunction(
    (text) => document.querySelector<HTMLTextAreaElement>('dialog[open] textarea')?.value === text,
    first,
  )
  await undo.waitFor()
  await close()

  // Who cannot get one learns why.
  const missing = async (state: AnswerOffer, title: RegExp, line: RegExp, name?: string) => {
    view = state
    await open('verschlossener Tür')
    await row.getByText(title).waitFor()
    await status.getByText(line).waitFor()
    assert.equal(await write.isDisabled(), true)
    await calm(String(title))
    if (name) await looks(name)
    await close()
  }
  const none = (reason: AnswerOffer['missing']): AnswerOffer => ({
    ...{ text: null, open: false, offer: null, missing: reason },
  })
  await missing(
    none('right'),
    /Vorschläge kosten Geld/,
    /wer diese Website bearbeiten darf/,
    'kein-recht',
  )
  await missing(none('limit'), /Ein Ausgabenlimit ist erreicht/, /wer die Organisation verwaltet/)
  await missing(none('closed'), /gerade nicht möglich/, /Schreib die Antwort selbst/)
  await missing(
    { ...offered, offer: { maximumCents: 2, payer: 'balance', short: true } },
    /^Höchstens 0,02\s€/,
    /Das Guthaben reicht dafür nicht/,
    'guthaben',
  )

  // With an own AI the person sees who writes. Its computer may be off, then the text waits.
  const planned: AnswerOffer = {
    ...offered,
    offer: {
      ...{ maximumCents: 0, payer: 'account', short: false },
      ...{ way: 'claude_computer', planStamp: 'a'.repeat(64) },
    },
  }
  view = planned
  ai.connect('claude_computer')
  await page.reload()
  await open('verschlossener Tür')
  await row.getByText('Über dein Claude-Abo').waitFor()
  await status.getByText('Bereit').waitFor()
  await calm('own AI')
  await looks('claude')
  release1 = hold()
  result = { status: 'failed', free: true }
  ai.fail('interrupted')
  await write.click()
  ai.order()
  await status.getByText('Wartet auf deinen Computer, höchstens 24 Stunden.').waitFor()
  assert.deepEqual([clicks.at(-1)?.way, clicks.at(-1)?.maximumCents], ['claude_computer', 0])
  await calm('in line')
  await looks('claude-wartet')
  await row.getByRole('button', { name: 'Abbrechen' }).click()
  await page.waitForFunction(() => !document.querySelector('.lp-suggest-terms .btn'))
  assert.equal(ai.orders.length, 0)
  ai.fail('cancelled')
  release1()
  await status.getByText('Abgebrochen. Du kannst neu starten.').waitFor()
  // A computer that lost its sign-in writes nothing, and nothing else steps in by itself.
  view = none('closed')
  ai.connect('claude_computer', 'signed_out')
  ai.wallet = true
  await page.reload()
  await open('verschlossener Tür')
  await status.getByText('Bitte neu anmelden').waitFor()
  assert.equal(await write.isDisabled(), true)
  await calm('signed out')
  await looks('claude-anmelden')
  const count = clicks.length
  await row.getByRole('button', { name: 'Beheben' }).click()
  await dialog.getByRole('heading', { name: 'Bitte neu bei Claude anmelden' }).waitFor()
  await looks('claude-fenster')
  await dialog.getByRole('button', { name: 'Schließen' }).click()
  // The balance writes after its own click, and only for the price it shows.
  view = offered
  await row.getByRole('button', { name: 'Mit Guthaben' }).click()
  await row.getByText(/^Höchstens 0,02\s€, Guthaben von /).waitFor()
  assert.equal(clicks.length, count)
  await calm('balance')
  await looks('claude-guthaben')
  result = { status: 'ready', text: first }
  await write.click()
  await status.getByText('Lies den Text, bevor du ihn bei Google einfügst.').waitFor()
  assert.deepEqual([clicks.at(-1)?.payWith, clicks.at(-1)?.maximumCents], ['wallet', 2])
  ai.links.clear()
  ai.wallet = false
  await close()

  // An own installation pays its provider for every attempt, and says so. In English.
  view = { ...offered, offer: { maximumCents: 1, payer: 'account', short: false } }
  await page.goto(site.origin + '/account')
  await switchLanguage(page, 'EN')
  await page.goto(base)
  await open('verschlossener Tür', 'Answer')
  await row.getByText(/^At most €0\.01, own AI access$/).waitFor()
  await status.getByText('The AI provider also charges an attempt without a usable text.').waitFor()
  assert.equal(await write.innerText(), 'Write a suggestion')
  await looks('englisch')
  p.clean()
})
