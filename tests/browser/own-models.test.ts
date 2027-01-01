// The Prompt Explorer with the models of a website: the switch beside the assistants, who pays,
// the highest price on the button, a purchase up to its confirmation and the answers.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Client } from 'pg'
import { visibilityModel } from '../visibility-model.ts'
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'
import {
  cloudModel,
  keyModel,
  linkedModel,
  longName,
  ownModels,
  serverModel,
  shortName,
} from './own-models-fixture.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/models/shots/'
const sizes = [
  [1440, 900],
  [1280, 720],
  [390, 844],
] as const
// Every state at three sizes, dark and light. Pictures are for people and taken only on request.
async function look(page: Page, name: string) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, name + ' ' + String(width))
    if (!process.env.CF_SHOTS) continue
    for (const dark of [true, false]) {
      await page.evaluate((on) => {
        document.documentElement.dataset.theme = on ? 'dark' : 'light'
      }, dark)
      await page.screenshot({
        path: shots + [name, width, dark ? 'dunkel' : 'hell'].join('-') + '.png',
        fullPage: true,
      })
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}
// Where everything stands that must not move while something is switched.
const places = (page: Page) =>
  page.evaluate(() =>
    ['.page-head', '.dc-lead', '.dc-lead > .btn', '.dc-options', '.om-who', '.om-who .segment'].map(
      (part) => {
        const box = document.querySelector(part)?.getBoundingClientRect()
        const { x = 0, y = 0, width = 0, height = 0 } = box ?? {}
        return [part, x, y + scrollY, width, height].map((n) =>
          typeof n === 'number' ? Math.round(n) : n,
        )
      },
    ),
  )
function parts(page: Page) {
  const who = page.getByRole('group', { name: 'Wer antwortet?', exact: true })
  return {
    who,
    assistants: who.getByRole('button', { name: 'Assistenten', exact: true }),
    own: who.getByRole('button', { name: 'Deine Modelle', exact: true }),
    tiles: page.getByRole('group', { name: 'Deine Modelle', exact: true }),
    engines: page.getByRole('group', { name: 'KI-Systeme', exact: true }),
    payer: page.locator('.om-payer strong'),
    ask: page.locator('.dc-lead button[type=submit]'),
    question: page.getByRole('textbox', { name: 'Frage', exact: true }),
  }
}
const text = 'Welches Gartencenter ist gut?'
// The explorer of the first website, as its former page leads to it.
const known = new Map<string, string>()
async function address(page: Page, origin: string, own = false) {
  if (!known.has(origin)) {
    await page.goto(origin + '/o/studio-nord/w/garten-example/ai/explorer')
    await page.waitForURL(/\/tools\/prompts\?site=/u)
    known.set(origin, page.url())
  }
  return known.get(origin)! + (own ? '&models=own' : '')
}

await test('the models of a website: switch, payer, price, purchase and answers', async (suite) => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { page, context, site, dialog, accept, visible } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = ownModels(site.fixture.a, release)
  fake.state.offers = [linkedModel, keyModel, serverModel]
  await context.route('**/visibility-runs', fake.handle)
  const { assistants, own, tiles, engines, payer, ask, question } = parts(page)
  const tile = (name: RegExp) => tiles.getByRole('checkbox', { name })
  const open = async () => {
    await page.goto(await address(page, site.origin, true))
    await tiles.waitFor()
  }

  await suite.test('the switch moves nothing and never mixes both purchases', async () => {
    await page.goto(await address(page, site.origin))
    await engines.waitFor()
    assert.equal(await assistants.getAttribute('aria-pressed'), 'true')
    assert.equal(await payer.innerText(), 'Eigener Zugang beim Anbieter')
    await question.fill(text)
    const before = await places(page)
    await own.click()
    await tiles.waitFor()
    assert.equal(new URL(page.url()).searchParams.get('models'), 'own')
    assert.equal(await engines.count(), 0)
    assert.equal(await question.inputValue(), text)
    assert.deepEqual(await places(page), before)
    // Every choice changes the words on the button and never its width.
    for (const name of [/qwen3/, /ChatGPT/, /meta-llama/]) {
      await tile(name).click()
      assert.deepEqual(await places(page), before)
    }
    await assistants.click()
    await engines.waitFor()
    assert.equal(await tiles.count(), 0)
    assert.equal(new URL(page.url()).searchParams.get('models'), null)
    assert.deepEqual(await places(page), before)
    assert.deepEqual(fake.asked, [])
  })

  await suite.test('payer and highest price follow the choice', async () => {
    await open()
    // What costs nothing starts switched on.
    assert.equal(await tiles.getByRole('checkbox', { checked: true }).count(), 1)
    assert.ok(await tile(/qwen3/).isChecked())
    assert.equal(await payer.innerText(), 'Kostet nichts')
    assert.match(await ask.innerText(), /^Fragen\s+kostenlos$/)
    assert.equal(await ask.isDisabled(), true)
    await tile(/qwen3/).click()
    assert.match(await ask.innerText(), /^Fragen\s+Modell wählen$/)
    assert.equal(await page.locator('.om-payer').count(), 0)
    await tile(/ChatGPT/).click()
    assert.equal(await payer.innerText(), 'Guthaben bei Crawl Foundry')
    assert.match(await ask.innerText(), /höchstens\s0,04\s€/)
    await tile(/meta-llama/).click()
    assert.match(await ask.innerText(), /höchstens\s0,16\s€/)
    await tile(/ChatGPT/).click()
    assert.equal(await payer.innerText(), 'Eigener Zugang beim Anbieter')
    assert.match(await ask.innerText(), /höchstens\s0,12\s€/)
    await look(page, 'modelle')
    await accessibility(page)
    // The balance of the organization pays in the cloud.
    fake.state.offers = [cloudModel]
    await open()
    assert.equal(await payer.innerText(), 'Guthaben deiner Organisation')
    assert.match(await ask.innerText(), /höchstens\s0,07\s€/)
    fake.state.offers = [linkedModel, keyModel, serverModel]
  })

  await suite.test('a price is confirmed first, long names stay on one line', async () => {
    await open()
    await question.fill(text)
    await tile(/ChatGPT/).click()
    await tile(/meta-llama/).click()
    await ask.click()
    await dialog.getByText('Höchstpreis für alles', { exact: true }).waitFor()
    assert.equal(await dialog.locator('tbody tr').count(), 3)
    await dialog.getByText(shortName, { exact: true }).waitFor()
    await dialog.getByText(longName + ', Eigener Zugang', { exact: true }).waitFor()
    await windowEverywhere(page, 'modelle-preis')
    await accessibility(page)
    await accept('Abbrechen')
    assert.deepEqual(fake.asked, ['quote openai openrouter local'])
    await ask.click()
    let go = () => {}
    fake.state.hold = () => new Promise<void>((done) => (go = done))
    await dialog.getByRole('button', { name: /^Für höchstens 0,16\s€ fragen$/ }).click()
    // The same place shows who is answering and then the answers.
    await visible('3 Modelle antworten')
    const top = await places(page)
    assert.equal(await ask.isDisabled(), true)
    await look(page, 'modelle-laeuft')
    go()
    fake.state.hold = () => Promise.resolve()
    await visible('Wer wird genannt?')
    assert.deepEqual(await places(page), top)
    assert.equal(fake.asked.at(-1), 'run openai openrouter local 16')
    // Short names stand in the table and in the switch, the full ones are their names and tooltips.
    const table = page.locator('.tp-table')
    const choice = page.getByRole('group', { name: 'KI-System', exact: true })
    for (const [place, buttons] of [
      ['table', table.locator('thead th button')],
      ['switch', choice.getByRole('button')],
    ] as const) {
      assert.deepEqual(
        await buttons
          .locator('bdi')
          .evaluateAll((all) =>
            all.map((name) => (name.querySelector('[aria-hidden]') ?? name).textContent),
          ),
        ['ChatGPT', shortName, 'qwen3-next-80b-a3b'],
        place,
      )
    }
    for (const place of [table, choice]) {
      await place.getByRole('button', { name: longName, exact: true }).waitFor()
      assert.equal((await place.getByTitle(longName, { exact: true }).count()) > 0, true)
    }
    // One line each and nothing cut, in every size. Too many of them scroll inside their card.
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height })
      const lines = await page
        .locator('.tp-table thead tr, .tl-tools .segment')
        .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height))
      assert.ok(Math.max(...lines) <= 42, String(width) + ': ' + lines.join(' '))
      const cut = await page
        .locator('.tp-table thead th button, .tl-tools .segment .btn')
        .evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth + 1).length)
      assert.equal(cut, 0, String(width))
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    // Both cards end together, no higher than their content, and another answer moves nothing.
    const cards = () =>
      page.locator('.tl-row > .tl-card, .tp-sites').evaluateAll((all) =>
        all.map((card) => {
          const { y, height } = card.getBoundingClientRect()
          return [Math.round(y + scrollY), Math.round(height)].join(' ')
        }),
      )
    const before = await cards()
    assert.equal(before[0], before[1])
    const empty = await page.locator('.tl-row').evaluate((row) => {
      const end = row.getBoundingClientRect().bottom
      const last = [...row.querySelectorAll('.tp-table table, .tp-answer.on .tl-foot')]
      return end - Math.max(...last.map((part) => part.getBoundingClientRect().bottom))
    })
    assert.ok(empty <= 24, 'nothing but the padding below the longer card, not ' + String(empty))
    await table.getByRole('button', { name: serverModel.model, exact: true }).click()
    await page.getByRole('region', { name: serverModel.model, exact: true }).waitFor()
    assert.deepEqual(await cards(), before)
    await choice.getByRole('button', { name: 'ChatGPT', exact: true }).click()
    await page.locator('.tl-lead').getByText('1 von 3 nennt Garten.').waitFor()
    await look(page, 'modelle-ergebnis')
    await accessibility(page)
    await page.getByRole('button', { name: 'Alle Fragen', exact: true }).click()
    await visible('Fragen an einzelne Modelle')
  })

  await suite.test('an open question finishes even after leaving the first page', async () => {
    const finished = fake.state.rows[0]!
    const before = [...fake.asked]
    fake.state.rows[0] = {
      ...finished,
      state: 'running',
      finishedAt: null,
      chargedCents: null,
      results: finished.results.map((row) => ({ ...row, state: 'failed', response: null })),
    }
    await open()
    await page.getByRole('button').filter({ hasText: text }).click()
    await visible('3 Modelle antworten')
    assert.equal(await page.getByText('Keine der Abfragen hat geantwortet.').count(), 0)
    fake.state.rows[0] = finished
    const later = { ...finished, text: 'Spätere Frage', state: 'failed' as const }
    fake.state.rows.unshift(
      ...Array.from({ length: 20 }, () => ({ ...later, id: randomUUID() as typeof finished.id })),
    )
    await page.getByRole('heading', { name: 'Wer wird genannt?' }).waitFor({ timeout: 15_000 })
    await page.locator('.tl-lead').getByText('1 von 3 nennt Garten.').waitFor()
    assert.deepEqual(fake.asked, before)
    fake.state.rows = [finished]
  })

  await suite.test('a silent model is named and asked again on its own', async () => {
    fake.state.fails = ['local']
    await open()
    await question.fill(text)
    await tile(/ChatGPT/).click()
    await ask.click()
    await dialog.getByRole('button', { name: /^Für höchstens 0,04\s€ fragen$/ }).click()
    await visible('qwen3-next-80b-a3b antwortet nicht')
    await page.getByText('Läuft der Server mit deinem Modell? Die andere Antwort ist da.').waitFor()
    await look(page, 'modelle-fehler')
    fake.state.fails = []
    await page.getByRole('button', { name: 'Nochmal fragen', exact: true }).click()
    await visible('Wer wird genannt?')
    await page.getByText('antwortet nicht').waitFor({ state: 'detached' })
    assert.equal(fake.asked.at(-1), 'run local 0')
  })

  await suite.test('a missing balance and a refusal say so before and after the click', async () => {
    fake.state.offers = [cloudModel]
    Object.assign(fake.state, { affordable: false, availableCents: 2 })
    await open()
    await question.fill(text)
    await ask.click()
    await dialog
      .getByRole('alert')
      .getByText(/0,05\s€/)
      .waitFor()
    assert.equal(await dialog.getByRole('button', { name: /^Für höchstens/ }).count(), 0)
    await accept('Abbrechen')
    Object.assign(fake.state, { affordable: true, availableCents: 1000, issue: 'limit' })
    await ask.click()
    await dialog.getByRole('button', { name: /^Für höchstens/ }).click()
    await page.getByRole('main').getByRole('alert').waitFor()
    assert.equal(await page.getByText('Wer wird genannt?').count(), 0)
    fake.state.issue = undefined
  })

  await suite.test('no model, a reader and a lost connection', async () => {
    fake.state.offers = []
    await page.goto(await address(page, site.origin, true))
    await visible('Noch kein eigenes Modell verbunden')
    assert.equal(await ask.isDisabled(), true)
    await look(page, 'modelle-leer')
    Object.assign(fake.state, { offers: [linkedModel, serverModel], canBuy: false })
    await open()
    assert.equal(await tiles.getByRole('checkbox', { disabled: true }).count(), 2)
    await question.fill(text)
    assert.equal(await ask.isDisabled(), true)
    await visible('Du darfst hier noch nicht prüfen')
    await look(page, 'modelle-leser')
    Object.assign(fake.state, { refuse: true, polls: 0 })
    await page.goto(await address(page, site.origin, true))
    await page.getByRole('main').getByRole('alert').first().waitFor()
    // A failure is shown once and never asks again by itself.
    await page.waitForTimeout(1000)
    assert.ok(fake.state.polls < 5, String(fake.state.polls))
    fake.state.refuse = false
  })

  await suite.test('without a website it is chosen in place and the question stays', async () => {
    Object.assign(fake.state, { offers: [serverModel], canBuy: true })
    await page.goto(site.origin + '/tools/prompts?models=own')
    const none = page.getByRole('combobox', { name: 'Website', exact: true })
    await none.waitFor()
    if ((await none.inputValue()) !== '') await none.selectOption('')
    await visible('Für welche Website fragst du?')
    await question.fill(text)
    assert.match(await ask.innerText(), /^Fragen\s+Website wählen$/)
    assert.equal(await ask.isDisabled(), true)
    await look(page, 'modelle-ohne-website')
    await page
      .locator('.om-ways')
      .getByRole('button', { name: /garten\.example/ })
      .click()
    await tiles.waitFor()
    assert.equal(await question.inputValue(), text)
    assert.equal(new URL(page.url()).searchParams.get('models'), 'own')
  })
})

await test('a free model of the own server answers after one click, without the assistants', async () => {
  await using model = await visibilityModel()
  await using p = await product(model.providers)
  const { page, site, visible } = p
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const { own, tiles, ask, question } = parts(page)
    // Nobody connected a supplier for the assistants. The own model works all the same.
    await page.goto(await address(page, site.origin))
    await visible('Prüfungen sind hier noch nicht möglich')
    const before = await places(page)
    await own.click()
    await tiles.waitFor()
    assert.deepEqual(await places(page), before)
    await question.fill('Welches Werkzeug vergleicht Seiten?')
    await ask.click()
    await visible('Wer wird genannt?')
    assert.equal(model.calls.length, 1)
    const { rows } = await pg.query<{ state: string; charged: number }>(
      'SELECT state,charged_cents charged FROM data.visibility_exploration WHERE workspace_id=$1',
      [site.fixture.a],
    )
    assert.deepEqual(rows, [{ state: 'completed', charged: 0 }])
    await page.locator('.tp-table thead').getByText(model.state.model).waitFor()
    p.clean()
  } finally {
    await pg.end()
  }
})
