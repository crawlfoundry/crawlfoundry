// The purchase dialogs of keyword research and what follows a purchase: known
// competitors inside the dialog, the search terms a purchase uses and leaves out,
// progress that survives a reload, and the end with its reason and its cost.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { discovery } from './keyword-discovery-fixture.ts'

const shots = process.env.CF_SHOTS
const looks = [
  ['desktop-light', 1440, 900, false],
  ['desktop-dark', 1440, 900, true],
  ['375-light', 375, 667, false],
  ['375-dark', 375, 667, true],
] as const
async function everywhere(page: Page, name: string, check?: () => Promise<void>) {
  for (const [look, width, height, dark] of looks) {
    await page.setViewportSize({ width, height })
    await page.evaluate((d) => {
      document.documentElement.dataset.theme = d ? 'dark' : 'light'
    }, dark)
    await verifyLayout(page, name + ' ' + look)
    await check?.()
    if (shots) await page.screenshot({ path: shots + '/' + name + '-' + look + '.png' })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light'
  })
}
// One scroll area at most, and the price button inside the window without scrolling.
async function oneScroll(dialog: Locator) {
  const state = await dialog.evaluate((element) => {
    const scrolls = [element, ...element.querySelectorAll('*')].filter(
      (e) => e.scrollHeight - e.clientHeight > 1 && /auto|scroll/.test(getComputedStyle(e).overflowY),
    )
    const box = element.querySelector('.actions')!.getBoundingClientRect()
    return { scrolls: scrolls.length, bottom: box.bottom, height: innerHeight }
  })
  assert.ok(state.scrolls <= 1, 'nested scroll areas: ' + String(state.scrolls))
  assert.ok(state.bottom <= state.height, 'the buttons are out of sight')
}

await test('purchase dialogs name what they cover and purchases report back until they end', async () => {
  await using p = await product()
  const { page, context, site, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = discovery(site.fixture.a, release)
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', fake.handle)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  await page.goto(site.origin + overview + '/keywords/r/7?results=keywords')
  const main = page.getByRole('main')
  const table = main.locator('.kd-table table').first()
  await table.locator('tbody tr').nth(49).waitFor()
  const card = (name: string) => main.locator('button.kd-card').filter({ hasText: name })
  const closed = async (entered = false) => {
    await page.keyboard.press('Escape')
    if (entered) await dialog.getByRole('button', { name: 'Verwerfen' }).click()
    await dialog.first().waitFor({ state: 'detached' })
  }

  // Competitor: the list stands right below the field, in the flow of the dialog.
  await card('Wettbewerber').click()
  const field = dialog.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  const rivals = dialog.getByRole('radio')
  await rivals.nth(4).waitFor()
  assert.equal(await rivals.count(), 5)
  const gap = async () => {
    const [input, list] = await Promise.all([
      field.boundingBox(),
      dialog.getByRole('group', { name: 'Bekannte Wettbewerber' }).boundingBox(),
    ])
    assert.ok(input && list)
    assert.ok(list.y - input.y - input.height < 32, 'a hole below the field')
    assert.ok(input.height < 60)
  }
  await everywhere(page, 'competitor-empty', async () => {
    await gap()
    await oneScroll(dialog)
  })
  const next = dialog.getByRole('button', { name: 'Weiter' })
  const back = dialog.getByRole('button', { name: 'Zurück' })
  assert.equal(await next.isDisabled(), true)
  await dialog.getByRole('button', { name: 'Nächste Seite' }).click()
  assert.equal(await rivals.count(), 3)
  await field.fill('velo')
  assert.equal(await rivals.count(), 1)
  await rivals.first().check()
  assert.equal(await field.inputValue(), 'velo-leasing.example')
  // A choice keeps the other competitors in sight.
  assert.ok((await rivals.count()) >= 3)
  await next.click()
  await dialog.getByRole('button', { name: /Für 1,50\s€ laden/ }).waitFor()
  await everywhere(page, 'competitor-chosen', async () => {
    await oneScroll(dialog)
    // No squeezed column: a domain stands in one line at every width.
    const heights = await dialog
      .locator('.choice-rows strong')
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height))
    assert.ok(Math.max(...heights) < 30, 'a domain breaks into lines ' + String(heights))
  })
  await accessibility(page)
  await back.click()
  await field.fill('neu.example')
  assert.equal(await rivals.count(), 0)
  await next.click()
  await dialog.getByText(/Keywords von neu\.example/).waitFor()
  await closed(true)

  // AI searches: one question per keyword, the usual cost beside the maximum.
  await card('KI-Suchanfragen').click()
  await next.click()
  await dialog.getByText('Eine Frage an 2 Modelle').waitFor()
  const price = dialog.locator('.kd-price')
  assert.match(await price.innerText(), /Höchstens\s+0,12\s€\s+meist etwa 0,02\s€/)
  await back.click()
  await dialog
    .getByRole('radio', { name: '3 Fragen je Keyword' })
    .or(dialog.getByRole('button', { name: '3 Fragen je Keyword' }))
    .first()
    .click()
  await next.click()
  await dialog.getByText('3 Fragen an 2 Modelle').waitFor()
  assert.match(await price.innerText(), /0,36\s€\s+meist etwa 0,06\s€/)
  await everywhere(page, 'fanout', () => oneScroll(dialog))
  await accessibility(page)
  await closed()

  // Related keywords of all 1,000 results: 100 are used, 900 named as left out.
  await table.locator('thead input[type=checkbox]').check()
  const bar = page.locator('.floating-selection')
  await bar.getByRole('button', { name: /^Alle/ }).click()
  await bar.getByRole('button', { name: /^Verwandte/ }).click()
  await dialog.getByText('100 Suchbegriffe werden verwendet').waitFor()
  const left = dialog.locator('.left-out')
  await left.getByText('900 Suchbegriffe bleiben außen vor').waitFor()
  await left.getByText(/Ein Kauf nimmt höchstens 100/).waitFor()
  await everywhere(page, 'related', () => oneScroll(dialog))
  await left.locator('summary').click()
  await left.getByText('und 400 weitere').waitFor()
  await left.locator('summary').click()
  await dialog.getByText('Preis im Einzelnen').click()
  await dialog
    .getByText(/100 Abfragen · 1,20 USD/)
    .first()
    .waitFor()
  await everywhere(page, 'related-items', () => oneScroll(dialog))
  await accessibility(page)

  // The purchase runs: progress stays through a reload.
  fake.flow.related = { state: 'running', found: 312, progress: { done: 45, total: 205 } }
  await dialog.getByRole('button', { name: /Für .* laden/ }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(fake.posted.length, 1)
  const line = main.locator('.kd-status')
  await line.getByText('Verwandte Keywords werden geladen').waitFor()
  await line.getByText(/45 von 205 Abfragen · 312 neue Keywords · höchstens/).waitFor()
  await bar.getByRole('button', { name: 'Aufheben' }).click()
  await everywhere(page, 'running')
  await accessibility(page)
  await page.reload()
  await line.getByText(/45 von 205 Abfragen/).waitFor()

  // A partial end says why, what it cost and leads to the new rows.
  const ended = { finishedAt: 1, heldCents: 0, heldUntil: null }
  fake.flow.related = {
    ...ended,
    state: 'partial',
    issue: 'busy',
    found: 1200,
    chargedCents: 214,
    progress: { done: 180, total: 205 },
  }
  await line.getByText('1.200 neue Keywords geladen').waitFor()
  await line.getByText(/Berechnet: 2,14\s€/).waitFor()
  await line.getByText(/Ein neuer Kauf lädt nur, was noch fehlt/).waitFor()
  await line.getByRole('button', { name: 'Neue Keywords zeigen' }).waitFor()
  await everywhere(page, 'partial')
  // It does not vanish by itself and survives a reload until it is closed.
  await page.reload()
  await line.getByText('1.200 neue Keywords geladen').waitFor()

  // No result: the reason, and "nothing charged" only from a settled zero.
  for (const [state, texts, shot] of [
    [
      { state: 'completed', issue: null, found: 0, chargedCents: 50 },
      ['Keine neuen Keywords gefunden', /Berechnet: 0,50\s€/, /keine weiteren Keywords/],
      'nothing-new',
    ],
    [
      { state: 'failed', issue: 'unavailable', found: 0, chargedCents: 0 },
      ['Der Kauf ist fehlgeschlagen', 'Nichts berechnet', /Zugang zu den Daten/],
      'failed',
    ],
    [
      {
        state: 'unresolved',
        issue: 'busy',
        found: 0,
        chargedCents: null,
        heldCents: 279,
        heldUntil: Date.now() + 86400000,
      },
      ['Abruf ungeklärt', /2,79\s€ reserviert bis/, /Eine Antwort kam nicht vollständig an/],
      'unresolved',
    ],
  ] as const) {
    fake.flow.related = { ...ended, ...state }
    await page.reload()
    for (const text of texts) await line.getByText(text).waitFor()
    assert.equal(await line.getByText('Nichts berechnet').count(), state.chargedCents === 0 ? 1 : 0)
    if (shots) await page.screenshot({ path: shots + '/' + shot + '.png' })
  }
  await line.getByRole('button', { name: 'Beleg' }).click()
  await dialog.getByText('Abruf ungeklärt', { exact: true }).waitFor()
  await closed()
  await line.getByRole('button', { name: 'Schließen' }).click()
  await line.waitFor({ state: 'detached' })
  await page.reload()
  await table.locator('tbody tr').nth(10).waitFor()
  assert.equal(await line.count(), 0)
})
