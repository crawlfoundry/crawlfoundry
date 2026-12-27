import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerSite } from '@crawlfoundry/core'
import { OverviewArea } from '@crawlfoundry/contracts/modules'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'

const phrases: [string, number][] = [
  ['rosen schneiden', 2400],
  ['rosen pflegen', 1900],
  ['winterrosen', 320],
]

await test('the overview grows from the first step to a board of cards and names what is missing once', async () => {
  const { providers, property } = googleFixture()
  await using p = await product(providers, () => 'fixture-gsc', undefined, { open: false })
  const { site, page, dialog, accept, screens } = p
  const { a, org, owner: person } = site.fixture
  const owner = await featureClient(site, 'owner')
  const fill = overviewFixture(site, owner)
  const board = page.locator('.ov-board')
  const card = (name: string) => board.getByRole('region', { name, exact: true })
  const setup = board.locator('.ov-setup')
  const names = () => setup.locator('li > strong').allTextContents()
  const cards = () => board.locator('.ov-tile h2').allTextContents()
  const primary = setup.locator('.btn.primary')
  const open = async (workspace: string = a) => {
    await page.goto(site.origin + '/#/uebersicht?site=' + workspace)
    await board.waitFor()
  }
  // Every row of cards ends at the same right edge, so no card leaves a hole beside it.
  const noHoles = async () => {
    const gaps = await board.locator('.ov-tiles, .ov-trends').evaluateAll((grids) =>
      grids.flatMap((grid) => {
        const right = grid.getBoundingClientRect().right
        const rows = new Map<number, number>()
        for (const child of grid.children) {
          const box = child.getBoundingClientRect()
          rows.set(Math.round(box.top), Math.max(rows.get(Math.round(box.top)) ?? 0, box.right))
        }
        return [...rows.values()].map((edge) => Math.round(right - edge))
      }),
    )
    assert.ok(
      gaps.every((gap) => Math.abs(gap) <= 1),
      'gaps ' + gaps.join(),
    )
  }

  // New: only the start list. The first step says why and carries the one main button.
  await open()
  await setup.getByRole('heading', { name: 'Womit möchtest du anfangen?' }).waitFor()
  assert.deepEqual(await names(), [
    'Site Audit',
    'Google-Suche',
    'Besucher',
    'Keywords',
    'Rankings',
    'Wettbewerber',
    'Backlinks',
    'KI-Sichtbarkeit',
  ])
  assert.equal(await board.locator('.ov-tile').count(), 0)
  assert.equal(await primary.count(), 1)
  // Hiding everything at once is only offered next to areas in use.
  assert.equal(await setup.getByRole('button', { name: 'Alle ausblenden', exact: true }).count(), 0)
  await screens('overview-new')
  await setup.getByRole('button', { name: 'Mit Google verbinden' }).click()
  await dialog.getByRole('heading', { name: 'Bei Google anmelden' }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await setup.getByRole('button', { name: 'Wettbewerber eintragen' }).click()
  await dialog.getByLabel('Domain', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  // Saving in the dialog of an area keeps the person on the overview.
  await setup.getByRole('button', { name: 'Keywords eintragen' }).click()
  await dialog.waitFor()
  await accept('Schließen')
  assert.match(page.url(), /\/w\/[^/]+$/)

  // Only keywords: one wide card with the search volumes, rankings become the next step.
  const ids = await fill.keywords(phrases, false)
  await open()
  assert.deepEqual(await cards(), ['Keywords'])
  await card('Keywords').getByRole('heading', { name: 'Höchstes Suchvolumen' }).waitFor()
  await card('Keywords').getByText('2.400').waitFor()
  assert.equal((await names())[0], 'Rankings')
  await setup.getByText(/Du hast 3 Keywords gespeichert/).waitFor()
  await setup.getByRole('heading', { name: 'Noch nicht eingerichtet' }).waitFor()
  await noHoles()
  await screens('overview-keywords')

  // Only an audit, first queued, then with its findings.
  const other = await registerSite(site.db, person, a, {
    domain: 'werkraum.example',
    organizationId: org,
    confirmed: true,
  })
  const finish = await fill.audit(other.workspaceId)
  await open(other.workspaceId)
  await card('Site Audit').getByText('Der Crawl startet gleich.').waitFor()
  assert.ok(!(await names()).includes('Site Audit'))
  await finish()
  await open(other.workspaceId)
  await card('Site Audit').getByRole('heading', { name: 'Häufigste Befunde' }).waitFor()
  assert.deepEqual(await cards(), ['Site Audit'])
  assert.equal((await names())[0], 'Google-Suche')
  await setup.getByText(/Der Audit kennt 2 Seiten/).waitFor()
  await noHoles()
  await screens('overview-audit')

  // Half of it: cards lead, the rest is one quiet block without a main button.
  await fill.connect('gsc', property)
  await (
    await fill.audit(a)
  )()
  await fill.competitor()
  await open()
  await card('Google-Suche').getByText('rosen pflegen').waitFor()
  assert.deepEqual(await cards(), ['Google-Suche', 'Site Audit', 'Keywords', 'Wettbewerber'])
  assert.deepEqual(await names(), ['Rankings', 'Besucher', 'Backlinks', 'KI-Sichtbarkeit'])
  assert.equal(await primary.count(), 0)
  assert.equal(await setup.locator('.ov-why').count(), 0)
  const height = async (name: string) => (await board.locator(name).boundingBox())?.height ?? 0
  assert.ok((await height('.ov-setup')) < (await height('.ov-tiles')))
  await noHoles()
  await screens('overview-half')

  // Everything: every area is a card and nothing is left to name.
  await fill.connect('ga4', '42')
  await fill.keywords(phrases, true)
  await fill.position(ids[0])
  await fill.visibility()
  await fill.links()
  await open()
  await card('Rankings').getByText('Platz 1').waitFor()
  assert.deepEqual(await cards(), [
    'Besucher',
    'Google-Suche',
    'Rankings',
    'Site Audit',
    'Keywords',
    'Wettbewerber',
    'KI-Sichtbarkeit',
    'Backlinks',
  ])
  assert.equal(await setup.count(), 0)
  await noHoles()
  await screens('overview-all')
  p.clean()
})

await test('the overview respects missing rights, a missing Google access and a failed read', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, dialog, screens } = p
  const { a } = site.fixture
  const board = page.locator('.ov-board')
  const setup = board.locator('.ov-setup')
  await page.goto(site.origin + '/#/uebersicht?site=' + a)

  // Without a Google access of the installation the step names what is missing first.
  await setup.getByRole('button', { name: 'Google-Zugang einrichten' }).click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // A failed read stays in its card. The area is not offered as if it were new.
  await page.route('**/keywords/search', (route) => route.fulfill({ status: 503 }))
  await page.goto(page.url())
  const card = board.getByRole('region', { name: 'Keywords', exact: true })
  await card.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  const names = await setup.locator('li > strong').allTextContents()
  assert.ok(!names.includes('Keywords') && !names.includes('Rankings'), names.join())
  await screens('overview-failed')
  await page.unroute('**/keywords/search')
  await card.getByRole('button', { name: 'Erneut versuchen' }).click()
  await card.waitFor({ state: 'detached' })
  await setup.getByText('Keywords', { exact: true }).waitFor()

  // A reader gets no start buttons, only who can help.
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await click('garten.example')
  await board.getByRole('heading', { name: 'Noch keine Daten' }).waitFor()
  assert.equal(await setup.count(), 0)
  assert.equal(await board.locator('.btn.primary').count(), 0)
  await screens('overview-reader')

  const owner = await featureClient(site, 'owner')
  await overviewFixture(site, owner).keywords(phrases, false)
  await page.goto(page.url())
  await board.getByRole('region', { name: 'Keywords', exact: true }).waitFor()
  assert.equal(await setup.count(), 0)
  p.clean()
})

await test('managers hide areas for the whole team and bring them back in the settings', async () => {
  await using p = await product()
  const { site, page, click, accept, dialog, screens } = p
  const { a } = site.fixture
  const board = page.locator('.ov-board')
  const setup = board.locator('.ov-setup')
  const names = () => setup.locator('li > strong').allTextContents()
  const gone = (name: string) =>
    setup.locator('li > strong', { hasText: name }).waitFor({ state: 'detached' })
  const overview = site.origin + '/#/uebersicht?site=' + a
  await page.goto(overview)

  // One area leaves at once, the focus stays on the list and the next step moves up.
  await setup.getByRole('button', { name: 'Site Audit für alle ausblenden' }).click()
  await gone('Site Audit')
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'UL')
  assert.equal((await names())[0], 'Google-Suche')
  assert.equal(await setup.locator('.btn.primary').count(), 1)

  // Data always wins: the hidden audit still becomes a card.
  const owner = await featureClient(site, 'owner')
  const fill = overviewFixture(site, owner)
  await (
    await fill.audit(a)
  )()
  await page.goto(page.url())
  await board.getByRole('region', { name: 'Site Audit', exact: true }).waitFor()
  await setup.getByRole('button', { name: 'Alle ausblenden', exact: true }).waitFor()
  await screens('overview-hide')
  await setup.getByRole('button', { name: 'Alle ausblenden', exact: true }).click()
  await dialog.getByText(/In den Website-Einstellungen/).waitFor()
  await accept('Abbrechen')
  assert.equal((await names()).length, 6)
  await setup.getByRole('button', { name: 'Alle ausblenden', exact: true }).click()
  await screens('overview-hide-all')
  await accept('Alle ausblenden')
  await setup.waitFor({ state: 'detached' })
  assert.deepEqual(await board.locator('.ov-tile h2').allTextContents(), ['Site Audit'])
  await page.reload()
  await board.getByRole('region', { name: 'Site Audit', exact: true }).waitFor()
  assert.equal(await setup.count(), 0)

  // The way back.
  await page.goto(site.origin + '/#/einstellungen?site=' + a + '&s=allgemein')
  const shown = page.getByRole('group', { name: 'Übersicht', exact: true })
  const panel = page.getByRole('form', { name: 'Übersicht', exact: true })
  await shown.getByText(/^\d+ Bereiche ausgeblendet$/).waitFor()
  const before = await shown.getByText(/ausgeblendet$/).innerText()
  await page.getByRole('button', { name: 'Übersicht ändern' }).click()
  const box = (name: string) => panel.getByRole('checkbox', { name, exact: true })
  assert.equal(await panel.getByRole('button', { name: 'Speichern' }).isDisabled(), true)
  assert.equal(await box('Rankings').isChecked(), false)
  await box('Rankings').check()
  await box('Backlinks').check()
  await screens('overview-areas')
  await panel.getByRole('button', { name: 'Speichern' }).click()
  await panel.waitFor({ state: 'detached' })
  await shown.getByText(`${Number.parseInt(before) - 2} Bereiche ausgeblendet`).waitFor()
  await page.goto(overview)
  await setup.waitFor()
  assert.deepEqual(await names(), ['Rankings', 'Backlinks'])

  // Someone who may set up areas but not manage the website sees no way to hide them.
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('editor')
  await click('Demo öffnen')
  await click('garten.example')
  await setup.waitFor()
  assert.deepEqual(await names(), ['Rankings', 'Backlinks'])
  assert.equal(await setup.getByRole('button', { name: /ausblenden/ }).count(), 0)
  p.clean()
})

await test('a new website with every area hidden leads to the choice of areas', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, screens } = p
  const { a } = site.fixture
  const owner = await featureClient(site, 'owner')
  await ok(await owner.call('settings/overview', { hide: OverviewArea.options, show: [] }))
  await page.goto(site.origin + '/#/uebersicht?site=' + a)
  const board = page.locator('.ov-board')
  await board.getByRole('heading', { name: 'Alle Bereiche sind ausgeblendet' }).waitFor()
  await screens('overview-all-hidden')
  await board.getByRole('link', { name: 'Bereiche auswählen' }).click()
  await page.getByRole('group', { name: 'Übersicht', exact: true }).waitFor()
  p.clean()
})
