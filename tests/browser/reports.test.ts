import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { product } from './product.ts'
import { accessibility } from './checks.ts'

await test('website reports freeze selected measurements, language and source dates, with scoped access and print output', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, click, visible, accept, screens, context } = p
  const root = site.origin + '/#/berichte?site=' + site.fixture.a
  const main = page.getByRole('main')
  const action = (name: string) => main.getByRole('button', { name, exact: true })
  const report = main.getByRole('article')
  const owner = await featureClient(site, 'owner')

  let schedules = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/sources/schedule')) schedules++
  })
  await page.goto(root)
  await visible('Noch keine eigenen Berichte')
  await click('Messstand prüfen')
  await visible('0 von 2 Quellen mit Messwerten für die Auswahl')
  assert.ok(await action('Bericht für Auswahl erstellen').isDisabled())
  assert.doesNotMatch(await main.innerText(), /alpenrad/i)
  assert.equal(schedules, 0)
  assert.equal(calls.length, 0)
  await click('Alle Berichte')
  await visible('Beispieldaten · alpenrad.de')
  await visible('4 von 7 Einträgen')
  await screens('reports-empty')
  await click('Weitere laden')
  await visible('7 von 7 Einträgen')
  await click('Monatsbericht November')
  await report.getByRole('heading', { name: 'Monatsbericht November', level: 1 }).waitFor()
  assert.match(await report.innerText(), /Beispieldaten/)
  assert.doesNotMatch(await report.innerText(), /garten\.example/)
  assert.equal(await action('Für Kunden freigeben').count(), 0)
  assert.equal(await action('Als Entwurf kopieren').count(), 0)
  await screens('reports-example')
  await click('Alle Berichte')
  await visible('Noch keine eigenen Berichte')
  await click('Bericht erstellen')
  await visible('Noch keine Messungen verfügbar')
  assert.equal(await action('Bericht speichern').count(), 0)
  assert.equal(await report.count(), 0)
  assert.equal(calls.length, 0)
  await click('Alle Berichte')
  await visible('Noch keine eigenen Berichte')

  const connection = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { provider: 'tracking' },
      }),
    ),
  )
  assert.ok(connection.ok && connection.state.source)
  const source = connection.state.source
  const callCount = calls.length
  await visit('reader', root + '&entry=messung')
  await visible('1 von 2 Quellen mit Messwerten für die Auswahl')
  assert.equal(await action('Bericht für Auswahl erstellen').count(), 0)
  assert.equal(schedules, 0)
  assert.equal(calls.length, callCount)
  await visit('owner', root)
  await click('Messstand prüfen')
  await visible('1 von 2 Quellen mit Messwerten für die Auswahl')
  await visible('Kein Tagesabruf geplant')
  await visible('Crawl Foundry Tracking')
  assert.ok(schedules > 0)
  await accessibility(page)
  await screens('reports-readiness')
  const preset = page.locator('#period-header select')
  assert.equal(await main.getByRole('combobox', { name: 'Zeitraum', exact: true }).count(), 0)
  assert.equal(await preset.inputValue(), '30')
  assert.deepEqual(await preset.locator('option').allTextContents(), [
    '7 Tage',
    '1 Monat',
    '2 Monate',
    '3 Monate',
    '6 Monate',
    '12 Monate',
    '16 Monate',
  ])
  for (const span of ['7', '60', '90', '180', '365', '480']) {
    const stored = page.waitForResponse(
      (response) =>
        response.url().endsWith('/sources/period') &&
        response
          .request()
          .postData()
          ?.includes('"span":' + span) === true,
    )
    await preset.selectOption(span)
    assert.match((await stored).request().postData() ?? '', /"refresh":false/)
    await action('Verlauf abrufen').waitFor()
    await visible((span === '7' ? '1' : '0') + ' von 2 Quellen mit Messwerten für die Auswahl')
    assert.equal(await action('Bericht für Auswahl erstellen').isDisabled(), span !== '7')
    assert.equal(calls.length, callCount)
  }
  await preset.selectOption('30')
  await visible('1 von 2 Quellen mit Messwerten für die Auswahl')
  assert.ok(source.snapshot)
  await click('Bericht für Auswahl erstellen')
  await main.getByLabel('Titel des Berichts').waitFor()
  assert.equal(await preset.inputValue(), '30')
  assert.equal(await main.locator('input[type=date]').count(), 0)
  assert.equal(calls.length, callCount)
  const visitors = main.getByRole('checkbox', { name: 'Besucher' })
  if (source.snapshot?.kind === 'traffic' && source.snapshot.vitals) {
    const vitals = main.getByRole('checkbox', { name: 'Core Web Vitals' })
    await vitals.uncheck()
  }
  await visitors.uncheck()
  await visible('Wähle mindestens einen Abschnitt aus.')
  assert.ok(await action('Bericht speichern').isDisabled())
  await visitors.check()
  await main.getByRole('combobox', { name: 'Berichtssprache' }).selectOption('en')
  const title = 'Garden · Weekly results'
  const intro = 'Website results <script>private</script>'
  await main.getByLabel('Titel des Berichts').fill(title)
  await main.getByLabel('Einleitung').fill(intro)
  await click('Alle Berichte')
  await accept('Weiter bearbeiten')
  await report.getByText(intro).waitFor()
  assert.doesNotMatch(await report.innerText(), /alpenrad/)
  assert.match(await report.innerText(), /Page views\s+6/)
  assert.equal(await report.locator('script').count(), 0)
  await screens('reports-preview')
  await click('Bericht speichern')
  await report.getByRole('heading', { name: title, level: 1 }).waitFor()
  const detail = page.url()
  const id = new URLSearchParams(detail.split('?').at(-1)).get('entry')
  assert.ok(id)
  const record = Stored.parse(await ok(await owner.call('documents/report/' + id)))
  assert.equal(record.body.kind, 'report')
  assert.equal(record.body.language, 'en')
  assert.deepEqual(record.body.period, source.snapshot?.current.period)
  assert.equal(record.body.sections.length, 1)
  assert.equal(record.body.layout, 'letter')
  assert.equal(record.body.draft, false)
  assert.equal(record.body.sections[0]?.metrics?.find((m) => m.label === 'Page views')?.value, '6')
  assert.match(record.body.sections[0]?.source ?? '', /Crawl Foundry Tracking/)
  assert.doesNotMatch(JSON.stringify(record.body.sections), /alpenrad|private|\/see|redacted/)
  assert.equal(calls.length, callCount)
  await screens('reports-detail')
  await page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset.printRequested = 'yes'
    }
  })
  assert.equal(await action('Kundenfassung ansehen').count(), 0)
  await click('Mit internen Quellen drucken')
  assert.equal(await page.locator('html').getAttribute('data-print-requested'), 'yes')
  await page.emulateMedia({ media: 'print' })
  assert.equal(await page.locator('aside').isVisible(), false)
  assert.equal(await main.getByRole('button').count(), 0)
  assert.ok(await report.isVisible())
  assert.match(await report.innerText(), /Crawl Foundry Tracking/)
  assert.equal((await page.locator('body').innerText()).trim(), (await report.innerText()).trim())
  assert.equal((await page.pdf()).subarray(0, 5).toString(), '%PDF-')
  await page.emulateMedia({ media: 'screen' })

  await ok(await owner.call('sources/disconnect', { id: source.id, feature: 'monitoring' }))
  await page.reload()
  await report.getByText(intro).waitFor()
  assert.equal(await report.getAttribute('lang'), 'en')
  assert.match(await report.innerText(), /Page views\s+6/)
  await click('Alle Berichte')
  await action(title).waitFor()
  await visible('Fertig')
  await screens('reports-list')
  const search = main.getByRole('searchbox', { name: 'Bericht suchen' })
  await search.fill('unknown')
  await visible('Keine Treffer. Passe die Suche oder den Filter an.')
  assert.ok(!page.url().includes('unknown'))
  await search.fill('Garden')
  await click(title)
  await report.getByText(intro).waitFor()
  assert.equal((await owner.call('documents/report/' + id, undefined, site.fixture.b)).status, 404)

  async function visit(profile: string, url: string) {
    const response = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.ok(response.ok())
    await page.goto(url)
    await page.reload()
  }
  await visit('reader', detail)
  await report.getByText(intro).waitFor()
  assert.equal(await action('Löschen').count(), 0)
  await click('Alle Berichte')
  await action(title).waitFor()
  assert.equal(await action('Bericht erstellen').count(), 0)
  const before = schedules
  await click('Messstand prüfen')
  await visible('0 von 2 Quellen mit Messwerten für die Auswahl')
  assert.equal(await main.getByText('Crawl Foundry Tracking', { exact: true }).count(), 0)
  assert.equal(await action('Bericht für Auswahl erstellen').count(), 0)
  assert.equal(schedules, before)
  await page.goto(root + '&entry=new')
  await visible('Dafür fehlt dir die Berechtigung.')
  assert.equal(await action('Bericht speichern').count(), 0)
  await visit('editor', detail)
  await report.getByText(intro).waitFor()
  assert.equal(await action('Löschen').count(), 0)
  await click('Alle Berichte')
  await action('Bericht erstellen').waitFor()
  await visit('owner', detail)
  await click('Löschen')
  await accept('Löschen')
  await visible('Noch keine eigenen Berichte')
  assert.equal((await owner.call('documents/report/' + id)).status, 404)
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('4 of 7 entries')
  await visible('Example data · alpenrad.de')
  await screens('reports-dark')
  await click('November report')
  await report.getByRole('heading', { name: 'November report', level: 1 }).waitFor()
  assert.equal(await report.getAttribute('lang'), 'en')
  assert.match(await report.innerText(), /Page views/)
  await screens('reports-en')
  p.clean()
})
