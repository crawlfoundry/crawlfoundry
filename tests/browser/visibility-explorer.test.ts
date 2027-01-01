import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { checkAccount } from '@crawlfoundry/core/check-account'
import { checkRunner } from '@crawlfoundry/core/domain-check-runner'
import { openDatabase } from '@crawlfoundry/database'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const privateText = 'private-error-text'
type Product = Awaited<ReturnType<typeof product>>

async function database({ site }: Product) {
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  // A preview already stores its price, so only confirmed orders count as bought.
  const receipts = async () =>
    (
      await pg.query<{ orders: number; calls: number; balance: number; reserved: number }>(
        `SELECT (SELECT count(*)::int FROM jobs.check_order WHERE state<>'quoted') orders,
          (SELECT count(*)::int FROM jobs.check_call) calls,balance,reserved
         FROM billing.wallet WHERE organization_id=$1`,
        [site.fixture.org],
      )
    ).rows[0]!
  return { pg, receipts, [Symbol.asyncDispose]: () => pg.end() }
}
// Plays the worker against a supplier that refuses every question and names what the
// refusal cost. Each turn is a new worker, so nobody waits for the pause between tries.
async function refuse({ site }: Product, status: number, cost: number, ended: () => Promise<boolean>) {
  assert.ok(site.marketSupplier)
  const played = checkAccount(site.marketSupplier, false)
  assert.ok(played?.send)
  const { send } = played
  const account: typeof played = {
    ...played,
    send: async (request) => {
      const raw = await send(request)
      if (request.url.endsWith('/user_data')) return raw
      const answer = JSON.parse(raw) as { tasks: Record<string, unknown>[] }
      const tasks = answer.tasks.map((task) => ({
        ...task,
        status_code: status,
        status_message: privateText,
        cost,
        result: null,
      }))
      return JSON.stringify({ ...answer, cost, tasks })
    },
  }
  const worker = await openDatabase({
    url: site.urls.worker,
    role: 'worker',
    epoch: site.epoch,
    policy,
  })
  try {
    for (let turn = 0; turn < 12 && !(await ended()); turn++)
      await checkRunner(worker, () => account, new AbortController().signal)()
  } finally {
    await worker.close()
  }
}
async function openExplorer({ page, site }: Product) {
  // The former page of the website leads to the tools and keeps the website.
  await page.goto(site.origin + '/o/studio-nord/w/garten-example/ai/explorer')
  await page.waitForURL(/\/tools\/prompts\?site=/u)
  await page.getByRole('heading', { name: 'Werkzeuge', exact: true }).waitFor()
}
async function bothWidths({ page }: Product, name: string) {
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, name + ' ' + String(width))
    await accessibility(page)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}

await test('Prompt Explorer asks after a confirmed price, keeps the answers and moves the question into tracking', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  await using db = await database(p)
  const { page, dialog, click, accept, visible } = p
  const text = 'Wie gut ist Garten?'
  const question = page.getByRole('textbox', { name: 'Frage', exact: true })
  const ask = page.locator('.dc-lead').getByRole('button', { name: /^Fragen/u })
  const before = await db.receipts()

  await openExplorer(p)
  assert.equal(
    await page.getByRole('combobox', { name: 'Marke oder Website' }).inputValue(),
    'garten.example',
  )
  assert.equal(await page.getByRole('combobox', { name: 'Markt und Sprache' }).inputValue(), 'DE|de')
  assert.equal(await ask.isDisabled(), true)
  // Claude costs several times as much as the others, so it starts switched off.
  const engines = page.getByRole('group', { name: 'KI-Systeme', exact: true })
  assert.equal(await engines.getByRole('checkbox', { checked: true }).count(), 5)
  assert.equal(await engines.getByRole('checkbox', { name: /Claude/u }).isChecked(), false)
  await bothWidths(p, 'Explorer start')

  await question.fill(text)
  await ask.click()
  await dialog.getByText('Höchstpreis für alles', { exact: true }).waitFor()
  assert.equal(await dialog.locator('tbody tr').count(), 5)
  await dialog
    .getByText('Dieser Zugang liefert Testdaten. Es entstehen keine Kosten.', { exact: true })
    .waitFor()
  await verifyLayout(page, 'Explorer price')
  await accessibility(page)
  assert.deepEqual(await db.receipts(), before)
  await accept('Abbrechen')
  assert.deepEqual(await db.receipts(), before)

  await ask.click()
  await dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/u }).click()
  // The worker asks one system after the other.
  await page
    .getByRole('heading', { name: 'Wer wird genannt?', exact: true })
    .waitFor({ timeout: 90_000 })
  const address = page.url()
  assert.match(address, /\/checks\/\d+\?site=/u)
  const bought = await db.receipts()
  assert.deepEqual(bought, { ...before, orders: before.orders + 1, calls: before.calls + 5 })

  // Only the own brand was recognized, so nobody counts as named first.
  await page.locator('.tl-lead').getByText('Garten wird von 5 von 5 KI-Systemen genannt.').waitFor()
  const own = page.locator('.tp-table tr.own')
  assert.equal(await own.locator('.tp-place').count(), 5)
  assert.equal(await own.locator('.tp-place.none').count(), 0)
  await visible('Auf welche Websites stützen sich die Antworten?')
  const systems = page.getByRole('group', { name: 'KI-System', exact: true })
  for (const [short, name] of [
    ['Perplexity', 'Perplexity'],
    ['KI-Modus', 'Google KI-Modus'],
  ] as const) {
    await systems.getByRole('button', { name: short, exact: true }).click()
    await page
      .getByRole('region', { name, exact: true })
      .getByText(/gilt als zuverlässiger Anbieter/u)
      .waitFor()
  }
  await bothWidths(p, 'Explorer answers')
  await page.reload()
  await visible('Wer wird genannt?')
  assert.equal(page.url(), address)

  await click('Alle Prüfungen')
  await visible('Frühere Prüfungen')
  await bothWidths(p, 'Explorer list')
  await question.fill(text)
  await ask.click()
  await dialog.getByText(/^Schon geprüft am /u).waitFor()
  await accept('Kostenlos öffnen')
  await visible('Wer wird genannt?')
  assert.equal(page.url(), address)
  assert.deepEqual(await db.receipts(), bought)

  await click('In KI-Sichtbarkeit übernehmen')
  const prompt = dialog.getByRole('textbox', { name: 'Deine Fragen', exact: true })
  await prompt.waitFor()
  assert.equal(await prompt.inputValue(), text)
  assert.equal(await dialog.getByLabel('Markenname', { exact: true }).inputValue(), 'Garten')
  await accept('Weiter')
  await accept('Speichern')
  await page.waitForURL(/\/ai\/prompts/u)
  const saved = await db.pg.query<{ body: Record<string, unknown> }>(
    "SELECT body FROM data.document WHERE workspace_id=$1 AND kind='prompt' AND body->>'text'=$2",
    [p.site.fixture.a, text],
  )
  assert.deepEqual(
    saved.rows.map(({ body: { brand, market, language, tracked } }) => ({
      brand,
      market,
      language,
      tracked,
    })),
    [{ brand: 'Garten', market: 'DE', language: 'de', tracked: true }],
  )

  await page.goto(address)
  await visible('In KI-Sichtbarkeit')
  assert.equal(await page.getByRole('button', { name: 'In KI-Sichtbarkeit übernehmen' }).count(), 0)
  assert.deepEqual(await db.receipts(), bought)
  p.clean()
})

await test('earlier questions stay readable without a new purchase and a refusal by the supplier names its real cost', async () => {
  // No worker runs here. The second half plays it to let the supplier refuse.
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  await using db = await database(p)
  const { page, site, dialog, click, accept, visible } = p
  const text = 'Welche Möbel passen auf kleine Terrassen?'
  const result = {
    citations: [],
    sources: [],
    followUps: [],
    brands: [],
    mentioned: false,
    cited: false,
    maximumCents: 5,
    chargedCents: 4,
    actualUsd: null,
  }
  await db.pg.query(
    `INSERT INTO data.visibility_exploration
     (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,providers,
      maximum_cents,charged_cents,state,results,created_at,finished_at)
     SELECT w.id,w.organization_id,w.customer_id,'test',gen_random_uuid(),$2,'GartenWerk','DE','de','[]',
      15,8,'partial',$3,$4,$4 FROM app.workspace w WHERE w.id=$1`,
    [
      site.fixture.a,
      text,
      JSON.stringify([
        {
          ...result,
          provider: 'openai',
          label: 'ChatGPT',
          model: 'gpt-6-luna',
          state: 'completed',
          response: 'Für Terrassen eignen sich **Alpenrad** und **GartenWerk**.',
          citations: ['https://garten.example/terrasse'],
          sources: ['https://ratgeber.example/moebel'],
          followUps: ['beste gartenmoebel'],
          brands: ['Alpenrad', 'GartenWerk'],
          mentioned: true,
          cited: true,
        },
        {
          ...result,
          provider: 'openrouter',
          label: 'Eigenes Modell',
          model: 'example/own-model',
          state: 'completed',
          response: '**GartenWerk** bietet kompakte Sets.',
          brands: ['GartenWerk'],
          mentioned: true,
        },
        {
          ...result,
          provider: 'gemini',
          label: 'Gemini',
          model: 'gemini-2.5-flash-lite',
          state: 'failed',
          response: null,
          chargedCents: 0,
        },
      ]),
      Date.now() - 86_400_000,
    ],
  )
  const before = await db.receipts()

  await openExplorer(p)
  await visible('Fragen an einzelne Modelle')
  const row = page.getByRole('button', { name: text })
  await row.getByText(/GartenWerk in 2 von 2 Antworten genannt/u).waitFor()
  await bothWidths(p, 'Explorer earlier questions')
  await row.click()

  await page.getByText(/Kosten 0,08\s€\./u).waitFor()
  const systems = page.getByRole('group', { name: 'KI-System', exact: true })
  await page.getByRole('region', { name: 'ChatGPT', exact: true }).getByText('Alpenrad').waitFor()
  await page.getByText('beste gartenmoebel').waitFor()
  await systems.getByRole('button', { name: 'Eigenes Modell', exact: true }).click()
  await page
    .getByRole('region', { name: 'Eigenes Modell', exact: true })
    .getByText(/bietet kompakte Sets/u)
    .waitFor()
  // A failed request must not read like an answer without the brand.
  await systems.getByRole('button', { name: 'Gemini', exact: true }).click()
  await visible('Diese Abfrage ist fehlgeschlagen. Es liegt keine Antwort vor.')
  await bothWidths(p, 'Explorer earlier answers')

  // Another question can finish while this one is open.
  await db.pg.query(
    `INSERT INTO data.visibility_exploration
     (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,providers,
      maximum_cents,charged_cents,state,results,created_at,finished_at)
     SELECT workspace_id,organization_id,customer_id,actor,gen_random_uuid(),'Neuere Frage?',brand,
       market,language,providers,maximum_cents,charged_cents,state,results,$2,$2
     FROM data.visibility_exploration WHERE workspace_id=$1 AND prompt_text=$3`,
    [site.fixture.a, Date.now(), text],
  )
  await click('In KI-Sichtbarkeit übernehmen')
  await visible('In KI-Sichtbarkeit')
  await page.reload()
  await row.click()
  await visible('In KI-Sichtbarkeit')
  await click('In KI-Sichtbarkeit öffnen')
  await page.waitForURL(/\/ai\/prompts\/\d+$/u)
  await page.locator('.kv-detail').getByText(text).first().waitFor()
  await page.goBack()
  await page.waitForURL(/\/tools\/prompts\?site=/u)
  await row.click()
  const { rows } = await db.pg.query<{ kind: string; count: number }>(
    `SELECT kind,count(*)::int count FROM data.document d JOIN data.visibility_exploration e
      ON e.workspace_id=d.workspace_id AND (d.id=e.saved_prompt_id OR d.body->>'prompt'=e.saved_prompt_id::text)
     WHERE d.workspace_id=$1 GROUP BY kind ORDER BY kind`,
    [site.fixture.a],
  )
  assert.deepEqual(rows, [
    { kind: 'answer', count: 2 },
    { kind: 'prompt', count: 1 },
  ])
  await click('Alle Fragen')
  await visible('Fragen an einzelne Modelle')
  assert.deepEqual(await db.receipts(), before)

  const confirm = dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/u })
  const retry = page.getByRole('button', { name: /^Erneut prüfen/u })
  const orders = async () =>
    (
      await db.pg.query<{ state: string; charged: number; calls: number; steps: number; usd: number }>(
        `SELECT o.state,o.charged_cents charged,count(k.id)::int calls,count(DISTINCT k.step)::int steps,
          sum(k.actual_usd)::float8 usd
         FROM jobs.check_order o LEFT JOIN jobs.check_call k ON k.order_id=o.id
         WHERE o.state<>'quoted' GROUP BY o.id ORDER BY o.accepted_at`,
      )
    ).rows
  const refused = async (status: number, cost: number) => {
    await confirm.click()
    await visible('Deine Frage wird gestellt')
    await refuse(p, status, cost, async () => (await orders()).every(({ state }) => state === 'settled'))
    await visible('Die Prüfung ist fehlgeschlagen')
    await visible('Der Datenanbieter hat die Anfrage abgelehnt.')
    await page.reload()
    await visible('Die Prüfung ist fehlgeschlagen')
    assert.equal(await page.getByText(privateText).count(), 0)
  }
  await page.getByRole('textbox', { name: 'Frage', exact: true }).fill('Wie gut ist Garten?')
  await page
    .locator('.dc-lead')
    .getByRole('button', { name: /^Fragen/u })
    .click()
  // A fault stated at zero cost is certainly no purchase, so each system is asked again.
  await refused(50000, 0)
  await visible('Es wurde nichts berechnet')
  const free = { state: 'settled', charged: 0, calls: 15, steps: 5, usd: 0 }
  assert.deepEqual(await orders(), [free])
  await bothWidths(p, 'Explorer refusal')

  // Another try is a new purchase and needs its own confirmation.
  await retry.click()
  await confirm.waitFor()
  await accept('Abbrechen')
  assert.deepEqual(await orders(), [free])
  await retry.click()
  // This refusal cost money, so nobody is asked twice and the page says so.
  await refused(40501, 0.004)
  await page.getByText(/^Berechnet wurden 0,02\s€$/u).waitFor()
  assert.equal(await page.getByText('Es wurde nichts berechnet').count(), 0)
  assert.deepEqual(await orders(), [free, { ...free, calls: 5, usd: 0.02 }])
  p.clean()
})
