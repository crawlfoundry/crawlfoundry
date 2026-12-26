// The AI schedule of a website in the real app: empty, set up, first run, a failed provider,
// asking again, new questions beyond the limit and the order list.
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
import { gemini, simulatedSuppliers } from '../visibility-suppliers.ts'
import { product } from './product.ts'
import { saleClosed } from './sale-closed.ts'

await test('one schedule for all questions and providers', async () => {
  const suppliers = simulatedSuppliers()
  const providers: Record<string, unknown> = { visibility: suppliers.config }
  await using p = await product(providers)
  const { site, page, dialog, click, visible, accept, screens } = p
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

  // Between the price and the consent the limit was used up elsewhere. Nothing was ordered, so the
  // window stays, names the reason and asks for a new price instead of the same order.
  async function refused() {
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
    // The price in the window comes from before the route, so it is asked for once more.
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await click('3 Antworten nachholen')
    await dialog.getByRole('button', { name: /Nachholen/u }).click()
    await dialog.getByText('Das konfigurierte Tages- oder Monatslimit verhindert diesen Kauf.').waitFor()
    await both('vs-retry-refused')
    await dialog.getByRole('button', { name: 'Preis neu berechnen' }).click()
    // The window stays open while it asks for the price, so the button has to be ready first.
    await dialog.getByRole('button', { name: /Nachholen/u, disabled: false }).waitFor()
    // The page also reads on its own. An answer on its way ends first, or two sides would send it.
    await page.unrouteAll({ behavior: 'wait' })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }

  for (const text of [
    'Wer baut Hochbeete?',
    'Welche Hochbeete halten lange?',
    'Was kostet ein Hochbeet?',
  ])
    await ask(text)

  await visit()
  await visible('Alle Fragen regelmäßig messen')
  await both('vs-empty')
  await click('Zeitplan einrichten')
  await dialog.getByText('Preis je Lauf').waitFor()
  await both('vs-setup')
  await dialog.getByLabel('Höchstens je Lauf').fill('0,01')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /im Monat/u }).isDisabled(), true)
  await screens('vs-setup-limit')
  await dialog.getByLabel('Höchstens je Lauf').fill('')
  // The amount for the whole schedule is visible before the approval and needs an end date.
  const total = dialog.getByLabel(/^Insgesamt höchstens bis /u)
  const most = await total.inputValue()
  await total.fill('0,10')
  await dialog.getByText('Der Betrag insgesamt muss für mindestens einen Lauf reichen.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /im Monat/u }).isDisabled(), true)
  await total.fill('')
  assert.equal(await total.inputValue(), most)
  await total.fill('20,00')
  const end = dialog.getByLabel('Endet am')
  const suggested = await end.inputValue()
  await end.fill('')
  await dialog.getByText('Wähle, wann der Zeitplan endet.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /im Monat/u }).isDisabled(), true)
  await end.fill(suggested)
  await dialog.getByRole('button', { name: /im Monat/u }).click()
  await dialog.waitFor({ state: 'hidden' })
  await visible('Nächster Lauf')
  await page.getByText(/^Insgesamt noch 20,00\s€ von 20,00\s€ bis /u).waitFor()
  await screens('vs-planned')

  await run(1)
  await visit()
  await visible('6 von 6')
  await screens('vs-complete')

  suppliers.reply.gemini = () => Promise.reject(new ProviderResponse(400))
  await run(2)
  await visit()
  await visible('3 von 6')
  await page.getByText('Fehlende Antworten kosten nichts.').waitFor()
  await both('vs-partial')
  suppliers.reply.gemini = gemini
  await pg.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
  await click('3 Antworten nachholen')
  await dialog.getByRole('button', { name: /Nachholen/u }).waitFor()
  await both('vs-retry')
  await refused()
  await click('3 Antworten nachholen')
  await saleClosed(p, 'run-batch', /Nachholen/u)
  await click('3 Antworten nachholen')
  await dialog.getByRole('button', { name: /Nachholen/u }).click()
  await dialog.waitFor({ state: 'hidden' })
  await settled(3)
  await visit()
  await visible('von Hand gestartet')

  for (let n = 1; n <= 40; n++) await ask(`Neue Frage ${n} zu Hochbeeten?`)
  await visit()
  await click('Grenze anpassen')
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
  await click('Grenze anpassen')
  await dialog.getByText(/^Gerade ohne Preis: Gemini\./u).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /im Monat/u }).isDisabled(), true)
  await screens('vs-raise-paused')
  await page.unrouteAll({ behavior: 'wait' })
  await page.keyboard.press('Escape')
  await page.reload()
  await click('Grenze anpassen')
  await accept('Ohne diese Fragen weiter')
  await both('vs-waiting')
  await click('Pausieren')
  await visible('Pausiert')

  await page.goto(site.origin + '/#/dashboard?ansicht=jobs')
  await page.getByText('3 von 6').first().waitFor()
  await screens('vs-orders')
  p.clean()
})
