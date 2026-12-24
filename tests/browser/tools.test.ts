import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'

await test('one-off checks work without an assigned website or access to the former organization', async () => {
  await using browser = await product()
  const { site, context, page, click, dialog, accept, visible, screens, clean } = browser
  const root = site.origin + '/#/'
  const changed = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'editor' },
  })
  assert.equal(changed.status(), 200)
  await page.goto(root + 'org/team?org=' + site.fixture.org)
  await click('Organisation verlassen')
  await dialog.getByRole('textbox').fill('Studio Nord')
  await accept('Organisation verlassen')
  await dialog.waitFor({ state: 'detached' })
  await visible('Keine Website verfügbar')
  await visible('Eigene Organisation anlegen')
  const calls: string[] = []
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.includes('/workspaces/')) calls.push(req.method())
  })
  await page.goto(root + 'konto')
  await page.getByText(/Du bist derzeit keiner aktiven Organisation/).waitFor()
  assert.equal(await page.getByRole('main').getByLabel('Anzeigename').count(), 0)
  await page.goto(root + 'dashboard')
  await page.getByRole('link', { name: 'Werkzeuge', exact: true }).first().click()
  // Somebody has to pay a check, so every tool names what is missing. Never sample data.
  const missing = 'Du brauchst Zugriff auf eine Organisation, um hier zu prüfen.'
  const main = page.getByRole('main')
  await visible(missing)
  await screens('detached-tools')
  for (const [name, tool] of [
    ['Markencheck', 'check'],
    ['Prompt Explorer', 'prompts'],
    ['Backlink-Check', 'links'],
  ] as const) {
    await click(name)
    await page.waitForURL((url) => url.pathname === '/tools/' + tool)
    await visible(missing)
    assert.equal(await main.getByRole('combobox').count(), 0)
    assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord|radhaus\.example|Beispiel/)
  }
  await page.reload()
  await visible(missing)
  assert.deepEqual(calls, [])
  await page.goto(root + 'dashboard')
  await click('Eigene Organisation anlegen')
  await dialog.getByLabel('Name der Organisation').fill('Eigenständig')
  await dialog.getByLabel('Erste Website').fill('eigene.example')
  await accept('Organisation anlegen')
  // Its first website opens under the readable address, ready for the first crawl.
  await page.waitForURL(/\/o\/eigenstaendig\/w\/eigene-example\/audit$/)
  await main.getByRole('heading', { name: 'Site Audit', level: 1 }).waitFor()
  assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord|radhaus\.example/)
  clean()
})
