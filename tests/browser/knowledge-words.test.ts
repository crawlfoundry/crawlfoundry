import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { z } from 'zod'
import { PageComparison } from '@crawlfoundry/contracts/agent/content'
import { Stored } from '@crawlfoundry/contracts/documents'
import { errorRules, problemBody, type ErrorCode } from '@crawlfoundry/contracts/errors'
import { featureClient, ok } from '../features.ts'
import { accessibility } from './checks.ts'
import { gardenShop } from './knowledge-brief-fixture.ts'
import { product } from './product.ts'
import { switchTheme } from './language.ts'
import { back } from './shell.ts'

await test('words to avoid are entered in one line, changed, deleted and brought back', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens } = p
  const { a } = site.fixture
  await gardenShop(site)
  const main = page.getByRole('main')
  const root = site.origin + '/#/wissen?site=' + a
  await page.goto(root)
  const card = main.locator('.kx-words')
  await card.getByText(/^Trag ein Wort ein/).waitFor()
  // The words follow the tone.
  const headings = await main.locator('.kx-area h2').allTextContents()
  assert.equal(headings.indexOf('Wörter'), headings.indexOf('Ton') + 1)
  const avoid = card.getByLabel('Vermeiden').first()
  const use = card.getByLabel('Stattdessen').first()
  const enter = async (word: string, instead: string) => {
    await avoid.fill(word)
    await use.fill(instead)
    await page.keyboard.press('Enter')
    await card.getByRole('button', { name: 'Löschen: ' + word, exact: true }).waitFor()
    assert.equal(await avoid.inputValue(), '')
  }
  await enter('Drahtesel', 'Fahrrad')
  await enter('billig', 'günstig')
  await enter('Testsieger', '')
  await visible('Schreibweisen 2')
  await visible('Nie verwenden 1')
  // No text syntax: the old word is crossed out and an arrow leads to the new one.
  const row = card.getByRole('listitem').filter({ hasText: 'Drahtesel' })
  assert.equal(await row.locator('del').textContent(), 'Drahtesel')
  assert.equal(await row.locator('b').textContent(), 'Fahrrad')
  assert.doesNotMatch((await card.textContent()) ?? '', /[–—]/)

  await avoid.fill('BILLIG')
  await visible('„BILLIG“ steht schon in der Liste.')
  assert.ok(await card.getByRole('button', { name: 'Eintragen' }).isDisabled())
  await avoid.fill('')
  await screens('knowledge-words')

  await click('Ändern: billig')
  await card.getByLabel('Stattdessen').nth(1).fill('preiswert')
  await card.getByRole('button', { name: 'Speichern' }).click()
  await card.getByText('preiswert', { exact: true }).waitFor()
  await click('Löschen: Drahtesel')
  await visible('„Drahtesel“ ist gelöscht.')
  await visible('Schreibweisen 1')
  await click('Rückgängig')
  await visible('Schreibweisen 2')
  // It stands where it stood before, and a new visit reads the same list.
  await page.reload()
  await card.getByText('Drahtesel', { exact: true }).waitFor()
  assert.deepEqual(await card.locator('.kx-word del').allTextContents(), [
    'billig',
    'Drahtesel',
    'Testsieger',
  ])
  // The company profile keeps its words when somebody changes a sentence.
  await click('Firmenprofil bearbeiten')
  const profile = main.getByRole('region', { name: 'Firmenprofil' })
  await profile.getByLabel('Angebot').fill('Saatgut und Stauden')
  await profile.getByRole('button', { name: 'Speichern' }).click()
  await visible('Firmenprofil gespeichert.')
  await visible('Schreibweisen 2')

  const written = page.waitForResponse(
    (response) => response.url().endsWith('/documents/save') && response.ok(),
  )
  await enter('a1', 'xa1')
  // Somebody else changes the profile meanwhile. The next word still goes in without a question.
  const { id } = Stored.parse(await (await written).json())
  const other = await featureClient(site, 'owner')
  const { version, title, body } = Stored.parse(await ok(await other.call('documents/profile/' + id)))
  const changed = { ...body, tone: 'Du, kurz und freundlich' }
  await ok(await other.call('documents/save', { id, version, title, body: changed, maximumCents: 0 }))
  for (const word of ['b2', 'c3', 'd4']) await enter(word, 'x' + word)
  assert.equal(await page.getByText('Jemand war schneller.').count(), 0)
  // A concurrent edit of the very word being removed must survive the retry.
  const current = Stored.parse(await ok(await other.call('documents/profile/' + id)))
  assert.equal(current.body.kind, 'profile')
  const words = current.body.words?.map((row) =>
    row.avoid === 'd4' ? { ...row, use: 'Ersatz aus dem Team' } : row,
  )
  const update = {
    id,
    version: current.version,
    title,
    body: { ...current.body, words },
    maximumCents: 0,
  }
  await page.route(
    '**/documents/save',
    async (route) => {
      await ok(await other.call('documents/save', update))
      await route.continue()
    },
    { times: 1 },
  )
  await click('Löschen: d4')
  await visible('Jemand war schneller. Du siehst jetzt den neuen Stand.')
  await page.reload()
  await card.getByText('Ersatz aus dem Team', { exact: true }).waitFor()
  await click('Alle 7 ansehen')
  const pane = main.getByRole('region', { name: 'Wörter' })
  await pane.getByText('7 von 100', { exact: true }).waitFor()
  await pane.getByLabel('Wort suchen').fill('test')
  await pane.getByText('Testsieger', { exact: true }).waitFor()
  assert.equal(await pane.locator('.kx-word').count(), 1)

  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await page.goto(root)
  await page.reload()
  await card.getByText('Testsieger', { exact: true }).waitFor()
  assert.equal(await card.getByLabel('Vermeiden').count(), 0)
  assert.equal(await card.getByRole('button', { name: /^(Löschen|Ändern)/ }).count(), 0)
  await accessibility(page)
  p.clean()
})

const draft = [
  '# Räder bei GartenNord',
  '',
  'Willkommen bei Gartennord, hier ist kein Drahtesel zu billig.',
  '',
  '1. Unser Balkonset kostet ab 29 €.',
  '',
  'Auch ein alter Drahtesel ist willkommen.',
].join('\n')

await test('a text stands beside the knowledge, and every difference leads to its place', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens } = p
  const { a } = site.fixture
  await gardenShop(site)
  const main = page.getByRole('main')
  await page.goto(site.origin + '/#/wissen?site=' + a)
  const card = main.locator('.kx-words')
  for (const [word, instead] of [
    ['Drahtesel', 'Fahrrad'],
    ['billig', ''],
  ] as const) {
    await card.getByLabel('Vermeiden').first().fill(word)
    await card.getByLabel('Stattdessen').first().fill(instead)
    await page.keyboard.press('Enter')
    await card.getByRole('button', { name: 'Löschen: ' + word, exact: true }).waitFor()
  }

  await click('Text vergleichen')
  await page.getByRole('heading', { name: 'Text mit Wissen vergleichen', level: 1 }).waitFor()
  assert.match(new URL(page.url()).pathname, /\/content\/compare$/)
  const field = page.getByLabel('Text oder Adresse deiner Seite')
  const compare = main.getByRole('button', { name: 'Vergleichen', exact: true })
  const said = main.locator('.cm-said')
  assert.ok(await compare.isDisabled())
  await screens('compare-empty')
  // One field for both. It says what it recognized, and nothing around it moves.
  const height = async () => (await main.locator('.cm-said').boundingBox())?.y
  const at = await height()
  await field.fill('garten.example/rosen')
  await said.getByText(/^Seite erkannt\./).waitFor()
  assert.equal(await height(), at)
  await field.fill('/rosen')
  await said.getByText(/^Seite erkannt\./).waitFor()
  await field.fill('https://fremd.example/rosen')
  await said
    .getByText('Das ist nicht deine Website. Hier gehen nur Seiten von garten.example.')
    .waitFor()
  assert.ok(await compare.isDisabled())
  assert.equal(await height(), at)
  await screens('compare-foreign')
  await field.fill(draft)
  await said.getByText(/^Text erkannt, 24 Wörter\./).waitFor()
  assert.equal(await height(), at)
  await compare.click()

  const left = main.getByRole('region', { name: 'Dein Text' })
  const right = main.getByRole('region', { name: 'Dein Wissen' })
  await right.getByRole('button', { name: /^Abweichungen \d$/ }).waitFor()
  const hits = right.locator('.cm-hits > li')
  assert.deepEqual(await left.locator('mark').allTextContents(), [
    ...['Gartennord', 'Drahtesel', 'billig', '29 €', 'Drahtesel'],
  ])
  assert.equal(await hits.count(), 5)
  // Each one shows both sides in words.
  const brand = hits.filter({ hasText: 'Name anders geschrieben' })
  assert.match(
    (await brand.innerText()).replace(/\s+/g, ' '),
    /Im Text Gartennord Im Wissen Garten Nord/,
  )
  await hits.filter({ hasText: 'Nie verwenden' }).getByText('billig', { exact: true }).waitFor()
  const number = hits.filter({ hasText: 'Andere Zahl' })
  assert.match(
    (await number.innerText()).replace(/\s+/g, ' '),
    /Im Text Unser Balkonset kostet ab 29 €\. Im Wissen Balkonset ab 39 €/,
  )
  await screens('compare-result')
  // A click on the right marks the place on the left, and the other way round.
  await number.locator('.cm-hit').click()
  assert.equal(await left.locator('mark[data-on]').count(), 1)
  assert.equal(await left.locator('mark[data-on]').textContent(), '29 €')
  await left.locator('mark').first().click()
  assert.equal(await brand.getAttribute('data-on'), 'true')

  // A figure is never replaced for anybody. Only its text or the knowledge can be changed.
  assert.equal(await number.getByRole('button', { name: 'Ersetzen' }).count(), 0)
  await number.getByRole('button', { name: 'Text ändern' }).waitFor()
  await number.getByRole('button', { name: 'Wissen ändern' }).waitFor()
  await visible('Zahlen entscheidest du selbst.')
  await brand.getByRole('button', { name: 'Ersetzen' }).click()
  await left.getByText('Willkommen bei Garten Nord, hier ist kein', { exact: false }).waitFor()
  assert.equal(await hits.count(), 4)
  await click('Rückgängig')
  assert.equal(await hits.count(), 5)
  await click('Alle 3 ersetzen')
  assert.equal(await hits.count(), 2)
  await click('Rückgängig')
  assert.equal(await hits.count(), 5)
  await click('Alle 3 ersetzen')
  await hits.filter({ hasText: 'billig' }).getByRole('button', { name: 'Passt so' }).click()
  assert.equal(await hits.count(), 1)

  // Changing the figure leads to its place in the text itself, headings and all.
  await number.getByRole('button', { name: 'Text ändern' }).click()
  const text = await field.inputValue()
  assert.equal(
    text,
    draft.replace('Gartennord', 'Garten Nord').replaceAll('Drahtesel', 'Fahrrad'),
    'the heading keeps its spelling',
  )
  assert.equal(
    await field.evaluate((area: HTMLTextAreaElement) =>
      area.value.slice(area.selectionStart, area.selectionEnd),
    ),
    '29 €',
  )
  await field.fill('Unser Balkonset kostet ab 39 €.')
  await compare.click()
  await visible('Passt zu deinem Wissen')
  // Leaving loses nothing.
  await back(page, 'Content')
  await click('Text prüfen')
  await visible('Passt zu deinem Wissen')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
  })
  await click('Text kopieren')
  await visible('Der Browser erlaubt das Kopieren nicht.')
  await click('Bearbeiten')
  assert.equal(await field.inputValue(), 'Unser Balkonset kostet ab 39 €.')
  await compare.click()
  await visible('Passt zu deinem Wissen')
  await switchTheme(page, 'dark')
  await screens('compare-fits-dark')
  p.clean()
})

await test('an own page is read from its address and only looked at', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens } = p
  const { a } = site.fixture
  const main = page.getByRole('main')
  const paragraphs = ['Willkommen im Laden.', 'Das Balkonset kostet ab 39 €.', 'Bis bald.']
  const address = 'https://garten.example/balkon'
  const day = Date.UTC(2026, 11, 20, 9)
  const answer: z.input<typeof PageComparison> = {
    check: {
      ...{ workspaceId: a, words: 9, passed: 1, total: 2, unmeasured: ['sentences'], findings: [] },
      address: { url: address, title: 'Balkonset', readAt: day },
      checks: [
        { check: 'title', passed: true, value: null, limit: null },
        { check: 'description', passed: false, value: null, limit: null },
      ],
      ...{ unproven: [], facts: 7, rules: [] },
      conflicts: [
        {
          ...{ paragraph: 2, quote: 'Das Balkonset kostet ab 39 €.', kind: 'number' as const },
          ...{ position: { start: 24, length: 2 }, replacement: null },
          fact: {
            ...{ documentId: randomUUID(), title: 'Preise', quote: 'Balkonset ab 44 €.' },
            updatedAt: day,
          },
        },
      ],
    },
    page: { url: address, title: 'Balkonset', readAt: day, paragraphs },
  }
  let refuse: ErrorCode | undefined = 'unavailable'
  const asked: unknown[] = []
  await page.route('**/content/check-address', async (route) => {
    asked.push(route.request().postDataJSON())
    const release = await page.locator('meta[name=cf-release]').getAttribute('content')
    await route.fulfill({
      status: refuse ? errorRules[refuse].status : 200,
      json: refuse
        ? {
            ...problemBody(refuse, randomUUID()),
            fields: [{ path: 'url', issue: asked.length === 2 ? 'no_readable_text' : 'page_timeout' }],
          }
        : PageComparison.parse(answer),
      headers: { 'X-Crawl-Release': release ?? '' },
    })
  })
  const view = site.origin + '/#/content?site=' + a + '&coView=compare'
  await page.goto(view)
  const field = page.getByLabel('Text oder Adresse deiner Seite')
  await field.fill('garten.example/balkon')
  await click('Vergleichen')
  await main
    .getByRole('alert')
    .getByText(/^Die Seite antwortet nicht\./)
    .waitFor()
  assert.equal(await field.inputValue(), 'garten.example/balkon')
  await screens('compare-page-error')
  await click('Erneut versuchen')
  await main
    .getByRole('alert')
    .getByText(/^Auf dieser Seite fehlt lesbarer Text/)
    .waitFor()
  assert.equal(await main.getByRole('button', { name: 'Erneut versuchen' }).count(), 0)
  await field.fill('garten.example/')
  await field.fill('garten.example/balkon')
  await click('Vergleichen')
  await main
    .getByRole('alert')
    .getByText(/^Die Seite antwortet nicht\./)
    .waitFor()
  refuse = undefined
  await click('Erneut versuchen')
  const left = main.getByRole('region', { name: 'Deine Seite' })
  await left.getByRole('link', { name: '/balkon' }).waitFor()
  assert.deepEqual(asked.at(-1), { url: address })
  assert.equal(await left.locator('mark').textContent(), '39 €')
  await visible('Auf der Seite')
  await main.getByRole('link', { name: 'Seite öffnen' }).waitFor()
  for (const name of ['Ersetzen', 'Text ändern', 'Rückgängig'])
    assert.equal(await main.getByRole('button', { name, exact: true }).count(), 0, name)
  await click('Aufbau 1 von 2')
  await visible('Meta-Beschreibung vorhanden')
  await screens('compare-page')

  // Reading a page takes the right to change content. A text can be compared by everybody.
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await page.goto(view)
  await page.reload()
  await field.fill('garten.example/balkon')
  await main.getByText(/^Seiten lesen darf nur, wer Content bearbeiten darf\./).waitFor()
  assert.ok(await main.getByRole('button', { name: 'Vergleichen', exact: true }).isDisabled())
  await click('Text einfügen')
  await field.fill('Willkommen im Laden.')
  await click('Vergleichen')
  await main.getByRole('region', { name: 'Dein Text' }).waitFor()
  p.clean()
})
