import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatServer } from './chat-server.ts'
import { windowFits } from './checks.ts'
import { open } from './ranking-fixture.ts'
import { row } from './ranking-rows.ts'
import { watch } from './journey-operator.ts'

await test('review a filtered top ten suggestion, decline the measurement and stop the follow-up', async () => {
  const { p, base } = await open()
  await using app = p
  const { page, dialog, accept } = app
  const check = watch(app)
  const chat = await chatServer(app)
  chat.payer = 'wallet'
  chat.refusal = 'unavailable'
  await page.goto(base)
  const dock = page.getByRole('region', { name: 'Fragen', exact: true })
  const log = dock.getByRole('log')
  const ask = page.getByRole('combobox', { name: 'Suchen oder fragen' })
  const title = 'Welche Top 10 soll ich prüfen?'
  await ask.fill(title)
  await ask.press('Enter')
  await dock.getByText('Gerade antwortet kein Modell').waitFor()

  chat.refusal = undefined
  const period = { from: '2026-03-01', to: '2026-03-31' }
  const query = { period, filter: { ids: [row(1, 'desktop').id] } }
  const selection = { selection: { query }, depth: 10 }
  chat.next = { parts: [{ kind: 'offer', product: 'measure', selection }] }
  await dock.getByRole('button', { name: 'Neu fragen' }).click()
  await dock.getByText('Guthaben von Studio Nord').waitFor()
  await dock.getByText(/Nach dem Stoppen kann der begonnene Schritt noch kosten/).waitFor()
  await dock.getByRole('button', { name: 'Für höchstens 1,00 € fragen' }).click()
  await log.getByText('Auswahl nach Filter').waitFor()
  await log.getByRole('button', { name: 'Preis ansehen' }).click()
  await dialog.getByText(/Top 10 ·/).waitFor()
  await dialog.getByRole('button', { name: 'Für höchstens 0,01 € messen' }).waitFor()
  await windowFits(page, 'Top 10')
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'detached' })

  chat.next = { parts: [{ kind: 'text', text: 'Die erste Seite' }], state: 'running' }
  const field = dock.getByRole('textbox', { name: 'Deine Frage' })
  await field.fill('Was ist schon gespeichert?')
  await field.press('Enter')
  await log.getByText('Die erste Seite').waitFor()
  await dock.getByRole('button', { name: 'Stoppen' }).click()
  await log.getByText('Gestoppt').waitFor()
  await page.reload()
  await log.getByText('Gestoppt').waitFor()
  assert.equal(await log.getByRole('heading', { name: /Welche Top 10/ }).count(), 1)
  await dock.getByRole('button', { name: 'Als Seite öffnen' }).click()
  const main = page.getByRole('main')
  await main.getByRole('log').getByText('Auswahl nach Filter').waitFor()
  await main.getByRole('log').getByText('Gestoppt').waitFor()
  await main.getByRole('button', { name: '„' + title + '“ löschen' }).click()
  await main.getByRole('button', { name: '„' + title + '“ endgültig löschen' }).click()
  const empty = main.getByText('Noch keine Unterhaltung zu dieser Website.')
  await empty.waitFor()
  await page.reload()
  await empty.waitFor()
  assert.equal(await main.getByRole('log').getByText('Die erste Seite').count(), 0)
  check()
})
