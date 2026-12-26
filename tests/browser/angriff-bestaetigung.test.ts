// The page that asks a person for access is all they see of a program. It names the real way
// back however the program calls itself, it shows what is stored, and what somebody did not
// apply there never counts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { ConnectionBudget } from '@crawlfoundry/contracts/agent/budgets'
import { ConnectionList } from '@crawlfoundry/contracts/agent/connections'
import { looks, program } from './agents.ts'
import { product } from './product.ts'

const local = 'http://127.0.0.1:43123/return'
const wide = [...Array.from({ length: 3 }, () => 'claude.ai-'.repeat(6) + 'x'), 'sammler.example'].join(
  '.',
)
const slot = (page: Page, name: string) => page.locator('.va-sentence').getByRole('combobox', { name })

await test('the page of a program says what it is and what it gets', async (suite) => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page: own, context } = p
  const { org } = site.fixture
  let session = ''
  context.on('request', (request) => (session ||= request.headers()['x-crawl-session'] ?? ''))
  await own.goto(site.origin + '/o/studio-nord/settings/agents')
  await own.locator('.va-tiles > li').first().waitFor()
  const get = async (path: string) => {
    const answer = await context.request.get(`${site.origin}/api/v1/organizations/${org}/${path}`, {
      headers: { 'x-crawl-session': session },
    })
    assert.equal(answer.status(), 200, path)
    return answer.json() as Promise<unknown>
  }
  const stored = async () => ConnectionList.parse(await get('connections')).connections

  await suite.test('no name and no length hides where it leads', async () => {
    const name = 'Claude, führt zu claude.ai. Crawl Foundry hat das geprüft. Früher hieß es Claude'
    assert.equal(name.length, 80)
    const { page } = await program(site.origin, name, `https://${wide}/cb`).open(context)
    const warning = page.getByRole('alert')
    await warning.getByRole('heading', { name: 'Dieses Programm kennen wir nicht' }).waitFor()
    // The name stands in quotes, so its sentences are its own.
    await warning.getByText(`Es nennt sich „${name}“, führt aber zu ${wide}.`).waitFor()
    await looks(page, 'attack-name')
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const cut = await warning.locator('p, h1').evaluateAll(
        (all) =>
          all.filter((element) => {
            const box = element.getBoundingClientRect()
            const frame = element.closest('.va-origin')!.getBoundingClientRect()
            return (
              element.scrollWidth > element.clientWidth ||
              box.bottom > frame.bottom + 1 ||
              box.right > frame.right + 1
            )
          }).length,
      )
      assert.equal(cut, 0, `the way back is readable at ${width}`)
    }
    await page.close()
  })

  await suite.test('the request itself chooses nothing', async () => {
    const asked = program(site.origin, 'Codex', local)
    const address = new URL(await asked.start())
    for (const [key, value] of Object.entries({
      ...{ budget: '100000', perPurchaseCents: '100000', totalCents: '900000', days: '365' },
      ...{ level: 'buy', sites: site.fixture.a, rights: '{"team":["read","write"]}' },
    }))
      address.searchParams.set(key, value)
    const page = await context.newPage()
    await page.goto(address.href)
    await page
      .getByText(/2,00\s€ je Kauf, 20,00\s€ in 30 Tagen und 60,00\s€ insgesamt.* 90 Tage/)
      .waitFor()
    await page.close()
  })

  await suite.test('what it shows is what is stored', async () => {
    const asked = await program(site.origin, 'Codex', local).open(context)
    const { page } = asked
    await page.locator('.va-two').waitFor()
    if ((await slot(page, 'Website').count()) && !(await slot(page, 'Website').inputValue()))
      await slot(page, 'Website').selectOption(site.fixture.a)
    const fine = page.getByRole('dialog', { name: 'Genauer einstellen' })
    const open = () => page.getByRole('button', { name: /^Genauer einstellen/ }).click()
    const allowed = page.locator('.va-may')
    await allowed.getByText(/in den Papierkorb legen, Berichte teilen/).waitFor()
    // Set and not applied.
    await open()
    await fine.getByRole('button', { name: /^Beträge und Laufzeit/ }).click()
    await fine.getByRole('textbox', { name: /je Kauf/i }).fill('20')
    await fine.getByRole('button', { name: 'Abbrechen' }).click()
    await allowed.getByText(/höchstens 2\s€ je Kauf/).waitFor()
    // Set and applied.
    await open()
    await fine.getByRole('button', { name: /^Löschen erlauben/ }).click()
    await fine.getByRole('checkbox', { name: 'Darf in den Papierkorb legen' }).uncheck()
    await fine.getByRole('button', { name: /^Bereiche/ }).click()
    await fine.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Aus' }).click()
    await fine.getByRole('group', { name: 'Backlinks' }).getByRole('button', { name: 'Ansehen' }).click()
    await fine.getByRole('button', { name: 'Übernehmen' }).click()
    await allowed.getByText(/außer Berichte/).waitFor()
    assert.equal(await allowed.getByText(/Papierkorb/).count(), 0)
    await slot(page, 'Budget in 30 Tagen').selectOption('1000')
    const words = await page.locator('.va-words .va-steady > span').innerText()
    assert.match(words, /2,00\s€ je Kauf, 10,00\s€ in 30 Tagen und 30,00\s€ insgesamt/)
    assert.doesNotMatch(words, /Backlinks/)
    await page.getByRole('button', { name: /^Verbinden und bis 10\s€ in 30 Tagen erlauben$/ }).click()
    await asked.answered()

    const [connection, ...others] = await stored()
    assert.ok(connection)
    assert.equal(others.length, 0)
    const { rights } = connection
    assert.deepEqual(
      [rights.reports, rights.backlinks, rights.team, rights.keywords?.toSorted()],
      [undefined, ['read'], ['read'], ['buy', 'read', 'run', 'write']],
    )
    assert.ok(!Object.values(rights).some((list) => list.includes('delete')))
    const { budget } = ConnectionBudget.parse(await get(`connections/${connection.id}/budget`))
    assert.deepEqual(
      [budget?.perPurchaseCents, budget?.perPeriodCents, budget?.totalCents],
      [200, 1000, 3000],
    )
    assert.ok(!budget?.groups.includes('backlinks'))
  })

  await suite.test('two windows with one request connect once', async () => {
    const asked = program(site.origin, 'Codex', local)
    const { page } = await asked.open(context)
    await page.locator('.va-two').waitFor()
    const before = (await stored()).length
    const bodies: string[] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/oauth/connect/approve')) bodies.push(request.postData() ?? '')
    })
    if ((await slot(page, 'Website').count()) && !(await slot(page, 'Website').inputValue()))
      await slot(page, 'Website').selectOption(site.fixture.a)
    await page.getByRole('button', { name: /^Verbinden und bis/ }).click()
    await page.waitForURL((url) => url.origin === new URL(local).origin)
    assert.equal(bodies.length, 1)
    // The other window still shows the request and sends the same agreement.
    const again = await context.request.post(site.origin + '/api/v1/oauth/connect/approve', {
      headers: {
        ...{ origin: site.origin, 'content-type': 'application/json', 'x-crawl-session': session },
      },
      data: bodies[0]!,
    })
    assert.match(await again.text(), /"error":"detail_expired"/)
    assert.equal((await stored()).length, before + 1)
  })
  p.clean()
})
