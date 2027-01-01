// The field in the top bar: what it finds, how it works without a mouse, what it says when
// something fails, and that the page below it never moves.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { accessibility, verifyLayout } from './checks.ts'
import { withComponent } from './component-page.ts'
import { measured } from './head-measure.ts'
import { furnished } from './head-pages.ts'

const parts = (page: Page) => {
  const area = page.locator('.top-search')
  return {
    field: area.getByRole('combobox', { name: 'Suchen', exact: true }),
    list: area.locator('.search-list'),
    options: area.getByRole('option'),
    group: (name: string) => area.getByRole('group', { name, exact: true }).getByRole('option'),
    chosen: () => area.getByRole('option', { selected: true }).allInnerTexts(),
    said: area.getByRole('status').last(),
  }
}

await test('the field finds, opens and forgets, and the page stays in place', async (t) => {
  await using p = await furnished()
  const { page, site, home, address, clean } = p
  const keyword = address('/o/$org/w/$ws/keywords/k/$phrase')
  const { field, list, options, group, said } = parts(page)
  const chosen = async () => (await parts(page).chosen()).map((text) => text.replace(/\s+/g, ' '))
  const searches = '**/api/v1/workspaces/*/search'
  await page.goto(site.origin + home)
  await page.locator('main .page-bar').waitFor()
  // The page only trusts answers of its own release.
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const headers = { 'X-Crawl-Release': release }

  await t.test('empty it offers the question first and the most used places', async () => {
    const before = await measured(page)
    await field.click()
    await group('Häufige Ziele').first().waitFor()
    assert.equal(await group('Zuletzt').count(), 0)
    // The chat is off here. The operator can connect a model for it.
    await options.first().getByText('einrichten').waitFor()
    assert.match(await options.first().innerText(), /^Mit KI fragen\s+einrichten$/)
    assert.deepEqual(await group('Häufige Ziele').allInnerTexts(), [
      'Action Center\nDiese Website',
      'Rankings\nMonitoring',
      'Site Audit\nDiese Website',
      'Keyword-Recherche\nRecherche',
    ])
    assert.equal(await field.getAttribute('aria-activedescendant'), null)
    assert.deepEqual(await measured(page), before)
    await accessibility(page)
  })

  await t.test('groups, arrow keys and Enter', async () => {
    await field.fill('rosen')
    await group('Keywords').first().waitFor()
    // The question, nine matches and the way to all of them.
    assert.ok((await options.count()) <= 11)
    // The first match is chosen below the question, the arrows go round.
    const all = (await options.allInnerTexts()).map((text) => text.replace(/\s+/g, ' '))
    assert.match(all[0] ?? '', /^„rosen“ mit KI fragen/)
    assert.deepEqual(await chosen(), all.slice(1, 2))
    await field.press('ArrowUp')
    assert.deepEqual(await chosen(), all.slice(0, 1))
    await field.press('ArrowUp')
    assert.deepEqual(await chosen(), all.slice(-1))
    await field.press('ArrowDown')
    await field.fill('rosen pfl')
    const row = group('Keywords').filter({ hasText: 'rosen pflegen' })
    await row.waitFor()
    await said.getByText('2 Vorschläge', { exact: true }).waitFor()
    assert.equal(await field.getAttribute('aria-activedescendant'), await row.getAttribute('id'))
    assert.deepEqual(await row.locator('b').allInnerTexts(), ['rosen', 'pfl'])
    await accessibility(page)
    await field.press('Enter')
    await page.waitForURL((url) => url.pathname === keyword)
    assert.equal(await field.inputValue(), '')
    assert.equal(await list.count(), 0)
    // The title of the new page is read next.
    await page.waitForFunction(() => document.activeElement?.tagName === 'H1')
  })

  await t.test('a click opens a page, a task and a report', async () => {
    for (const [text, kind, target] of [
      ['Ergebnisse der', 'Berichte', /\/reports\/\d+$/],
      ['titel', 'Aufgaben', /\/actions\/packages\/\d+$/],
      ['/', 'Gecrawlte Seiten', /\/content\/page\/~/],
    ] as const) {
      await field.click()
      await field.fill(text === '/' ? 'garten' : text)
      const row = group(kind).first()
      await row.waitFor()
      // A real link, so it opens in a new tab as well. Its number may load first.
      const link = async () => new URL((await row.getAttribute('href')) ?? '', site.origin).pathname
      while (!target.test(await link())) await page.waitForTimeout(20)
      const address = await link()
      await row.click()
      await page.waitForURL((url) => url.pathname === address)
      assert.equal(await list.count(), 0)
    }
  })

  await t.test('the shortcut, the last ones and forgetting them', async () => {
    const bell = page.locator('.nt-bell')
    await bell.focus()
    await page.keyboard.press('Control+k')
    const last = group('Zuletzt')
    await last.first().waitFor()
    assert.equal(await last.count(), 4)
    assert.match((await last.allInnerTexts()).join('|'), /Heute.*Heute.*Heute.*rosen pflegen\s+Heute/s)
    // Delete takes the chosen entry out and chooses the next one.
    await field.press('ArrowDown')
    await field.press('ArrowDown')
    const second = await last.nth(1).innerText()
    const answer = page.waitForResponse((response) => response.url().endsWith('/search/forget'))
    await field.press('Delete')
    assert.equal((await answer).status(), 200)
    await page.waitForFunction(() => document.querySelectorAll('.search-row > .btn').length === 3)
    assert.deepEqual(await parts(page).chosen(), [second])
    // A pointer uses the button of the row, and the field keeps the focus.
    await last.first().hover()
    await list.locator('.search-row > .btn').first().click()
    await page.waitForFunction(() => document.querySelectorAll('.search-row > .btn').length === 2)
    assert.ok(await field.evaluate((input) => input === document.activeElement))
    await field.press('Escape')
    assert.equal(await list.count(), 0)
    // Back to where the keyboard was.
    assert.ok(await bell.evaluate((button) => button === document.activeElement))
    await page.reload()
    await field.click()
    await last.first().waitFor()
    assert.equal(await last.count(), 2)
    await list.getByRole('button', { name: 'Verlauf leeren' }).click()
    await last.first().waitFor({ state: 'detached' })
    assert.ok(await group('Häufige Ziele').first().isVisible())
    // Tab leaves the field and closes the list.
    await field.press('Tab')
    assert.equal(await list.count(), 0)
  })

  await t.test('nothing found, one letter, a slow group and a failure', async () => {
    await field.click()
    await field.fill('y')
    await list.getByText('Schreib mindestens zwei Zeichen.', { exact: true }).waitFor()
    await field.fill('gibt es nicht')
    // What was typed goes on from here, with one key.
    const further = group('Keine Treffer in garten.example')
    await further.waitFor()
    assert.match(await further.innerText(), /^„gibt es nicht“ als Keyword recherchieren/)
    assert.deepEqual(await chosen(), [(await further.innerText()).replace(/\s+/g, ' ')])
    await accessibility(page)
    await field.fill('rosenhof-fremd.example')
    await further.getByText('rosenhof-fremd.example öffnen').waitFor()

    // One group ran out of time. The others are there and the search can be repeated.
    let incomplete = true
    await page.route(searches, async (route) => {
      const response = await route.fetch()
      const data = (await response.json()) as object
      const json = { ...data, ...(incomplete && { incomplete: ['page'] }) }
      // A search the next letter replaced waits for nothing.
      await route.fulfill({ response, json }).catch(() => undefined)
    })
    await field.fill('hochbeet')
    const slow = list.getByText('Gecrawlte Seiten: Die Suche hat zu lange gedauert.')
    await slow.waitFor()
    assert.equal(await group('Keywords').count(), 1)
    incomplete = false
    await list.getByRole('button', { name: 'Erneut versuchen' }).click()
    await slow.waitFor({ state: 'detached' })
    assert.equal(await group('Keywords').count(), 1)
    await page.unroute(searches)

    // The failure stands where the matches would, areas stay usable.
    let failing = true
    let crowded = 0
    await page.route(searches, (route) =>
      failing
        ? route.fulfill({ status: 503, headers, json: problemBody('unavailable', crypto.randomUUID()) })
        : crowded++ < 1
          ? route.fulfill({
              status: 429,
              headers,
              json: problemBody('rate_limited', crypto.randomUUID(), { retryAfter: 1 }),
            })
          : route.fallback(),
    )
    await field.fill('berichte')
    await list.getByRole('alert').waitFor()
    assert.equal(await group('Bereiche').count(), 1)
    await accessibility(page)
    failing = false
    await list.getByRole('button', { name: 'Erneut versuchen' }).click()
    assert.ok(await field.evaluate((input) => input === document.activeElement))
    await list.getByRole('alert').waitFor({ state: 'detached' })
    // Too many searches at once wait by themselves, nobody reads an error.
    crowded = 0
    await field.fill('hochzeit')
    await group('Keywords').first().waitFor()
    assert.equal(crowded, 2)
    assert.equal(await list.getByRole('alert').count(), 0)
    await page.unroute(searches)
    await field.press('Escape')
  })

  await t.test('everyday words lead to views, checks and settings', async () => {
    for (const [text, name, title, target] of [
      ['Titel zu lang', 'Prüfungen im Site Audit', 'Titel ist lang', /\/audit\/findings\/title_long$/],
      ['Rechnung', 'Bereiche', 'Rechnungen', /\/billing\/invoices$|\/invoices$/],
      ['Passwort', 'Einstellungen', 'Sicherheit', /\/account\/security$/],
      ['Backlink', 'Bereiche', 'Backlinks', /\/backlinks$/],
    ] as const) {
      await page.goto(site.origin + home)
      await field.click()
      await field.fill(text)
      const row = group(name).first()
      await row.getByText(title, { exact: true }).waitFor()
      assert.equal(await row.getAttribute('aria-selected'), 'true', text)
      await field.press('Enter')
      await page.waitForURL((url) => target.test(url.pathname))
    }
    // The keyword research starts with the words. Nothing is bought.
    await field.click()
    await field.fill('dachbegrünung')
    await group('Keine Treffer in garten.example').click()
    await page.waitForURL(/\/keywords$/)
    await page.locator('main input').and(page.locator('[value="dachbegrünung"]')).waitFor()
    await page.goto(site.origin + home)
  })

  await t.test('at a narrow window nothing of the bar gives way', async () => {
    for (const width of [1920, 1440, 1280, 1024]) {
      await page.setViewportSize({ width, height: 720 })
      await field.click()
      await field.fill('e')
      await options.first().waitFor()
      await verifyLayout(page, 'search ' + width)
      const box = await list.boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 720)
      await field.press('Escape')
    }
  })

  await t.test('a phone gives the search the whole screen', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    const lens = page.getByRole('button', { name: 'Suche öffnen' })
    assert.ok(await field.isHidden())
    await lens.click()
    assert.ok(await field.evaluate((input) => input === document.activeElement))
    await field.fill('rosen')
    await group('Keywords').first().waitFor()
    await verifyLayout(page, 'search 390')
    await accessibility(page)
    const box = await list.boundingBox()
    // As wide as the page, which keeps the place of its scroll bar.
    assert.equal(box?.x, 0)
    assert.equal(box.width, await page.locator('#root').evaluate((root) => root.clientWidth))
    assert.ok(box.y + box.height >= 843)
    await page.getByRole('button', { name: 'Suche schließen' }).click()
    assert.equal(await list.count(), 0)
    assert.ok(await lens.evaluate((button) => button === document.activeElement))
    await lens.click()
    await field.fill('rosen')
    await group('Keywords').filter({ hasText: 'rosen pflegen' }).click()
    await page.waitForURL((url) => url.pathname === keyword)
    assert.ok(await field.isHidden())
  })
  clean()
})

// Asking needs a chat that is switched on. The page around it is the smallest one the field reads.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {PageContext} from './context.ts'
  import {translator} from './messages.ts'
  import {SearchField} from './search-field.tsx'
  const site={workspaceId:'00000000-0000-4000-8000-000000000001',organizationId:'org',organization:'Studio',
    domain:'garten.example',displayName:'Garten',accessRevision:'${'a'.repeat(64)}',modules:['reports']}
  const page={t:translator('de'),locale:'de',site,data:{identity:{session:'${'b'.repeat(64)}'},sites:[site]},
    path:'/uebersicht',generation:0,setFilterText(){},client:{settings:()=>new Promise(()=>{})},
    go:(...to)=>window.dispatchEvent(new CustomEvent('went',{detail:to})),href:p=>'#'+p}
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <PageContext.Provider value={page}>
        <SearchField asks={true} ask={question=>document.body.dataset.asked=question}/>
      </PageContext.Provider></QueryClientProvider>)
`
await test('with a chat the question goes there', async () => {
  await withComponent(component, async (page, mount) => {
    const workspaceId = '00000000-0000-4000-8000-000000000001'
    await page.route('**/*', (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="de"><title>Suche</title><div id="root"></div>',
        })
      return route.fulfill({
        json: { workspaceId, incomplete: [], ...(pathname.endsWith('/recent') && { items: [] }) },
      })
    })
    await page.goto('http://127.0.0.1/')
    await mount()
    const field = page.getByRole('combobox', { name: 'Suchen oder fragen' })
    const chosen = page.getByRole('option', { selected: true })
    const asked = () => page.evaluate(() => document.body.dataset['asked'])
    // A word leads to its match, the question stands above it.
    await field.fill('berichte')
    await page.getByRole('option').nth(1).waitFor()
    assert.match(await page.getByRole('option').first().innerText(), /„berichte“\s+mit KI fragen$/)
    assert.match(await chosen.innerText(), /^Berichte/)
    // What reads like a question asks, and so does a text nothing matches.
    await field.fill('Warum fehlen Berichte?')
    await chosen.getByText('„Warum fehlen Berichte?“').waitFor()
    await field.press('Enter')
    assert.equal(await asked(), 'Warum fehlen Berichte?')
    await field.fill('ohne treffer')
    await chosen.getByText('„ohne treffer“').waitFor()
    await field.press('Enter')
    assert.equal(await asked(), 'ohne treffer')
    // Without a text the entry only opens the chat.
    await page.getByRole('option', { name: 'Mit KI fragen', exact: true }).waitFor({ state: 'detached' })
    await field.click()
    await page.getByRole('option', { name: 'Mit KI fragen', exact: true }).click()
    assert.equal(await asked(), '')
  })
})
