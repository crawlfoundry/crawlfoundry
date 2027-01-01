import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { LinkMarksChanged } from '@crawlfoundry/contracts/link-insights'
import { LinkTasksOpened } from '@crawlfoundry/contracts/agent/backlinks'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

await test('chances: missing, lost and own pages open beside the list and become tasks', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const start = site.origin + '/#/backlinks?site=' + ws
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  const side = page.locator('.ln-side')

  // Links alone: whom to compare with is asked first, and the lost domains work already.
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  await page.goto(start + '&blView=chances')
  await visible('Noch keine Wettbewerber')
  // The tab leads with its own question, so the button in the head stays quiet.
  await page.locator('.page-actions').getByRole('button', { name: 'Daten holen' }).waitFor()
  assert.equal(await page.locator('.page-actions .btn.primary').count(), 0)
  const choose = page.locator('.ln-panel').getByRole('button', { name: 'Wettbewerber wählen' })
  await choose.waitFor()
  await verifyLayout(page, 'chances without competitors')

  const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
  await confirmRivals(rivals)
  // Competitors without their links: the package is offered in place.
  await page.reload()
  await visible('Welche Domains dir fehlen')
  await page.locator('.ln-panel').getByRole('button', { name: 'Daten holen' }).click()
  const pack = dialog.locator('.ln-pack').filter({ hasText: '3 Wettbewerber' })
  await pack.waitFor()
  assert.ok(await pack.getByRole('checkbox').isChecked())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { gaps: true })
  await page.reload()
  await rows.first().waitFor()
  await verifyLayout(page, 'chances')
  await accessibility(page)
  // Every competitor keeps one colour in the table and in the list.
  const table = page.getByRole('region', { name: 'Du und dein Wettbewerb' })
  const colours = (scope: typeof table) =>
    scope
      .locator('i[class*="ln-t-"]')
      .evaluateAll((marks: Element[]) => marks.map((mark) => /ln-t-\w+/.exec(mark.className)?.[0]))
  const named = (await colours(table)).slice(1)
  assert.equal(new Set(named).size, 3)
  assert.deepEqual(await colours(rows.first()), named)

  // How many competitors a domain links to filters the list.
  const chips = page.locator('.ln-chips').getByRole('button')
  await chips.filter({ hasText: 'Bei allen 3' }).click()
  await page.waitForURL(/filter=every/)
  await page.getByText('1 bis 10 von 12').waitFor()
  // The file holds every page of what the list shows, after the check of all competitors.
  const saving = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exportieren' }).click()
  const missing = (await readFile(await (await saving).path(), 'utf8')).trim().split(/\r?\n/)
  assert.match(missing[0]!, /Domain.*Autorität.*Verlinkt.*Links.*Spam.*Zuerst gesehen/)
  assert.equal(missing.length, 13)
  assert.ok(missing.slice(1).every((line) => rivals.every((rival) => line.includes(rival))))
  await rows.first().getByRole('checkbox').check()
  const checked = page.waitForResponse((r) => (r.request().postData() ?? '').includes('"linkGaps"'))
  await page
    .getByRole('region', { name: 'Auswahl' })
    .getByRole('button', { name: 'Adressen kopieren' })
    .click()
  const { allowed } = (await (await checked).json()) as { allowed: boolean }
  assert.equal(allowed, true)
  await rows.first().getByRole('checkbox').uncheck()
  await chips.filter({ hasText: /^Alle/ }).click()
  await page.getByText('1 bis 10 von 24').waitFor()
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('luecke-2')
  await page.waitForURL(/find=luecke-2/)
  await page.waitForFunction(() => document.querySelectorAll('.ln-panel tbody tr').length === 6)
  const search = page.getByRole('searchbox', { name: 'Suchen' })
  await search.fill('x'.repeat(201))
  await visible('Kürze die Suche auf 200 Zeichen.')
  assert.equal(await search.inputValue(), 'x'.repeat(201))
  assert.equal(new URL(page.url()).searchParams.get('find'), 'luecke-2')
  await search.fill('gibtesnicht')
  await visible('Kein Treffer')
  await page.getByRole('button', { name: 'Filter löschen' }).click()
  await rows.nth(9).waitFor()

  // A row opens beside the list. Remembered it stays, ignored it leaves.
  const first = await rows.first().locator('[data-row]').getAttribute('data-row')
  assert.ok(first)
  await rows.first().click()
  await side.waitFor()
  assert.equal(await side.getAttribute('aria-label'), first)
  for (const rival of rivals) await side.locator('.ln-linked').getByText(rival).waitFor()
  await verifyLayout(page, 'opened chance')
  await accessibility(page)
  const marked = () =>
    page
      .waitForResponse((r) => r.url().endsWith('/backlinks/mark') && r.ok())
      .then(async (r) => LinkMarksChanged.parse(await r.json()))
  const remembered = marked()
  await side.getByRole('button', { name: 'Merken' }).click()
  await remembered
  await side.getByRole('button', { name: 'Nicht mehr merken' }).waitFor()
  const opened = () =>
    page
      .waitForResponse((r) => /\/backlinks\/tasks\/(?:gaps|lost)$/.test(r.url()) && r.ok())
      .then(async (r) => LinkTasksOpened.parse(await r.json()).tasks)
  const task = opened()
  await side.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  assert.equal((await task).length, 1)
  await visible('Aufgabe angelegt')
  await rows.nth(1).click()
  const second = await side.getAttribute('aria-label')
  assert.ok(second && second !== first)
  const ignored = marked()
  await side.getByRole('button', { name: 'Ignorieren' }).click()
  await ignored
  await side.waitFor({ state: 'detached' })
  await page.locator(`[data-row="${second}"]`).waitFor({ state: 'detached' })
  await page.locator(`[data-row="${first}"]`).waitFor()

  // Several at once.
  await rows.nth(1).getByRole('checkbox').check()
  await rows.nth(2).getByRole('checkbox').check()
  const picked = page.getByRole('region', { name: 'Auswahl' })
  await picked.getByText('2 ausgewählt').first().waitFor()
  const several = opened()
  await picked.getByRole('button', { name: /Aufgabe/ }).click()
  assert.equal((await several).length, 2)
  await picked.waitFor({ state: 'detached' })

  // Lost domains.
  const kinds = page.getByRole('group', { name: 'Art der Chance' })
  await kinds.getByRole('button', { name: /^Zurückholen/ }).click()
  await page.waitForURL(/\/backlinks\/opportunities\/lost/)
  await rows.first().waitFor()
  const back = opened()
  await rows.first().getByRole('button', { name: 'Aufgabe', exact: true }).click()
  assert.equal((await back).length, 1)
  await rows.first().click()
  await side.locator('.ln-cards li, .ln-void').first().waitFor()
  await verifyLayout(page, 'opened lost domain')
  await page.keyboard.press('Escape')
  await side.waitFor({ state: 'detached' })

  // Own pages that answer with an error although others link to them.
  await kinds.getByRole('button', { name: /^Eigene Seiten/ }).click()
  await page.waitForURL(/\/backlinks\/opportunities\/pages/)
  await rows.first().getByText('Links laufen ins Leere').waitFor()
  // The file of the page head holds what the list shows.
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exportieren' }).click()
  const file = await readFile(await (await download).path(), 'utf8')
  assert.match(file, /Seite.*Grund.*Klicks/)
  assert.ok(file.includes('Links laufen ins Leere'))
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /tasks/.test(r.url()))
  await rows.first().getByRole('button', { name: 'Weiterleitung anlegen' }).click()
  assert.ok((await created).ok())
  await visible('Aufgabe angelegt')
  await rows.first().click()
  await side.locator('.ln-cards li').first().waitFor()
  await verifyLayout(page, 'opened own page')
  await accessibility(page)
  p.clean()
})

await test('an earlier day separates lost domains from current losses and competitor gaps', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { gaps: true })
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blView=chances')
  const kinds = page.getByRole('group', { name: 'Art der Chance' })
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  await rows.first().getByRole('checkbox').waitFor()
  await kinds.getByRole('button', { name: /^Zurückholen/ }).click()
  await page.waitForURL(/\/backlinks\/opportunities\/lost/)
  await rows.first().getByRole('checkbox').waitFor()
  await page.getByRole('button', { name: /Stände ansehen/ }).click()
  const earlier = page.waitForResponse((response) => {
    if (!response.url().endsWith('/backlinks/table') || !response.ok()) return false
    const body = response.request().postDataJSON() as { at?: string; filter?: string }
    return !!body.at && body.filter === 'lost'
  })
  await dialog.locator('.bl2-history li button').last().click()
  await earlier
  await page.getByText('Keine verlorenen Domains in dieser Liste').waitFor()
  await kinds.getByRole('button', { name: /^Fehlende Domains/ }).click()
  await page.getByText('Wechsle zum neuesten Stand, um fehlende Domains zu sehen.').waitFor()
  assert.ok(await page.getByRole('button', { name: 'Exportieren' }).isDisabled())
  await page.getByTitle('Zum neuesten Stand').click()
  await rows.first().getByRole('checkbox').waitFor()
  p.clean()
})

await test('own pages include all 101 broken targets in the count, search and file', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [], { large: true })
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blView=chances&blWin=pages')
  await page.getByText('1 bis 10 von 101').waitFor()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exportieren' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.equal(csv.trim().split(/\r?\n/).length, 102)
  assert.ok(csv.includes('/missing-100'))
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('missing-100')
  await page.locator('.ln-table tbody').getByText('/missing-100', { exact: true }).waitFor()
  const filtered = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exportieren' }).click()
  const lines = (await readFile(await (await filtered).path(), 'utf8')).trim().split(/\r?\n/)
  assert.equal(lines.length, 2)
  assert.match(lines[1]!, /\/missing-100/)
  p.clean()
})
