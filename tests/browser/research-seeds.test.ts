import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discovery } from './keyword-discovery-fixture.ts'
import { product } from './product.ts'

async function manualSeeds(questions: boolean, count: 20 | 21 | 30) {
  await using p = await product()
  const { page, context, site } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = discovery(site.fixture.a, release)
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', fake.handle)
  const path = questions
    ? '/o/studio-nord/w/garten-example/ai/prompts/find'
    : '/o/studio-nord/w/garten-example/keywords'
  await page.goto(site.origin + path)
  const panel = page.getByRole('main').locator(questions ? '.kf-panel' : '.kd-search')
  const field = panel.getByRole('combobox', { name: questions ? 'Thema' : 'Suchbegriff' })
  const submit = panel.getByRole('button', {
    name: questions ? 'Fragen finden' : 'Suchen',
    exact: true,
  })
  const seeds = Array.from({ length: count }, (_, i) => `Rosensorte ${i + 1}`)
  await field.fill(seeds.join(', '))
  assert.equal(await field.inputValue(), seeds.join(', '))
  const limit =
    /\b20\b.{0,45}(?:Begriff|Recherche|Eingabe|Keyword|Suchwort)|(?:höchstens|maximal|bis zu) 20/i
  if (count === 30) {
    await panel.getByText(/höchstens 20 Begriffe/).waitFor()
    assert.ok(await submit.isDisabled())
    assert.deepEqual(fake.started, [])
    seeds.splice(20)
    await field.fill(seeds.join(', '))
    await panel.getByText(/höchstens 20 Begriffe/).waitFor({ state: 'hidden' })
  }
  if (count === 21 && limit.test(await panel.innerText())) return
  assert.ok(await submit.isEnabled(), 'Bei gesperrtem Start muss die Grenze von 20 sichtbar sein')
  const started = page.waitForResponse(
    (response) =>
      response.url().endsWith('/keyword-discovery/runs') && response.request().method() === 'POST',
  )
  await submit.click()
  await started
  assert.deepEqual(
    fake.started,
    [seeds],
    'Ohne vorherigen Hinweis darf beim Start kein eingegebener Begriff fehlen',
  )
}

await test('Mehr als 20 Begriffe in der manuellen Recherche', () => manualSeeds(false, 21))
await test('20 Begriffe starten die Recherche', () => manualSeeds(false, 20))
await test('Mehr als 20 Begriffe in der Fragensuche', () => manualSeeds(true, 21))
await test('20 Begriffe starten die Fragensuche', () => manualSeeds(true, 20))

await test('30 Begriffe bleiben zur Korrektur im Suchfeld', () => manualSeeds(false, 30))
await test('30 Begriffe bleiben zur Korrektur in der Fragensuche', () => manualSeeds(true, 30))
