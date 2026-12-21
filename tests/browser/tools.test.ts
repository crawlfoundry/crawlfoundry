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
  await page.reload()
  await page.goto(root + 'org/team?org=' + site.fixture.org)
  await click('Organisation verlassen')
  await dialog.getByRole('textbox').fill('Studio Nord')
  await accept('Organisation verlassen')
  await dialog.waitFor({ state: 'detached' })
  await visible('Keine Website verfügbar')
  await visible('Organisation anlegen')
  const calls: string[] = []
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.includes('/workspaces/')) calls.push(req.method())
  })
  await page.goto(root + 'konto')
  await page.getByText(/Du bist derzeit keiner aktiven Organisation/).waitFor()
  assert.equal(await page.getByRole('main').getByLabel('Anzeigename').count(), 0)
  await page.goto(root + 'dashboard')
  await click('Werkzeuge')
  // No sample brand: without a website the check names its data source only.
  await visible('Datenquelle')
  const main = page.getByRole('main')
  assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord|radhaus\.example/)
  await screens('detached-tools')
  await click('Prompt Explorer')
  const input = main.getByRole('searchbox', { name: 'Frage eingeben' })
  await input.fill('Spinnräder')
  assert.equal(await main.getByRole('button', { name: 'Prompt hinzufügen' }).count(), 0)
  assert.ok(!page.url().includes('Spinn'))
  await screens('detached-prompts')
  await click('Backlink-Check')
  await visible('Domain oder URL')
  // Without a website there is no sample data, only the check and what it opens.
  assert.equal(await main.getByText(/Beispiel/).count(), 0)
  await screens('detached-backlinks')
  await page.reload()
  await visible('Domain oder URL')
  assert.deepEqual(calls, [])
  await page.goto(root + 'dashboard')
  await page.getByLabel('Name der Organisation').fill('Eigenständig')
  await page.getByLabel('Domain der ersten Website').fill('eigene.example')
  await click('Organisation anlegen')
  // The new organization opens under its readable address.
  await page.waitForURL(/\/o\/eigenstaendig$/)
  await main.getByText('eigene.example', { exact: true }).first().waitFor()
  assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord|radhaus\.example/)
  clean()
})
