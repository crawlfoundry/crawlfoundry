import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { Client } from 'pg'
import { buy, linking } from '../db/market-lists-fixture.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'
import { savedId } from './saved.ts'

await test('rankings, competitor and backlink sections include aggregates only and respect source dates', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, screens } = p
  const owner = await featureClient(site, 'owner')
  const observedAt = Date.now() - 10 * 86400000
  const date = new Date().toISOString().slice(0, 10)
  const first = new Date(observedAt).toISOString().slice(0, 10)
  const terms = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: [{ phrase: 'private query', topic: null }],
      }),
    ),
  )
  await ok(
    await owner.call('keywords/readings', {
      id: terms.ids[0],
      reading: {
        kind: 'serp',
        costCents: 0,
        source: 'manual',
        observedAt,
        value: {
          depth: 2,
          results: ['laden.example', 'garten.example'].map((domain, i) => ({
            absolute: i + 1,
            organic: i + 1,
            url: 'https://' + domain + '/private',
            title: null,
          })),
        },
      },
    }),
  )
  const save = (body: unknown, title: string) =>
    owner.call('documents/save', { id: randomUUID(), title, body, version: null, maximumCents: 0 })
  await ok(
    await save(
      { kind: 'competitor', domain: 'laden.example', market: 'DE', note: 'private note' },
      'Laden',
    ),
  )
  await ok(
    await save(
      {
        kind: 'links',
        domain: 'garten.example',
        partial: true,
        date,
        links: [
          {
            from: 'https://private.example/from',
            to: 'https://garten.example/private',
            anchor: 'private anchor',
            follow: true,
            first,
            lost: null,
          },
        ],
      },
      'private links',
    ),
  )
  // The most recent import is deliberately the older observation.
  await ok(
    await save(
      {
        kind: 'links',
        domain: 'garten.example',
        partial: false,
        date: '2020-01-31',
        links: [
          {
            from: 'https://old.example/',
            to: 'https://garten.example/',
            anchor: null,
            follow: true,
            first: '2020-01-01',
            lost: null,
          },
        ],
      },
      'Older inventory',
    ),
  )
  await page.goto(site.origin + '/#/berichte?site=' + site.fixture.a)
  await click('Entwurf erstellen')
  const main = page.getByRole('main')
  await main.getByRole('combobox', { name: 'Design', exact: true }).selectOption('cards')
  const article = main.getByRole('article')
  await article.getByText('Gemeinsame Keywords', { exact: true }).waitFor()
  await article.getByText('Verweisende Domains', { exact: true }).waitFor()
  await article.getByRole('heading', { name: 'Rankings' }).waitFor()
  assert.match(await article.innerText(), /laden\.example/)
  assert.doesNotMatch(await article.innerText(), /private|alpenrad|https?:|€/i)
  const period = periodPicker(page)
  const recent = article.locator('dl div').filter({ has: page.getByText('Neu', { exact: true }) })
  await recent.getByText('1', { exact: true }).waitFor()
  await period.choose(7)
  await recent.getByText('0', { exact: true }).waitFor()
  assert.doesNotMatch(await article.innerText(), /Rankings|laden\.example/)
  assert.match(await article.innerText(), /nur einen Teil der Backlinks/)
  await period.choose(30)
  await article.getByText('Gemeinsame Keywords', { exact: true }).waitFor()
  await screens('reports-sources')
  const id = await savedId(page, () => click('Bericht speichern'))
  await main.getByRole('button', { name: 'Für Kunden freigeben' }).waitFor()
  const saved = Stored.parse(await ok(await owner.call('documents/report/' + id)))
  assert.equal(saved.body.kind, 'report')
  assert.equal(saved.body.sections.length, 3)
  assert.equal(saved.body.sections[0]?.date, first)
  assert.equal(saved.body.sections[2]?.date, date)
  assert.doesNotMatch(JSON.stringify(saved.body), /private|alpenrad|https?:|€/i)
  assert.equal(
    saved.body.sections[1]?.metrics?.find((r) => r.label === 'Keywords hinter dem Wettbewerber')?.value,
    '1',
  )
  assert.equal(
    saved.body.sections[2]?.metrics?.find((r) => r.label === 'Verweisende Domains')?.value,
    '1',
  )
  p.clean()
})

await test('the dialog says why bought links stay out, and shows them once they may go in', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, screens } = p
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const lists = async (simulated: boolean) => {
    const day = 86400000
    const row = (domain: string, rank: number) => ({
      ...{ domain, links: 2, rank },
      first: new Date(Date.now() - 400 * day).toISOString().slice(0, 10),
    })
    const [stays, leaves] = [row('zeitung.example', 300), row('gartenmagazin.example', 640)]
    await buy({ admin }, site.fixture.a, 'linkReport', 32, linking([stays, leaves]), { simulated })
    await buy({ admin }, site.fixture.a, 'linkReport', 1, linking([stays]), { simulated })
  }
  try {
    await lists(false)
    await page.goto(site.origin + '/#/berichte?site=' + site.fixture.a)
    const dialog = page.getByRole('dialog')
    const open = () =>
      page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
    await open()
    await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
    const row = dialog
      .getByRole('listitem')
      .filter({ hasText: 'Gekaufte Backlinks sind in Berichten noch nicht verfügbar.' })
    await row.waitFor()
    // Another purchase would change nothing.
    assert.doesNotMatch(await row.innerText(), /Messung fehlt|Messen|Preis im Werkzeug/)
    await screens('reports-links-held')
    await dialog.getByRole('button', { name: 'Zurück', exact: true }).click()
    await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()

    await lists(true)
    await page.reload()
    await click('Entwurf erstellen')
    const article = page.getByRole('main').getByRole('article')
    await article.getByText(/Größter Verlust ist gartenmagazin\.example/).waitFor()
    await screens('reports-links-bought')
  } finally {
    await admin.end()
  }
  p.clean()
})
