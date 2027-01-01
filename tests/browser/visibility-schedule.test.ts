// The AI schedule of a website in the real app: empty, set up in steps, first run, a failed
// provider, asking again, new questions beyond the limit and the order list.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { Client } from 'pg'
import { ProviderResponse } from '../../packages/core/src/providers/provider-http.ts'
import { featureClient, ok } from '../features.ts'
import { distantTime, gemini, simulatedSuppliers } from '../visibility-suppliers.ts'
import { product } from './product.ts'
import { saleClosed } from './sale-closed.ts'

await test('one schedule for all questions and providers', async () => {
  const suppliers = simulatedSuppliers()
  const providers: Record<string, unknown> = { visibility: suppliers.config }
  await using p = await product(providers)
  const { site, page, dialog, click, accept, screens } = p
  const { a, org } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  cleanup.defer(() => pg.end())
  await pg.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  const epoch = (await pg.query<{ epoch: string }>('SELECT epoch FROM app.installation')).rows[0]!.epoch
  const worker = await openDatabase({
    url: site.urls.worker,
    role: 'worker',
    epoch,
    policy,
    onError: (error) => assert.ifError(error),
  })
  cleanup.defer(() => worker.close())
  const owner = await featureClient(site, 'owner')
  const ask = async (text: string) =>
    ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        version: null,
        maximumCents: 0,
        title: text,
        body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
      }),
    )
  const both = async (name: string) => {
    await screens(name)
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await screens(name + '-dark')
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  const visit = async () => {
    await page.goto(site.origin + '/#/ki/tracking?site=' + a + '&ansicht=automation')
  }
  // The date is reached, the run starts and the server answers every question.
  async function run(count: number) {
    await pg.query(
      "UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000 WHERE tool_kind='visibility'",
    )
    await runAutomationPlannerTick(worker)
    await settled(count)
    // The worker closes the finished run in the same tick. An open one skips the next date.
    await reconcileAutomationCompletions(worker)
  }
  async function settled(count: number) {
    for (let n = 0; n < 120; n++) {
      const { rowCount } = await pg.query("SELECT FROM jobs.visibility_batch WHERE state='settled'")
      if (rowCount === count) return
      await page.waitForTimeout(500)
    }
    assert.fail('the run did not end')
  }

  // The missing answers and what they cost at most, where the missing results would stand.
  const again = page
    .locator('.kv-foot')
    .getByRole('button', { name: /^Nachholen\s*höchstens [\d,]+\s€$/u, disabled: false })
  // Between the price and the consent the limit was used up elsewhere. Nothing was ordered, so the
  // reason stays in the open window, and the next click asks for a new price.
  async function refused(inWindow = false) {
    const address = '**/visibility-runs'
    let last: unknown
    await page.route(address, async (route) => {
      const input = route.request().postDataJSON() as { action?: string }
      if (input.action === 'run-batch') {
        // An invalid request changes nothing and carries the headers of a real answer.
        const headers = await route.fetch({ postData: '{}' })
        assert.ok(!headers.ok())
        const json = { ...VisibilityState.parse(last), quote: undefined, issue: 'limit' }
        return route.fulfill({ response: headers, status: 200, json })
      }
      const response = await route.fetch()
      last = await response.json()
      return route.fulfill({ response })
    })
    if (inWindow) await dialog.getByRole('button', { name: /^Nachholen/u }).click()
    else await again.click()
    await dialog.getByText('Das konfigurierte Tages- oder Monatslimit verhindert diesen Kauf.').waitFor()
    if (inWindow) {
      await dialog
        .getByRole('alert')
        .filter({ hasText: /^Nicht gestartet$/ })
        .waitFor()
      assert.equal(await dialog.count(), 1)
      await accept('Verstanden')
      await dialog.getByText('Fehlende Antworten kosten nichts.').waitFor()
    } else await both('vs-retry-refused')
    // The page also reads on its own. An answer on its way ends first, or two sides would send it.
    await page.unrouteAll({ behavior: 'wait' })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await again.waitFor()
  }

  for (const text of [
    'Wer baut Hochbeete?',
    'Welche Hochbeete halten lange?',
    'Was kostet ein Hochbeet?',
  ])
    await ask(text)

  await visit()
  await dialog.getByText('Alle Fragen regelmäßig messen').waitFor()
  await both('vs-empty')
  await accept('Zeitplan einrichten')
  // Three short steps: which questions, who answers, when and for how much.
  await dialog.getByRole('button', { name: 'Alle 3 Fragen', exact: true, pressed: true }).waitFor()
  await dialog
    .getByLabel('Neue Fragen automatisch aufnehmen, solange sie in die Grenze passen')
    .waitFor()
  await accept('Weiter')
  assert.equal(
    await dialog
      .getByRole('checkbox', { name: /Modelle über die Schnittstelle$/u, checked: true })
      .count(),
    2,
  )
  await accept('Weiter')
  await dialog.getByText('Voraussichtlich je Messung').waitFor()
  const hour = await page.evaluate(() => new Date().getHours())
  await dialog.getByRole('combobox', { name: 'Uhrzeit' }).selectOption(distantTime(hour))
  await both('vs-setup')
  const start = dialog.getByRole('button', { name: /im Monat$/u })
  await dialog.getByLabel('Höchstens je Messung').fill('0,01')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await start.isDisabled(), true)
  await screens('vs-setup-limit')
  await dialog.getByLabel('Höchstens je Messung').fill('')
  // The amount for the whole schedule is visible before the approval and needs an end date.
  const total = dialog.getByLabel(/^Insgesamt höchstens bis /u)
  const most = await total.inputValue()
  await total.fill('0,10')
  await dialog.getByText('Der Betrag insgesamt muss für mindestens eine Messung reichen.').waitFor()
  assert.equal(await start.isDisabled(), true)
  await total.fill('')
  assert.equal(await total.inputValue(), most)
  await total.fill('20,00')
  const end = dialog.getByLabel('Endet am')
  const suggested = await end.inputValue()
  await end.fill('')
  await dialog.getByText('Wähle, wann der Zeitplan endet.').waitFor()
  assert.equal(await start.isDisabled(), true)
  await end.fill(suggested)
  await start.click()
  // The window goes back to the schedule, which now says when it measures and what is left.
  await dialog.getByText(/^Läuft, nächste Messung am /u).waitFor()
  await dialog.getByText(/^noch 20,00\s€ frei$/u).waitFor()
  await screens('vs-planned')

  const runs = async () => {
    await visit()
    await accept('Messungen')
  }
  await run(1)
  await runs()
  await dialog.getByRole('row').filter({ hasText: 'Zeitplan' }).getByText('6 von 6').waitFor()
  await screens('vs-complete')

  suppliers.reply.gemini = () => Promise.reject(new ProviderResponse(400))
  await run(2)
  await runs()
  await dialog.getByText('Ohne Antwort: Gemini', { exact: true }).waitFor()
  await dialog.locator('.kv-run').getByRole('button').first().click()
  await dialog.getByText('Fehlende Antworten kosten nichts.').waitFor()
  await dialog.getByText('Der Anbieter hat die Anfrage abgelehnt.').waitFor()
  await dialog.getByRole('button', { name: /^Nachholen/u, disabled: false }).waitFor()
  await both('vs-partial')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  suppliers.reply.gemini = gemini
  await pg.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
  await again.waitFor()
  await both('vs-retry')
  await refused()
  await runs()
  await dialog.locator('.kv-run').getByRole('button').first().click()
  await refused(true)
  // Without enough balance nothing is ordered either, and the window leads to the top-up.
  await page.route('**/visibility-runs', async (route) => {
    const response = await route.fetch()
    const { quote, ...rest } = VisibilityState.parse(await response.json())
    assert.ok(quote)
    const json = { ...rest, quote: { ...quote, availableCents: 0, affordable: false } }
    return route.fulfill({ response, json })
  })
  await again.click()
  await dialog.getByText('Das verfügbare Guthaben reicht für diesen Höchstbetrag nicht aus.').waitFor()
  await both('vs-retry-balance')
  await page.unrouteAll({ behavior: 'wait' })
  await dialog.getByRole('button', { name: 'Guthaben aufladen', exact: true }).click()
  await page.waitForURL(/\/funds/u)
  assert.equal((await pg.query("SELECT FROM jobs.visibility_batch WHERE state<>'settled'")).rowCount, 0)
  await page.goBack()
  await saleClosed(p, page.locator('.kv-foot').getByRole('button', { name: /^Nachholen/u }))
  await again.click()
  await settled(3)
  await again.waitFor({ state: 'detached' })
  await runs()
  await dialog.getByText('Von Hand', { exact: true }).waitFor()

  for (let n = 1; n <= 40; n++) await ask(`Neue Frage ${n} zu Hochbeeten?`)
  await page.goto(site.origin + '/#/ki/tracking?site=' + a)
  await click('Der Zeitplan braucht dich')
  await dialog.getByText(/^\d+ neue Fragen warten auf deine Zustimmung$/u).waitFor()
  await accept('Grenze anpassen')
  await dialog.getByText('Neue Fragen aufnehmen').first().waitFor()
  await screens('vs-raise')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  // A chosen assistant without a price today stays chosen, so nobody can agree without it.
  const table = '**/documents/visibility-schedule'
  await page.route(table, async (route) => {
    const response = await route.fetch()
    const body = VisibilitySchedulePage.safeParse(await response.json())
    if (!body.success) return route.fulfill({ response })
    const offers = body.data.offers.filter((offer) => offer.provider !== 'gemini')
    return route.fulfill({ response, json: { ...body.data, offers } })
  })
  await page.reload()
  await click('Der Zeitplan braucht dich')
  await accept('Grenze anpassen')
  await dialog.getByText(/^Gerade ohne Preis: Gemini\./u).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /im Monat$/u }).isDisabled(), true)
  await screens('vs-raise-paused')
  await page.unrouteAll({ behavior: 'wait' })
  await page.keyboard.press('Escape')
  await page.reload()
  await click('Der Zeitplan braucht dich')
  await accept('Grenze anpassen')
  await accept('Ohne diese Fragen weiter')
  await dialog.getByText(/^\d+ neue Fragen warten auf deine Zustimmung$/u).waitFor()
  await both('vs-waiting')
  await accept('Pausieren')
  await dialog.getByText('Pausiert', { exact: true }).waitFor()

  await page.goto(site.origin + '/#/dashboard?ansicht=jobs')
  await page.getByText('3 von 6').first().waitFor()
  await screens('vs-orders')
  p.clean()
})
