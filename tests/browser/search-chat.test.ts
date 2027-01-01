// The first entry of the search while questions are still turned off, on the real settings of the
// server: it stays, says what is missing and leads to the switch, for whoever may turn it on.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { pictures } from './browser.ts'
import { chatServer } from './chat-server.ts'
import { accessibility } from './checks.ts'
import { signIn } from './client-budgets-fixture.ts'
import { product } from './product.ts'

await test('from the search to the first question', async (t) => {
  await using p = await product()
  const { page, site, dialog, clean } = p
  await using stack = new AsyncDisposableStack()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  stack.defer(() => pg.end())
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home =
    (await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')) ?? ''
  const { asked } = await chatServer(p)
  // Whether questions are allowed comes from the real server.
  await page.route('**/settings/chat', (route) => route.continue())
  const top = page.locator('.top-search')
  const field = top.getByRole('combobox')
  const first = top.getByRole('option').first()
  const dock = page.getByRole('region', { name: 'Fragen', exact: true })
  const start = async () => {
    await page.goto(site.origin + home)
    await page.locator('main .page-bar').waitFor()
  }
  const says = async (word: string) => {
    await field.click()
    await first.locator('.search-detail').getByText(word, { exact: true }).waitFor()
  }
  // Nothing of the search or the bar is wider than its frame, on every usual screen.
  const everywhere = async (name: string, frame: string) => {
    await page.locator('.search-list .loading').waitFor({ state: 'detached' })
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      const beyond = await page.locator(frame).evaluate((node) => {
        const { left, right } = node.getBoundingClientRect()
        return [node.scrollWidth - node.clientWidth, -left, right - window.innerWidth]
      })
      assert.ok(Math.max(...beyond) <= 1, `${name} ${width}: ${beyond.join(', ')}`)
      for (const theme of pictures ? ['light', 'dark'] : []) {
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
        const path = `.agent-work/staging/browser/suche-${name}-${width}-${theme}.png`
        await page.screenshot({ path, animations: 'disabled' })
      }
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await accessibility(page)
    await page.setViewportSize({ width: 1440, height: 940 })
  }

  await t.test('who only reads or edits learns who can help', async () => {
    await signIn(page, site.origin, 'editor')
    await start()
    await says('ausgeschaltet')
    // A question that leads nowhere is never the choice of Enter.
    await field.fill('Warum fehlen Rankings?')
    assert.notEqual(await first.getAttribute('aria-selected'), 'true')
    await first.click()
    await dock.getByText(/Einschalten können sie Inhaber und Admins von /).waitFor()
    assert.equal(await dock.getByRole('button', { name: /Einschalten/ }).count(), 0)
    await accessibility(page)
    await signIn(page, site.origin, 'reader')
    await start()
    await says('Recht fehlt')
    await first.click()
    await dock.getByText(/Fragen kann, wer .* bearbeiten darf/).waitFor()
  })

  await t.test(
    'without a model the owner reads who connects one, the operator does it here',
    async () => {
      await signIn(page, site.origin, 'owner')
      await start()
      await says('ausgeschaltet')
      await first.click()
      await dock.getByText('Noch kein Modell verbunden').waitFor()
      assert.equal(await dock.getByRole('button', { name: /^Einrichten/ }).count(), 0)
      await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
      await start()
      // Closed again with the next load, because nobody can ask.
      assert.equal(await dock.count(), 0)
      await says('einrichten')
      await first.click()
      await dock.getByText('Lokales Modell').waitFor()
      await everywhere('einrichten', '.dock')
      await dock.getByRole('button', { name: 'Einrichten: Lokales Modell' }).click()
      await dialog.waitFor()
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    },
  )

  await t.test('one click turns questions on and the typed one is asked, once', async () => {
    const endpoint = { host: '127.0.0.1', port: 11434, model: 'garden' }
    await pg.query('UPDATE app.installation SET local_chat=$1,local_chat_version=1', [
      { endpoint, contextTokens: 128000 },
    ])
    await start()
    await says('einschalten')
    await everywhere('leer', '.search-list')
    await field.click()
    await field.fill('Wie stehen Rosen da?')
    await everywhere('frage', '.search-list')
    await field.fill('titel zu lang')
    await everywhere('treffer', '.search-list')
    await field.fill('Wie stehen Rosen da?')
    assert.equal(await first.getAttribute('aria-selected'), 'true')
    await field.press('Enter')
    await dock.getByText('Fragen sind noch ausgeschaltet').waitFor()
    await everywhere('einschalten', '.dock')
    assert.equal(asked.length, 0)
    await dock.getByRole('button', { name: 'Einschalten und fragen' }).click()
    await dock.getByText('Rosen stehen gut da.').waitFor()
    assert.deepEqual(
      asked.map(({ question }) => question),
      ['Wie stehen Rosen da?'],
    )
    await page.getByRole('combobox', { name: 'Suchen oder fragen' }).waitFor()
    // From now on the bar is the usual one and stays with the tab.
    await page.reload()
    await dock.getByText('Rosen stehen gut da.').waitFor()
    assert.equal(asked.length, 1)
    // Without a text the entry leads to the field of the question.
    await dock.getByRole('button', { name: 'Leiste schließen' }).click()
    await field.click()
    await top.getByRole('option', { name: 'Mit KI fragen', exact: true }).click()
    await page.waitForFunction(() => document.activeElement?.matches('.dock textarea'))
  })
  clean()
})
