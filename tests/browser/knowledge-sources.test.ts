import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KnowledgeSelection, Stored, documentPage, type Note } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('knowledge separates sources by scope and builds a local brief only from selected current entries', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const root = site.origin + '/#/wissen?site=' + site.fixture.a + '&status=note'
  const main = page.getByRole('main')
  const action = (name: string) => main.getByRole('button', { name, exact: true })
  const box = (name: string) => main.getByRole('checkbox', { name: name + ' auswählen', exact: true })
  const combo = (name: string) => main.getByRole('combobox', { name, exact: true })
  const field = (name: string) => main.getByLabel(name, { exact: true })
  const date = new Date().toISOString().slice(0, 10)
  const create = async (title: string, values: Partial<Note>) =>
    Stored.parse(
      await ok(
        await owner.call('documents/save', {
          title,
          id: randomUUID(),
          version: null,
          maximumCents: 0,
          body: {
            kind: 'note',
            category: 'offer',
            chamber: 'client',
            origin: '/katalog',
            tags: [],
            content: title + ' privat',
            reviewed: true,
            ...values,
          },
        }),
      ),
    )
  const current = await create('Gartenaktion', {
    validFrom: date,
    validUntil: date,
    tags: ['Sommerware'],
  })
  await create('Auslaufmodell', { validUntil: '2001-12-31' })
  await create('Sortiment 2200', { validFrom: '2200-01-01' })
  await create('Entwurf', { reviewed: false, origin: null })
  const alternative = await create('Anderer Betrieb', {
    chamber: 'competitor',
    content: 'Fremdes Angebot <b>HTML</b>',
  })
  const reads: string[] = []
  const selections: unknown[] = []
  page.on('request', (req) => {
    if (req.url().includes('/documents/note/')) reads.push(req.url().split('/').at(-1) ?? '')
    if (req.url().endsWith('/documents/briefing')) selections.push(req.postDataJSON())
  })
  await page.goto(root)
  await action('Gartenaktion').waitFor()
  await visible('Abgelaufen')
  await visible('Noch nicht gültig')
  await click('Filter')
  await combo('Kategorie').selectOption('offer')
  await combo('Bereich').selectOption('client')
  await combo('Prüfung und Gültigkeit').selectOption('ready')
  await field('Quelle oder Schlagwort').fill('Sommerware')
  await action('Gartenaktion').waitFor()
  assert.equal(await main.getByRole('row').count(), 2)
  assert.ok(!page.url().includes('Sommerware'))
  assert.ok(
    !(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes('Sommerware'),
  )
  await click('Zurücksetzen')
  await action('Auslaufmodell').waitFor()
  await click('Quellen')
  await click('Filter')
  await field('Quelle oder Schlagwort').fill('Sommerware')
  await action('/katalog').waitFor()
  assert.equal(await action('/katalog').count(), 1)
  await field('Quelle oder Schlagwort').clear()
  await click('Filter')
  const group = main
    .getByRole('row')
    .filter({ hasText: 'Eigene Website' })
    .filter({ hasText: '/katalog' })
  const source = group.getByRole('button', { name: '/katalog' })
  await source.click()
  assert.equal(await action('/katalog').count(), 2)
  // The entries of a source open beside the list and leave every row in its place.
  const pane = main.getByRole('region', { name: '/katalog' })
  await pane.getByRole('button', { name: 'Gartenaktion', exact: true }).waitFor()
  assert.equal(await action('Anderer Betrieb').count(), 0)
  const list = await main.getByRole('table').boundingBox()
  const beside = await pane.boundingBox()
  assert.ok(list && beside && beside.x >= list.x + list.width - 1 && beside.y <= list.y + 1)
  const cell = main.getByRole('cell', { name: 'Eigene Website', exact: true }).first()
  const words = await cell.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return { lines: range.getClientRects().length, right: range.getBoundingClientRect().right }
  })
  assert.ok(words.lines === 1 && words.right <= beside.x, 'the narrow list keeps its words')
  await screens('knowledge-sources')
  await page.setViewportSize({ width: 375, height: 900 })
  assert.equal(await main.getByRole('table').isVisible(), false)
  await pane.getByRole('button', { name: 'Zurück' }).click()
  await pane.waitFor({ state: 'detached' })
  const scope = main.getByRole('columnheader', { name: 'Bereich' })
  const bounds = await scope.boundingBox()
  assert.ok(bounds && bounds.width > 100)
  await page.setViewportSize({ width: 1440, height: 940 })
  await source.click()
  await pane.getByRole('button', { name: 'Schließen' }).click()
  await main.getByRole('columnheader', { name: 'Geändert' }).waitFor()
  assert.equal(await pane.count(), 0)
  await click('Nutzung')
  await box('Gartenaktion').waitFor()
  for (const name of ['Auslaufmodell', 'Sortiment 2200', 'Entwurf'])
    assert.ok(await box(name).isDisabled())
  assert.ok(await action('Auswahl ansehen').isDisabled())
  await box('Gartenaktion').check()
  await box('Anderer Betrieb').check()
  await screens('knowledge-usage')
  assert.deepEqual(reads, [])
  assert.deepEqual(selections, [])
  await click('Auswahl ansehen')
  await visible('Vorschau kopieren')
  const preview = main.locator('pre')
  const text = await preview.innerText()
  assert.deepEqual(reads, [])
  assert.equal(selections.length, 1)
  const selection = KnowledgeSelection.parse(selections[0])
  assert.equal(selection.workspaceId, site.fixture.a)
  assert.deepEqual(
    selection.entries.map((entry) => entry.id).sort(),
    [current.id, alternative.id].sort(),
  )
  assert.match(
    text,
    /EIGENE WEBSITE[\s\S]+Gartenaktion privat[\s\S]+WETTBEWERBER[\s\S]+Fremdes Angebot <b>HTML<\/b>/,
  )
  assert.match(text, /Sommerware/)
  assert.match(text, /\/katalog/)
  assert.doesNotMatch(text, /Auslaufmodell|Sortiment 2200|Entwurf/)
  assert.equal(await preview.locator('b').count(), 0)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (value: string) => {
          document.documentElement.dataset.testClipboard = value
          return Promise.resolve()
        },
      },
    })
  })
  await click('Vorschau kopieren')
  await visible('Kopiert')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.testClipboard), text)
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await visible('Copy preview')
  assert.equal(await main.getByText('Copied', { exact: true }).count(), 0)
  assert.match(await preview.innerText(), /OWN WEBSITE[\s\S]+COMPETITOR/)
  await screens('knowledge-preview')
  await click('Change selection')
  await click('Clear selection')
  assert.ok(await action('Preview selection').isDisabled())
  await switchTheme(page, 'light')
  await switchLanguage(page, 'DE')

  await click('Entwurf')
  await click('Als geprüft markieren')
  await visible('Geprüft')
  await click('Prüfung zurücknehmen')
  await visible('Ungeprüft')
  await click('Bearbeiten')
  await combo('Kategorie').selectOption('rule')
  await combo('Bereich').selectOption('industry')
  await field('Gültig ab').fill('2026-03-15')
  await field('Gültig bis').fill('2026-03-14')
  await main.getByRole('alert').waitFor()
  assert.ok(await action('Speichern').isDisabled())
  await field('Gültig bis').fill('2200-03-15')
  const check = field('Ich habe den Inhalt geprüft.')
  await check.check()
  await field('Gültig ab').fill('2000-03-15')
  assert.equal(await check.isChecked(), false)
  await check.check()
  await click('Speichern')
  await visible('Branche')
  await visible('Richtlinie')
  await visible('Geprüft')
  await page.reload()
  await click('Bearbeiten')
  assert.equal(await field('Gültig ab').inputValue(), '2000-03-15')
  assert.equal(await field('Gültig bis').inputValue(), '2200-03-15')
  assert.equal(await combo('Kategorie').inputValue(), 'rule')
  assert.equal(await combo('Bereich').inputValue(), 'industry')
  await combo('Bereich').selectOption('client')
  assert.equal(await check.isChecked(), false)
  await check.check()
  await field('Titel').fill('Titel geändert')
  assert.equal(await check.isChecked(), false)
  await check.check()
  await field('Schlagwörter (optional, eins pro Zeile)').fill('Service')
  assert.equal(await check.isChecked(), false)
  await click('Abbrechen')
  await p.accept('Verwerfen')
  await visible('Richtlinie')
  const response = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(response.ok())
  await page.reload()
  await visible('Du hast Lesezugriff.')
  assert.equal(await action('Prüfung zurücknehmen').count(), 0)
  p.clean()
})

await test('a change while loading a multi-page selection discards the entire brief', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible } = p
  const owner = await featureClient(site, 'owner')
  const body: Note = {
    kind: 'note',
    reviewed: true,
    chamber: 'client',
    tags: [],
    origin: '/shop',
    content: 'Private',
  }
  for (let i = 0; i <= documentPage; i++) {
    await ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        title: 'Source ' + i,
        version: null,
        maximumCents: 0,
        body,
      }),
    )
  }
  const pages: number[] = []
  const batches: KnowledgeSelection[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/documents/browse')) {
      const request = req.postDataJSON() as { kind: string; page: number }
      if (request.kind === 'note') pages.push(request.page)
    }
    if (req.url().endsWith('/documents/briefing'))
      batches.push(KnowledgeSelection.parse(req.postDataJSON()))
  })
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a + '&status=usage')
  const main = page.getByRole('main')
  const checks = main.getByRole('checkbox')
  await checks.nth(documentPage - 1).waitFor()
  assert.deepEqual(pages, [1])
  for (const box of await checks.all()) await box.check()
  await click('Weiter')
  await checks.nth(1).waitFor({ state: 'detached' })
  await checks.first().check()
  assert.deepEqual(pages, [1, 2])
  assert.equal(batches.length, 0)
  await click('Auswahl ansehen')
  await visible('Vorschau kopieren')
  assert.deepEqual(
    batches.map((q) => q.entries.length),
    [documentPage, 1],
  )
  assert.equal((await main.locator('pre').innerText()).match(/Private/g)?.length, documentPage + 1)
  assert.ok(batches[1]?.revision !== undefined)
  await click('Auswahl ändern')
  const last = batches[1]?.entries[0]
  assert.ok(last)
  let changed = false
  await page.route('**/documents/briefing', async (route) => {
    const query = KnowledgeSelection.parse(route.request().postDataJSON())
    if (!changed && query.entries[0]?.id === last.id) {
      changed = true
      await ok(
        await owner.call('documents/save', {
          id: last.id,
          version: last.version,
          title: 'Changed',
          body,
          maximumCents: 0,
        }),
      )
    }
    await route.continue()
  })
  await click('Auswahl ansehen')
  // The live workspace refresh may clear this view before the 409 arrives.
  await main
    .getByRole('alert')
    .or(main.getByRole('button', { name: 'Auswahl ansehen', disabled: true }))
    .first()
    .waitFor()
  assert.equal(changed, true)
  assert.ok(batches.length >= 4)
  assert.equal(await main.locator('pre').count(), 0)
  assert.equal(await main.getByRole('button', { name: 'Vorschau kopieren' }).count(), 0)
  p.clean()
})
