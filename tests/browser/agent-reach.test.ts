// Where programs and keys work: one tree with organization, client and website, and one switch
// per connection. The switch never lies about what the server lets through.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CreatedConnection } from '@crawlfoundry/contracts/agent/connections'
import { accessibility } from './checks.ts'
import { connections, fits, looks, manySites, still } from './agents.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const keys = '/o/studio-nord/settings/agents/keys'

await test('a switch turns a place on and off, for everything below it and for later websites', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, visible } = p
  await using many = await manySites(p)
  const { garden } = many.customers
  const api = await connections(p)
  const all = await api.create({ label: 'Wochenbericht', selection: 'allIncludingFuture' })
  const some = await api.create({
    label: 'Shopabgleich',
    selection: 'selected',
    sites: ['garten.example', 'pflanzen.example', 'radhaus.example'].map(many.site),
  })
  const former = await api.create({
    label: 'Altes Skript',
    customerId: garden,
    sites: [many.site('garten.example')],
  })
  // What a key really reaches.
  const reaches = async ({ token, resource }: CreatedConnection) => {
    const answer = await fetch(resource + '/sites', { headers: { authorization: 'Bearer ' + token } })
    assert.equal(answer.status, 200)
    const { data } = (await answer.json()) as { data: { items: { domain: string }[] } }
    return data.items.map(({ domain }) => domain).sort()
  }

  await page.goto(site.origin + keys)
  const tree = page.getByRole('navigation', { name: 'Gilt für' })
  const go = (name: string) => tree.getByRole('button', { name: new RegExp('^' + name) }).click()
  const row = (name: string) => {
    const box = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: 'Aktionen für ' + name }) })
    const control = box.locator('.switch')
    return {
      control,
      async shows(on: 'true' | 'false' | 'mixed', text: string) {
        await box.locator('.ru-reach').getByText(text, { exact: true }).waitFor()
        assert.equal(await control.getAttribute('aria-checked'), on, `${name}: ${text}`)
      },
    }
  }
  // The switch moves at once, the server follows.
  const turn = async (control: ReturnType<typeof row>['control']) => {
    const saved = page.waitForResponse((r) => r.url().endsWith('/change'))
    await control.click()
    assert.equal((await saved).status(), 200)
  }
  const week = row('Wochenbericht')
  const shop = row('Shopabgleich')
  const old = row('Altes Skript')
  await week.shows('true', 'Überall, auch künftige Websites')
  // The middle: on for some and off for others, with the count below and a reason on hover.
  await shop.shows('mixed', 'Auf 3 von 9 Websites')
  await old.shows('mixed', 'Auf 1 von 9 Websites')
  await shop.control.hover()
  await visible('Auf manchen Websites an, auf anderen aus. Ein Klick schaltet alle ein, auch künftige.')
  await page.mouse.move(0, 0)
  await looks(page, 'tree')
  const places = await still(page, ['.tb-grid', '.tb-list', '.ru >> nth=0', '.ru >> nth=2'])

  // One client: what comes from above is only outlined.
  await go('gartenbau.example')
  await week.shows('true', 'Gilt überall, also auch hier')
  assert.equal(await week.control.getAttribute('data-inherited'), 'true')
  await shop.shows('mixed', 'Auf 2 von 4 Websites')
  await places.check('a client')
  await looks(page, 'tree-client')
  // One website: on, undone and on again.
  await go('teichbau\\.example')
  await shop.shows('false', 'Kein Zugriff')
  await turn(shop.control)
  await shop.shows('true', 'Einzeln eingeschaltet')
  await visible('Shopabgleich: 4 Websites, von 2 Kunden')
  assert.ok((await reaches(some)).includes('teichbau.example'))
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await shop.shows('false', 'Kein Zugriff')
  await visible('Shopabgleich: 3 Websites, von 2 Kunden')
  assert.deepEqual(await reaches(some), ['garten.example', 'pflanzen.example', 'radhaus.example'])
  await places.check('a website')
  // An exception from everywhere.
  await turn(week.control)
  await week.shows('false', 'Hier ausgeschaltet, sonst überall')
  await looks(page, 'tree-exception')
  assert.ok(!(await reaches(all)).includes('teichbau.example'))
  await go('Alle Websites')
  await week.shows('true', 'Überall außer teichbau.example')
  assert.equal((await reaches(all)).length, 8)
  // The whole client brings its later websites along.
  await go('gartenbau.example')
  await turn(shop.control)
  await shop.shows('true', 'Ganzer Kunde, auch künftige Websites')
  await many.add(garden, 'neue-beete.example')
  assert.ok((await reaches(some)).includes('neue-beete.example'))

  // Off for everything asks where it may still work.
  await page.reload()
  await go('Alle Websites')
  await week.control.click()
  const where = page.getByRole('dialog', { name: 'Wo arbeitet Wochenbericht?' })
  assert.ok(await where.getByRole('radio', { name: /^Nur ausgewählte/ }).isChecked())
  await where.getByRole('button', { name: 'Ganz trennen' }).waitFor()
  await where.getByRole('searchbox').fill('morgen')
  await where.getByRole('switch', { name: 'Café Morgenrot' }).click()
  await where.getByText('2 von 10 Websites an').waitFor()
  await fits(page, 'the reach')
  await looks(page, 'reach-window', 'dialog[open]')
  await where.getByRole('button', { name: 'Übernehmen' }).click()
  await where.waitFor({ state: 'hidden' })
  await week.shows('mixed', 'Auf 2 von 10 Websites')
  assert.deepEqual(await reaches(all), ['cafe-morgenrot.example', 'roesterei.example'])

  // A connection from before stays with its client and says how to get further.
  await old.control.click()
  await dialog.getByText('Altes Skript arbeitet nur für einen Kunden').waitFor()
  await fits(page, 'a connection of one client')
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  // Without its last website it would be over, so that is a question.
  await go('gartenbau.example')
  await go('garten\\.example')
  await old.control.click()
  await dialog.getByText(/^Das ist die letzte Website von Altes Skript\./).waitFor()
  await dialog.getByRole('button', { name: 'Behalten' }).click()
  await old.shows('true', 'Einzeln eingeschaltet')
  assert.deepEqual(await reaches(former), ['garten.example'])

  // Somebody else changed the same key meanwhile. Nothing of it gets lost.
  await go('Radhaus Nord')
  await shop.shows('mixed', 'Auf 1 von 2 Websites')
  await api.change(some.connection.id, { removeSites: [many.site('radhaus.example')] })
  await shop.control.click()
  await visible('Inzwischen hat sich etwas geändert')
  await shop.shows('false', 'Kein Zugriff')
  assert.ok(!(await reaches(some)).includes('radverleih.example'))
  p.clean()
})

await test('a phone reaches every place in one window, and the tree finds and explains', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog } = p
  await using many = await manySites(p)
  const api = await connections(p)
  await api.create({ label: 'Wochenbericht', selection: 'allIncludingFuture' })
  await api.create({
    label: 'Shopabgleich',
    selection: 'selected',
    sites: [many.site('radhaus.example')],
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(site.origin + keys)
  const place = page.locator('.tb-pick')
  await place.getByText('Alle Websites').waitFor()
  await place.click()
  await fits(page, 'places')
  await page.setViewportSize({ width: 390, height: 844 })
  await dialog.getByRole('button', { name: 'Websites von Radhaus Nord' }).click()
  const inside = await still(page, ['dialog[open]'])
  await dialog.getByRole('button', { name: /^radhaus\.example/ }).waitFor()
  await inside.check('the websites of a client')
  await accessibility(page, 'dialog[open]')
  await dialog.getByRole('button', { name: /^radhaus\.example/ }).click()
  await dialog.waitFor({ state: 'hidden' })
  await place.getByText('radhaus.example').waitFor()
  await place.getByText('Radhaus Nord').waitFor()
  await page.getByText('Einzeln eingeschaltet').waitFor()
  await looks(page, 'tree-phone')

  // The search opens the clients it found. Each place names who may work there.
  const tree = page.getByRole('navigation', { name: 'Gilt für' })
  await tree.getByRole('searchbox').fill('radver')
  const found = tree.getByRole('button', { name: /^radverleih\.example/ })
  await found.waitFor()
  assert.equal(await tree.getByRole('button', { name: /^Gartenbau/ }).count(), 0)
  await found.getByTitle('Darf hier arbeiten: Wochenbericht').hover()
  await page.getByText('Darf hier arbeiten: Wochenbericht', { exact: true }).last().waitFor()
  await tree.getByRole('searchbox').fill('nirgends')
  await tree.getByText('Nichts gefunden').waitFor()
  await tree.getByRole('searchbox').fill('')
  // The keyboard walks the same way.
  await tree.getByRole('button', { name: /^Café Morgenrot/ }).focus()
  await page.keyboard.press('Enter')
  await page.getByText('Gilt für alle 2 Websites dieses Kunden und alle künftigen.').waitFor()
  await page
    .getByRole('checkbox', { name: 'Shopabgleich' })
    .or(page.getByRole('switch', { name: 'Shopabgleich' }))
    .focus()
  await page.keyboard.press('Space')
  await page.getByText('Ganzer Kunde, auch künftige Websites').waitFor()

  await page.goto(site.origin + '/o/studio-nord/settings/agents/keys')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await page.getByText('On 3 of 9 websites').waitFor()
  await looks(page, 'tree-en-dark')
  p.clean()
})
