import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Detail, MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('competitor research verifies suggested overlap and landing pages before selecting keywords for a list', async () => {
  await using p = await product()
  const { site, page, dialog, visible, click, accept, screens } = p
  const path = site.origin + '/#/domains?site=' + site.fixture.a
  const details: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'GET' && /\/keywords\/[a-f0-9-]+$/.test(r.url())) details.push(r.url())
  })
  await page.goto(path)
  await visible('Beispieldaten · alpenrad.de')
  await page.getByRole('button', { name: /velo-magazin.de Magazin/ }).click()
  await accept('Domain einsetzen')
  const input = page.getByRole('searchbox', { name: /Domain eingeben/ })
  assert.equal(await input.inputValue(), 'velo-magazin.de')
  await click('Analysieren')
  await visible('Keine passenden Suchergebnisse')
  assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
  assert.equal(details.length, 0)

  const owner = await featureClient(site, 'owner')
  const when = Date.now() - 4000
  const terms = ['Rosenbogen kaufen', 'Rosenpflege', 'Rosenfarben']
  const result = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        language: 'de',
        market: 'DE',
        location: null,
        device: 'desktop',
        engine: 'google',
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: terms.map((phrase, i) => ({
          phrase,
          topic: null,
          metrics: {
            kind: 'metrics',
            source: 'manual',
            observedAt: when,
            costCents: 0,
            value: {
              volume: i === 0 ? 1000 : i === 1 ? 250 : 5000,
              competition: null,
              difficulty: null,
              intent: 'commercial',
              cpc: null,
              trend: [],
            },
          },
        })),
      }),
    ),
  )
  async function measure(i: number, hosts: string[], observedAt = when) {
    await ok(
      await owner.call('keywords/readings', {
        id: result.ids[i],
        reading: {
          kind: 'serp',
          costCents: 0,
          source: 'manual',
          observedAt,
          value: {
            depth: hosts.length,
            results: hosts.map((host, index) => ({
              absolute: index + 1,
              organic: index + 1,
              url: 'https://' + host + '/ratgeber/' + i,
              title: host + ' · Ratgeber',
            })),
          },
        },
      }),
    )
  }
  await measure(0, ['garten.example', 'shop.example'], when - 86400000)
  await measure(0, ['shop.example', 'www.garten.example'])
  await measure(1, ['blog.shop.example', 'andere.example'])
  await measure(2, ['garten.example', 'shop.example'])
  for (const [title, domain, market] of [
    ['Andere · AT', 'andere.example', 'AT'],
    ['Shop · DE', 'blog.shop.example', 'DE'],
  ]) {
    await ok(
      await owner.call('documents/save', {
        id: crypto.randomUUID(),
        title,
        maximumCents: 0,
        version: null,
        body: { kind: 'competitor', domain, market, note: 'Sortiment' },
      }),
    )
  }

  await page.goto(path)
  await page.reload()
  const shop = page.getByRole('button', { name: /^shop\.example Bei 3/ })
  await shop.getByText('2 gemeinsame Keywords').waitFor()
  await shop.getByText('Bei einem Keyword vor dir').waitFor()
  assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
  await screens('competitors-suggestions')
  await shop.click()
  await visible('garten.example im Vergleich mit shop.example')
  await click('Chancen')
  const ideas = page.getByRole('table', { name: 'Chancen' })
  await ideas.getByText('Rosenpflege').waitFor()
  assert.equal(await ideas.getByText('Rosenfarben').count(), 0)
  assert.equal(await ideas.getByRole('row').count(), 3)
  assert.equal(details.length, 0)
  await screens('competitors-opportunities')
  await click('Trefferseiten für Rosenpflege')
  await dialog.getByText('https://blog.shop.example/ratgeber/1').waitFor()
  assert.equal(await dialog.getByText('https://andere.example/ratgeber/1').count(), 0)
  assert.equal(details.length, 1)
  await screens('competitors-evidence')
  await page.keyboard.press('Escape')
  const minimum = page.getByRole('combobox', { name: 'Suchvolumen ab' })
  await minimum.selectOption('500')
  assert.equal(await ideas.getByRole('row').count(), 2)
  await ideas.getByText('Rosenbogen kaufen').waitFor()
  await minimum.selectOption('')
  await click('Entwicklung')
  await visible('Wettbewerber hat überholt')
  await click('Positionen')
  await page.getByRole('button', { name: /^Nur Wettbewerber 1/ }).click()
  const ranking = page.getByRole('table', { name: 'Positionen' })
  await ranking.getByText('Rosenpflege').waitFor()
  assert.equal(await ranking.getByRole('row').count(), 2)
  await click('Chancen')
  await click('Zur Liste hinzufügen')
  await dialog.getByRole('checkbox', { name: 'Rosenbogen kaufen' }).uncheck()
  await dialog.getByLabel('Name der Liste').fill('Lücken im Sortiment')
  await screens('competitors-selection')
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  async function lists(i: number) {
    const detail = Detail.parse(await ok(await owner.call('keywords/' + result.ids[i])))
    return detail.entry.lists
  }
  assert.deepEqual(await lists(0), [])
  assert.deepEqual(await lists(1), ['Lücken im Sortiment'])
  assert.deepEqual(await lists(2), [])
  await visible('Ein Keyword wurde der Liste hinzugefügt.')
  await ideas.getByText('Rosenpflege').waitFor()
  await click('Gespeicherten Wettbewerber wählen')
  const saved = dialog.getByRole('combobox', { name: 'Gespeicherte Wettbewerber' })
  await saved.selectOption({ label: 'Shop · DE' })
  await dialog.getByText(/Subdomains zählen/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Domain hinzufügen' }).count(), 0)
  await saved.selectOption({ label: 'Andere · AT' })
  await dialog.getByText(/Dieser Vergleich verwendet den Markt DE/).waitFor()
  await screens('competitors-picker')
  await accept('Domain hinzufügen')
  await visible('garten.example im Vergleich mit andere.example')
  await click('Mit shop.example vergleichen')
  await click('Sprache wechseln · EN')
  await click('Opportunities')
  await click('Ranking pages for Rosenbogen kaufen')
  await dialog.getByText('https://www.garten.example/ratgeber/0').waitFor()
  await dialog.getByText('https://shop.example/ratgeber/0').waitFor()
  await page.keyboard.press('Escape')
  await screens('competitors-English')
  p.clean()
})
