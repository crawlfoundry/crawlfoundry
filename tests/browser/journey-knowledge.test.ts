import assert from 'node:assert/strict'
import { test } from 'node:test'
import { watchJourney } from './checks.ts'
import { gardenShop } from './knowledge-brief-fixture.ts'
import { product } from './product.ts'

await test('a price accepted in knowledge catches an outdated offer in the next draft', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, click, visible } = p
  const verify = watchJourney(p.context)
  await gardenShop(site)
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a)
  const main = page.getByRole('main')
  await visible('5 Aussagen offen')
  await click('Stimmt nicht: Familienbetrieb seit 1987')
  await visible('Entfernt. Wir schlagen sie nicht noch einmal vor.')
  await click('1 abgelehnt')
  const rejected = main.getByRole('region', { name: 'Aussagen', exact: true })
  await rejected.getByRole('button', { name: 'Familienbetrieb seit 1987', exact: true }).waitFor()
  assert.doesNotMatch(await rejected.innerText(), /Balkonset/)
  await rejected.getByRole('button', { name: 'Schließen' }).click()

  await main.getByRole('button', { name: /^Balkonset ab 39 € ?Balkonset ab 44 €$/ }).click()
  const price = main.getByRole('region', { name: 'Produkte und Preise' })
  await price.getByText('Unser Balkonset gibt es ab 44 €.').waitFor()
  await price.getByRole('button', { name: 'Übernehmen', exact: true }).click()
  await visible('3 Aussagen offen')
  await main
    .getByRole('button', { name: 'Ändern: Balkonset ab 44 €', exact: true, disabled: false })
    .waitFor()
  await page.reload()
  await visible('3 Aussagen offen')
  await main.getByRole('button', { name: 'Balkonset ab 44 €', exact: true }).waitFor()
  assert.doesNotMatch(await main.innerText(), /Balkonset ab 39 €/)

  await click('Text vergleichen')
  const field = main.getByLabel('Text oder Adresse deiner Seite')
  await field.fill('https://fremd.example/balkon')
  await main
    .getByText('Das ist nicht deine Website. Hier gehen nur Seiten von garten.example.')
    .waitFor()
  assert.ok(await main.getByRole('button', { name: 'Vergleichen', exact: true }).isDisabled())
  await field.fill('Unser Balkonset kostet ab 39 €.')
  await click('Vergleichen')
  const evidence = main.getByRole('region', { name: 'Dein Wissen' })
  await evidence
    .getByText(/Andere Zahl/)
    .first()
    .waitFor()
  assert.match(
    (await evidence.innerText()).replace(/\s+/g, ' '),
    /Im Text Unser Balkonset kostet ab 39 €\. Im Wissen Balkonset ab 44 €/,
  )
  await evidence.getByRole('button', { name: 'Text ändern' }).click()
  await field.fill('Unser Balkonset kostet ab 44 €.')
  await click('Vergleichen')
  await visible('Passt zu deinem Wissen')
  assert.equal(await evidence.getByText('Andere Zahl').count(), 0)
  await page.evaluate(() => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          copied = text
          return Promise.resolve()
        },
        readText: () => Promise.resolve(copied),
      },
    })
  })
  await click('Text kopieren')
  await main.getByRole('button', { name: 'Kopiert', exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    'Unser Balkonset kostet ab 44 €.',
  )
  verify()
  p.clean()
})
