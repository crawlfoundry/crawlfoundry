// The regular backlink check is set up from the head of the Backlinks page: weekly or monthly,
// with a price, three limits, an end and the alert for lost links already switched on.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Locator } from 'playwright'
import { SaveSchedule, SchedulePreview, SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import { stepsFit, verifyLayout, windowEverywhere } from './checks.ts'
import { product } from './product.ts'

const shots = process.env.CF_SHOTS

// Dates the first run a week back and gives its list one more domain.
async function listBefore(url: string, row: { domain: string; links: number; rank: number }) {
  const db = new Client({ connectionString: url })
  await db.connect()
  try {
    const id = randomUUID()
    const tables = ['data.document', 'data.domain_observation']
    for (const table of tables) await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    const copied = await db.query(
      `INSERT INTO data.document SELECT (jsonb_populate_record(d,jsonb_build_object('id',$1::text,
         'number',d.number+1000,'fingerprint',md5($1::text)||md5($1::text),'body',jsonb_set(jsonb_set(d.body,'{date}',
         to_jsonb(to_char((d.body->>'date')::date-7,'YYYY-MM-DD'))),'{report,rows}',
         (d.body#>'{report,rows}')||$2::jsonb)))).* FROM data.document d WHERE d.kind='linkReport'`,
      [id, JSON.stringify([row])],
    )
    assert.equal(copied.rowCount, 1)
    await db.query(
      `INSERT INTO data.domain_observation SELECT (jsonb_populate_record(o,jsonb_build_object('id',gen_random_uuid(),
         'document_id',$1::text,'observed_day',to_char(o.observed_day::date-7,'YYYY-MM-DD')))).*
       FROM data.domain_observation o WHERE o.module='referrers'`,
      [id],
    )
    await db.query(
      "UPDATE jobs.automation_run SET slot_at=slot_at-604800000,summary=summary||jsonb_build_object('documentId',$1::text)",
      [id],
    )
    for (const table of tables) await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  } finally {
    await db.end()
  }
}

await test('a backlink check is set up, run and opened from its page', async () => {
  await using p = await product(undefined, undefined, undefined, {
    marketPurchases: true,
    simulateKeywords: true,
  })
  const { page, site, dialog, clean } = p
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` })
  }
  // The next tick of the planner brings the result, which the page may not ask for itself.
  const until = async (target: Locator) => {
    for (let i = 0; i < 60 && !(await target.isVisible()); i++) {
      await page.waitForTimeout(1000)
      await page.goto(page.url())
      await page.getByText('Letzte geplante Läufe').waitFor()
      await page.waitForLoadState('networkidle')
    }
    await target.waitFor()
  }
  let priced: SchedulePreviewInput | undefined
  let sent: SaveSchedule | undefined
  page.on('request', (request) => {
    if (request.url().endsWith('/automation/preview'))
      priced = SchedulePreviewInput.parse(request.postDataJSON())
    if (request.url().endsWith('/automation/save')) sent = SaveSchedule.parse(request.postDataJSON())
  })
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.a)
  const control = page.locator('.auto-ctl')
  await control.waitFor()
  await shot('backlinks-kopf')
  await control.click()
  await dialog.getByText('Alle Domains, die auf garten.example verlinken').waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Täglich', exact: true }).count(), 0)
  // What a limit means and what it is compared with stands at the limit itself.
  const hints = dialog.locator('.auto-toggle-row[title]')
  const texts = await hints.evaluateAll((all) => all.map((el) => el.getAttribute('title') ?? ''))
  assert.equal(texts.length, 2)
  assert.match(
    texts[0]!,
    /Autorität ab 30.*Spam-Wert unter 60.*Nofollow.*Zusatzliste.*1\.000.*Verglichen wird/s,
  )
  assert.match(
    texts[1]!,
    /neue Domains.*zwei vollständigen Listen.*1\.000.*Autorität ab 30.*Spam-Wert unter 60.*Nofollow.*Verglichen wird/s,
  )
  await dialog.locator('.auto-numbers', { hasText: /\d/ }).waitFor()
  await stepsFit(page, 'zeitplan-links')
  await dialog.locator('.auto-cost-box > div', { hasText: /Preis gültig bis.*\d/s }).waitFor()
  await dialog.getByText('bis zu 1.000').waitFor()
  // Each limit shows its name once. The field keeps it for screen readers.
  for (const name of ['Max. pro Lauf (EUR)', 'Max. pro Monat (EUR)', 'Max. insgesamt (EUR)']) {
    const label = dialog.getByRole('textbox', { name }).locator('xpath=preceding-sibling::span')
    assert.ok((await label.boundingBox())!.width <= 1)
  }
  await dialog.getByRole('button', { name: /^Kostenpflichtig aktivieren/ }).click()
  await dialog.waitFor({ state: 'detached' })
  // What is saved is the priced draft. Nobody typed an amount or an end.
  assert.deepEqual(Object.keys(sent!), ['previewId'])
  assert.deepEqual([priced?.tool, priced?.limits], ['backlinks', undefined])
  assert.ok(priced?.scope?.kind === 'links' && !priced.scope.lostLinks)
  assert.partialDeepStrictEqual(priced?.rhythm, { frequency: 'weekly', weekdays: [1] })
  const rules = Object.fromEntries((priced?.alerts ?? []).map((rule) => [rule.event, rule]))
  assert.partialDeepStrictEqual(rules.threshold_reached, {
    enabled: true,
    threshold: { metric: 'links_lost', value: 1 },
  })
  assert.equal(rules.finished?.enabled, false)
  await page.getByText('Verweisende Domains', { exact: true }).waitFor()
  // One website has one check.
  assert.equal(await page.getByRole('button', { name: 'Neuer Zeitplan' }).count(), 0)
  await page.getByRole('button', { name: 'Jetzt ausführen' }).first().click()
  await page.getByText('Lauf gestartet.').waitFor()
  // The simulated order arrives and the planner closes the run.
  await until(page.getByText('Abgeschlossen', { exact: true }).first())
  await shot('backlinks-zeitplan')
  await verifyLayout(page, 'backlink schedule')
  const { height, width } = page.viewportSize()!
  for (const size of [1200, 1440, 1700, 1920]) {
    await page.setViewportSize({ width: size, height })
    const cut = await page
      .locator('.auto-widget h2, .auto-widget .auto-table-wrap, .auto-widget-list b')
      .evaluateAll((all) =>
        all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent),
      )
    assert.deepEqual(cut, [], `cut off at ${size}`)
    await shot(`zeitplan-${size}`)
  }
  await page.setViewportSize({ width, height })

  // Last week's list had one more strong domain. The bell names it once and leads to the check.
  await listBefore(site.urls.migrate, { domain: 'zeitung.example', links: 4, rank: 620 })
  await page.getByRole('button', { name: 'Jetzt ausführen' }).first().click()
  await page.getByText('Lauf gestartet.').waitFor()
  const unread = page.getByRole('button', { name: /^1 ungelesene/ })
  await until(unread)
  await unread.click()
  const alert = page.getByTitle(/Verloren · eine wichtige Domain · zeitung\.example \(Autorität 62\)/)
  await alert.waitFor()
  await shot('backlinks-meldung')
  await alert.click()
  await page.getByText('Letzte geplante Läufe').waitFor({ state: 'detached' })
  assert.match(page.url(), /backlinks/)
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('backlinks-zeitplan-mobil')
  clean()
})

await test('the optional loss list is priced separately before consent', async () => {
  await using p = await product(undefined, undefined, undefined, {
    marketPurchases: true,
    simulateKeywords: true,
  })
  const { page, site, dialog } = p
  let saved = false
  page.on('request', (r) => {
    if (r.url().endsWith('/automation/save')) saved = true
  })
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.a)
  await page.locator('.auto-ctl').click()
  const extra = dialog.getByRole('checkbox', { name: /Verlorene Links zusätzlich prüfen/ })
  assert.equal(await extra.isChecked(), false)
  const quote = page.waitForResponse((response) => {
    if (!response.url().endsWith('/automation/preview')) return false
    const { scope } = SchedulePreviewInput.parse(response.request().postDataJSON())
    return scope?.kind === 'links' && !!scope.lostLinks
  })
  await extra.check()
  const { expected, previewId } = SchedulePreview.parse(await (await quote).json())
  assert.ok(previewId && expected.linkLists)
  assert.deepEqual(
    expected.linkLists.map((item) => item.list),
    ['referrers', 'lostLinks'],
  )
  assert.equal(
    expected.perRunCents,
    expected.linkLists.reduce((sum, item) => sum + item.maximumCents, 0),
  )
  await stepsFit(page, 'zeitplan-verluste')
  await dialog.getByText('Verlorene Links bei gekürzter Liste').waitFor()
  // A changed plan is only left after asking.
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Verwerfen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(saved, false)
  p.clean()
})

// Connect and a supplier file have no price the planner could read.
await test('without an own supplier account the dialog says so and saves nothing', async () => {
  await using p = await product(undefined, undefined, undefined, { simulateKeywords: true, open: false })
  const { page, site, dialog, clean } = p
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.a)
  await page.locator('.auto-ctl').click()
  await dialog
    .getByText(/^Regelmäßige Backlink-Prüfungen brauchen ein eigenes DataForSEO-Konto/)
    .filter({ visible: true })
    .waitFor()
  // Without a price there is no amount to agree to, so nothing leads there.
  assert.ok(await dialog.getByRole('button', { name: 'Weiter', exact: true }).isDisabled())
  assert.equal(await dialog.getByRole('button', { name: /aktivieren/ }).count(), 0)
  await windowEverywhere(page, 'zeitplan-links-ohne-konto')
  if (shots) await page.screenshot({ path: `${shots}/backlinks-ohne-konto.png` })
  clean()
})
