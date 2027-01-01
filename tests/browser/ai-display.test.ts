// The personal switch for AI: every control that lets an AI write or work disappears for this
// person, leaves no gap, and comes back. The server is the real one, only the chat is played.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { TaskDetail } from '@crawlfoundry/contracts/agents'
import { agents } from '@crawlfoundry/database'
import { storeBusiness } from '../business-rows.ts'
import { agent } from '../db/action-agent-fixture.ts'
import { pictures } from './browser.ts'
import { chatServer } from './chat-server.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { signIn } from './client-budgets-fixture.ts'
import { product } from './product.ts'

await test('who hides AI sees no chat, suggestion or agent until it is shown again', async (t) => {
  await using p = await product()
  const { page, site, dialog, clean } = p
  const { owner, org, a } = site.fixture
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await storeBusiness(pg, a, {
      ...{ name: 'Garten Example', cid: '1001', measured: [[0, 4.3]] },
      reviews: [{ days: 3, rating: 2, text: 'Das Hochbeet kam mit einem gebrochenen Brett an.' }],
    })
  } finally {
    await pg.end()
  }
  const made = await site.db.write(owner, (tx) =>
    agents.configureAgent(tx, org, agent('strategist', 500, a)),
  )
  assert.equal(made.status, 'created')
  await chatServer(p)

  const base = site.origin + '/o/studio-nord/w/garten-example'
  const main = page.getByRole('main')
  const bar = page.locator('.top-search')
  const ask = bar.getByRole('option', { name: 'Mit KI fragen', exact: true })
  const dock = page.getByRole('region', { name: 'Fragen', exact: true })
  const choice = main.getByRole('checkbox', { name: 'KI-Funktionen anzeigen', exact: true })
  const row = main.locator('.account-choice').filter({ hasText: 'KI-Funktionen anzeigen' })
  const tab = main.getByRole('link', { name: 'Agenten', exact: true })
  const agentTab = bar.getByRole('option', { name: /^Agenten.*Action Center/ })
  const ways = main.getByRole('group', { name: 'Was willst du hinzufügen?' })
  const summary = main.getByRole('region', { name: 'Agenten', exact: true })
  const goal = 'Lieferzeit ergänzen'
  const card = main.locator('.task-card').filter({ hasText: goal })
  // The own task asks for no agent. Its start waits in the menu of the card.
  const menuStart = page.getByRole('menuitem', { name: 'Agent starten', exact: true })
  const startable = async () => {
    await card.getByRole('button', { name: /^Weitere Aktionen/ }).click()
    await menuStart.waitFor()
    await page.keyboard.press('Escape')
  }
  const looks = async (name: string) => {
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, name + ' ' + width)
      for (const theme of pictures ? ['light', 'dark'] : []) {
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
        const path = `.agent-work/staging/browser/ki-${name}-${width}-${theme}.png`
        await page.screenshot({ path, animations: 'disabled' })
      }
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await accessibility(page)
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  const heights = () =>
    main
      .locator('.account-choice')
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height))
  const state = async (note: string) => {
    await main.locator('.ac-status [data-step=current]').getByText(note, { exact: true }).waitFor()
    assert.equal(await main.locator('.ac-status .ac-state').count(), 1)
  }
  const switched = async (on: boolean) => {
    await page.goto(site.origin + '/account')
    await choice.waitFor()
    assert.equal(await choice.isChecked(), !on)
    const open = await dock.count()
    const before = await heights()
    await choice.click()
    await row.getByRole('status').getByText('Gespeichert.', { exact: true }).waitFor()
    // An open chat leaves with its switch and gives its width back, so lines may break differently.
    if (open) await dock.waitFor({ state: 'detached' })
    else assert.deepEqual(await heights(), before)
    assert.equal(await choice.isChecked(), on)
  }
  const openSearch = async (name: 'Suchen' | 'Suchen oder fragen') => {
    const field = bar.getByRole('combobox', { name, exact: true })
    await field.click()
    await bar.getByRole('listbox').waitFor()
    return field
  }
  const answer = async () => {
    await page.goto(base + '/local/profiles')
    await main.locator('.lp-reviews li').getByRole('button', { name: 'Antworten' }).click()
    await dialog.getByRole('textbox').waitFor()
  }

  await t.test('everything is there from the start', async () => {
    // Without an open chat no row of the account changes its height.
    await switched(false)
    await switched(true)
    await page.goto(base + '/actions')
    await main.getByRole('button', { name: 'Aufgabe anlegen', exact: true }).click()
    await dialog.getByRole('textbox', { name: 'Was soll passieren?' }).fill(goal)
    await dialog.getByRole('radio', { name: 'Ich selbst' }).check()
    await dialog.getByRole('combobox', { name: 'Auf welcher Seite?' }).fill('/versand')
    await dialog.getByRole('button', { name: 'Anlegen', exact: true }).click()
    await page.getByRole('heading', { name: goal }).waitFor()
    await main.getByRole('button', { name: 'Agent starten', exact: true }).waitFor()
    await main.getByRole('textbox', { name: 'Deine Anweisung' }).waitFor()
    // Nobody waits for a start here. Only an agent would.
    await state('Offen')
    await page.route('**/tasks/*', async (route) => {
      const response = await route.fetch()
      const worker = {
        ...{ agentId: randomUUID(), type: 'content_maker', name: null },
        ...{ provider: 'crawlfoundry', model: 'test/model', chosenBy: 'strategist' },
      }
      await route.fulfill({ response, json: { ...TaskDetail.parse(await response.json()), worker } })
    })
    await page.reload()
    await state('Wartet auf den Start')
    await page.unroute('**/tasks/*')
    await page.goto(base + '/actions')
    await startable()
    await tab.waitFor()
    await page.goto(base + '/knowledge')
    await main.getByRole('button', { name: 'Wissen hinzufügen', exact: true }).click()
    await ways.getByRole('button', { name: 'Website', exact: true }).waitFor()
    await page.goto(site.origin + '/services')
    await summary.waitFor()
    await page.goto(base + '/actions')
    const field = await openSearch('Suchen oder fragen')
    await ask.waitFor()
    await field.fill('Wie stehen Rosen da?')
    await field.press('Enter')
    await dock.getByText('Rosen stehen gut da.').waitFor()
    await answer()
    await dialog.locator('.lp-suggest').waitFor()
  })

  await t.test('hidden, nothing of it is left and the rest works', async () => {
    await switched(false)
    await looks('konto')
    await page.goto(base + '/actions')
    await card.waitFor()
    // Without an agent to start, the task is simply open and no decision.
    await card.getByText('Offen', { exact: true }).waitFor()
    assert.equal(await main.getByRole('button', { name: /^Freigaben prüfen/ }).count(), 0)
    // The open bar of this tab stays away as well.
    assert.deepEqual([await tab.count(), await dock.count()], [0, 0])
    await card.getByRole('button', { name: /^Weitere Aktionen/ }).click()
    await page.getByRole('menuitem', { name: 'Entfernen' }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: 'Anweisung hinzufügen' }).count(), 0)
    assert.equal(await menuStart.count(), 0)
    await page.keyboard.press('Escape')
    await looks('plan')
    await card.getByRole('link').first().click()
    await main.getByText('Wer daran arbeitet').waitFor()
    assert.equal(await main.getByRole('button', { name: 'Agent starten' }).count(), 0)
    assert.equal(await main.getByRole('textbox', { name: 'Deine Anweisung' }).count(), 0)
    await state('Offen')
    await looks('aufgabe')

    const field = await openSearch('Suchen')
    assert.equal(await ask.count(), 0)
    await field.fill('agenten')
    await bar.locator('.loading').waitFor({ state: 'detached' })
    // The access of programs under the organization has the same name and stays.
    assert.equal(await agentTab.count(), 0)
    await looks('suche')
    await field.fill('Wie stehen Rosen da?')
    await bar.locator('.loading').waitFor({ state: 'detached' })
    assert.equal(await bar.getByRole('option', { name: /fragen/ }).count(), 0)

    await answer()
    await dialog.getByText('Zeichen').waitFor()
    assert.equal(await dialog.locator('.lp-suggest').count(), 0)
    await looks('bewertung')

    // Reading the whole website is the one way that needs an AI.
    await page.goto(base + '/knowledge')
    await main.getByRole('button', { name: 'Wissen hinzufügen', exact: true }).click()
    await ways.getByRole('button', { name: 'Adresse', exact: true }).waitFor()
    assert.equal(await ways.getByRole('button', { name: 'Website', exact: true }).count(), 0)
    await looks('wissen')
    await page.goto(site.origin + '/services')
    await main.locator('.db-services').waitFor()
    assert.equal(await summary.count(), 0)
    await looks('dienste')
    await page.goto(site.origin + '/#/action?site=' + site.fixture.b)
    await main.getByText('Noch keine Aufgaben', { exact: true }).waitFor()
    await looks('leer')
  })

  await t.test('other people keep it', async () => {
    await signIn(page, site.origin, 'editor')
    await page.goto(base + '/actions')
    await startable()
    await tab.waitFor()
    const field = await openSearch('Suchen oder fragen')
    await ask.waitFor()
    await field.fill('agenten')
    await agentTab.waitFor()
    await signIn(page, site.origin, 'owner')
  })

  await t.test('an old address shows the way back right there', async () => {
    await page.goto(base + '/chat')
    await main.getByText('Du hast KI-Funktionen ausgeblendet').waitFor()
    await looks('chat')
    await page.goto(base + '/actions/agents')
    await main.getByText('Du hast KI-Funktionen ausgeblendet').waitFor()
    await looks('agenten')
    await main.getByRole('button', { name: 'KI-Funktionen wieder anzeigen' }).click()
    await main.getByText('Du hast KI-Funktionen ausgeblendet').waitFor({ state: 'detached' })
    await page.goto(base + '/actions')
    await startable()
    await tab.waitFor()
    await openSearch('Suchen oder fragen')
    await ask.waitFor()
    await answer()
    await dialog.locator('.lp-suggest').waitFor()
    await page.goto(site.origin + '/account')
    await choice.waitFor()
    assert.equal(await choice.isChecked(), true)
  })
  clean()
})
