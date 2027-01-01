import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SaveDocument, Stored } from '@crawlfoundry/contracts/documents'
import { neutralBrand, ReleaseState } from '@crawlfoundry/contracts/shared-reports'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'
import { savedId } from './saved.ts'
import { back } from './shell.ts'

await test('drafts stay private, retain frozen metrics during editing and only become eligible when finished', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, click, screens, visible } = p
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source?.snapshot?.kind === 'traffic')
  const source = result.state.source
  const count = calls.length
  const root = site.origin + '/#/berichte?site=' + site.fixture.a
  const main = page.getByRole('main')
  const action = (name: string) => main.getByRole('button', { name, exact: true })
  const combo = (name: string) => main.getByRole('combobox', { name, exact: true })
  const article = main.getByRole('article')
  // The readable address names a report by its number.
  const key = () => new URL(page.url()).pathname.split('/').at(-1)
  const record = async (id: string) => Stored.parse(await ok(await owner.call('documents/report/' + id)))
  await page.goto(root)
  await visible('So sieht der erste Bericht aus')
  assert.equal(await main.getByRole('table', { name: 'Berichte' }).count(), 0)
  assert.doesNotMatch(await main.innerText(), /alpenrad/)
  await page.goto(root + '&entry=example-november')
  await visible('Dieses Ziel ist nicht verfügbar')
  assert.equal(await article.count(), 0)
  await back(page, 'Berichte')
  await click('Entwurf erstellen')
  const range = periodPicker(page)
  await article.getByRole('heading', { name: 'Core Web Vitals' }).waitFor()
  await main.getByLabel('Titel des Berichts').fill('Dezember')
  await range.choose(480)
  await action('Verlauf abrufen').waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(await article.count(), 0)
  assert.ok(await action('Bericht speichern').isDisabled())
  assert.ok(await action('Entwurf speichern').isDisabled())
  await page.goBack()
  await article.getByRole('heading', { name: 'Core Web Vitals' }).waitFor()
  assert.equal(await range.selected(), 30)
  // A late response for a different selection must never replace a complete report.
  const release = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  await page.route(
    '**/sources/period',
    async (route) => {
      const response = await route.fetch()
      await release.promise
      await route.fulfill({ response })
      delivered.resolve()
    },
    { times: 1 },
  )
  const pending = page.waitForRequest('**/sources/period')
  try {
    await range.choose(365)
    assert.match((await pending).postData() ?? '', /"span":365/)
    assert.ok(await action('Bericht speichern').isDisabled())
    await range.choose(30)
    await article.getByRole('heading', { name: 'Core Web Vitals' }).waitFor()
  } finally {
    release.resolve()
  }
  await delivered.promise
  assert.equal(await range.selected(), 30)
  assert.equal(await action('Verlauf abrufen').count(), 0)
  assert.equal(await main.getByLabel('Titel des Berichts').inputValue(), 'Dezember')
  // The letter shows just the first two figures. Cards show all selected metrics.
  await combo('Design').selectOption('cards')
  await combo('Umfang').selectOption('changes')
  await article.getByText('Seitenaufrufe', { exact: true }).waitFor()
  assert.doesNotMatch(await article.innerText(), /Core Web Vitals/)
  await combo('Umfang').selectOption('full')
  await article.getByRole('heading', { name: 'Core Web Vitals' }).waitFor()
  await screens('reports-cards')
  const brand = {
    ...neutralBrand('Garden'),
    primary: '#173456',
    logoLight:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  }
  await page.route(
    '**/documents/save',
    (route) => {
      const request = SaveDocument.parse(route.request().postDataJSON())
      return route.continue({
        postData: JSON.stringify({
          ...request,
          body: { ...request.body, brand, theme: 'seo', depth: 'full' },
        }),
      })
    },
    { times: 1 },
  )
  const id = await savedId(page, () => click('Entwurf speichern'))
  await action('Entwurf bearbeiten').waitFor()
  const address = key()
  assert.match(address ?? '', /^\d+$/)
  const draft = await record(id)
  assert.equal(draft.body.kind, 'report')
  assert.equal(draft.body.draft, true)
  assert.equal(draft.body.layout, 'cards')
  assert.equal(draft.body.sections.length, 2)
  assert.equal(await action('Für Kunden freigeben').count(), 0)
  const state = ReleaseState.parse(await ok(await owner.call('report-release/' + id)))
  assert.equal(state.eligible, false)
  assert.equal(state.releasedAt, null)
  assert.equal(
    (
      await owner.call('report-release', {
        id,
        siteRevision: state.siteRevision,
        version: state.version,
        confirmed: true,
        action: 'release',
      })
    ).status,
    400,
  )
  await back(page, 'Berichte')
  await visible('Entwurf')
  await click('Dezember')
  await ok(await owner.call('sources/disconnect', { id: source.id, feature: 'monitoring' }))
  await page.reload()
  await click('Entwurf bearbeiten')
  assert.equal(await range.group.count(), 0)
  await combo('Design').selectOption('ledger')
  await click('Abschnitt nach unten')
  await main.getByLabel('Überschrift', { exact: true }).fill('Besucher im Dezember')
  await main.getByLabel('Text des Abschnitts').fill('Die Besucher kamen mehrfach zurück.')
  await article.getByText('Die Besucher kamen mehrfach zurück.').waitFor()
  assert.match(await article.innerText(), /1,32 s/)
  await article.getByRole('columnheader', { name: 'Vorzeitraum' }).waitFor()
  await article.getByRole('columnheader', { name: 'Änderung' }).waitFor()
  await screens('reports-ledger')
  await click('Bericht fertigstellen')
  await action('Für Kunden freigeben').waitFor()
  assert.equal(key(), address)
  const final = await record(id)
  assert.equal(final.body.kind, 'report')
  assert.equal(final.version, draft.version + 1)
  assert.equal(final.body.layout, 'ledger')
  assert.equal(final.body.draft, false)
  assert.deepEqual(final.body.brand, brand)
  assert.equal(final.body.theme, 'seo')
  assert.equal(final.body.depth, 'full')
  assert.partialDeepStrictEqual(ReleaseState.parse(await ok(await owner.call('report-release/' + id))), {
    eligible: true,
    releasedAt: null,
  })
  assert.deepEqual(final.body.sections[1]?.metrics, draft.body.sections[0]?.metrics)
  assert.deepEqual(final.body.sections[0], draft.body.sections[1])
  assert.equal(final.body.sections[1]?.heading, 'Besucher im Dezember')
  await click('Als Entwurf kopieren')
  await main.getByLabel('Titel des Berichts').fill('Zweite Fassung')
  const copy = await savedId(page, () => click('Entwurf speichern'))
  await action('Entwurf bearbeiten').waitFor()
  assert.ok(copy !== id && key() !== address)
  const duplicate = await record(copy)
  assert.equal(duplicate.body.kind, 'report')
  assert.equal(duplicate.body.draft, true)
  assert.deepEqual(duplicate.body.sections, final.body.sections)
  assert.deepEqual(duplicate.body.brand, brand)
  assert.equal(duplicate.body.theme, 'seo')
  assert.equal(duplicate.body.depth, 'full')
  assert.equal((await record(id)).version, final.version)
  await back(page, 'Berichte')
  await visible('Fertig')
  await visible('Entwurf')
  await main.locator('.rp-byline').first().getByText(owner.data.identity.name, { exact: true }).waitFor()
  const scope = main.getByRole('navigation', { name: 'Berichtsstatus', exact: true })
  const drafts = scope.getByRole('button', { name: 'Entwürfe', exact: true })
  await drafts.click()
  await action('Zweite Fassung').waitFor()
  await action('Dezember').waitFor({ state: 'detached' })
  await click('Zweite Fassung')
  await action('Entwurf bearbeiten').waitFor()
  await back(page, 'Berichte')
  await action('Zweite Fassung').waitFor()
  assert.equal(await drafts.getAttribute('aria-current'), 'page')
  await scope.getByRole('button', { name: 'Fertig', exact: true }).click()
  await action('Dezember').waitFor()
  assert.equal(await action('Zweite Fassung').count(), 0)
  const search = main.getByRole('searchbox', { name: 'Bericht suchen' })
  await search.fill('Zweite')
  await visible('Keine Treffer. Passe die Suche oder den Filter an.')
  assert.doesNotMatch(await main.innerText(), /Alpenrad|alpenrad/)
  await scope.getByRole('button', { name: 'Alle', exact: true }).click()
  await action('Zweite Fassung').waitFor()
  await search.fill('')
  await action('Dezember').waitFor()
  await screens('reports-index')
  await page.goto(root + '&page=8&filter=draft')
  await visible('Keine Treffer. Passe die Suche oder den Filter an.')
  await visible('0–0 von 1')
  await action('Vorherige Seite').click()
  await action('Zweite Fassung').waitFor()
  await visible('1–1 von 1')
  assert.equal(await drafts.getAttribute('aria-current'), 'page')
  assert.equal(await action('Dezember').count(), 0)
  assert.equal(calls.length, count)
  p.clean()
})
