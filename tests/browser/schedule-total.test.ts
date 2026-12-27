// Every paid schedule shows its end and the most it can cost in total, filled in from the price. The
// list says what is left. A schedule from before has no total and keeps running without one.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { SaveSchedule, SchedulePreview } from '@crawlfoundry/contracts/schedules'
import { featureClient, ok } from '../features.ts'
import { accessibility, stepsFit, verifyLayout, windowEverywhere } from './checks.ts'
import { product } from './product.ts'

// Written only with CF_SHOTS.
const folder = '.agent-work/staging/browser/'
const day = 86_400_000
const ymd = (at: number) => new Date(at).toISOString().slice(0, 10)

await test('the total is suggested, agreed to, shown as left and missing for a schedule from before', async () => {
  await using p = await product(undefined, undefined, undefined, {
    marketPurchases: true,
    simulateKeywords: true,
  })
  const { page, site, dialog, accept, clean } = p
  const pictures = async (name: string) => {
    for (const [width, height] of [
      [1440, 940],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await verifyLayout(page, name + ' ' + width)
      await page.screenshot({ path: `${folder}${name}-${width}.png` })
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  let sent: SaveSchedule | undefined
  let shown: SchedulePreview | undefined
  page.on('request', (request) => {
    if (request.url().endsWith('/automation/save')) sent = SaveSchedule.parse(request.postDataJSON())
  })
  page.on('response', async (response) => {
    if (response.url().endsWith('/automation/preview') && response.ok())
      shown = SchedulePreview.parse(await response.json())
  })
  const field = (name: string) => dialog.getByLabel(name, { exact: true })
  const total = field('Max. insgesamt (EUR)')
  const end = field('Endet am')
  const euro = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')
  // The main button of the step in view.
  const save = dialog.locator('.step-form .actions [type=submit]').and(page.locator(':enabled'))
  const toCosts = async () => {
    await accept('Weiter')
    await accept('Weiter')
    await save.waitFor()
  }

  // Nobody has to type anything. An earlier end lowers the total.
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.a)
  await page.locator('.auto-ctl').click()
  await save.waitFor()
  await dialog.locator('.auto-numbers', { hasText: /\d/ }).waitFor()
  assert.ok(shown?.limits.totalCents && shown.rhythm?.endDate)
  assert.equal(await end.inputValue(), shown.rhythm.endDate)
  await accessibility(page)
  await stepsFit(page, 'gesamt-neu')
  assert.equal(await total.inputValue(), euro(shown.limits.totalCents))
  await dialog.getByText(new RegExp(`^${shown.runs} Läufe bis `)).waitFor()
  await accessibility(page)
  const long = shown.limits.totalCents
  await accept('Zurück')
  await accept('Zurück')
  await end.fill(ymd(Date.now() + 28 * day))
  await toCosts()
  await dialog.getByText(/^[345] Läufe bis /).waitFor()
  await save.waitFor()
  const short = shown.limits.totalCents
  assert.ok(short < long)
  // Emptied, a field follows the price again.
  await total.fill('0,50')
  await total.fill('')
  assert.equal(await total.getAttribute('placeholder'), euro(short))
  await dialog
    .getByRole('button', { name: `Kostenpflichtig aktivieren · max. ${euro(short)} € insgesamt` })
    .click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(Object.keys(sent!), ['previewId'])
  await page.getByText(`noch ${euro(short)} € von ${euro(short)} €`).waitFor()
  await pictures('gesamt-bestand')

  // Another name costs nothing more. A higher total is a new consent.
  await edit()
  await field('Name des Zeitplans').fill('Links im Blick')
  await stepsFit(page, 'gesamt-aendern')
  await dialog.getByText(`noch ${euro(short)} € übrig`).waitFor()
  await dialog.getByRole('button', { name: 'Änderungen speichern' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.ok(sent && 'scheduleId' in sent && sent.name === 'Links im Blick')
  await edit()
  await toCosts()
  await total.fill('90')
  await dialog.getByText('zählt ab dem Speichern neu').waitFor()
  await accept('Kostenpflichtig speichern · max. 90,00 € insgesamt')
  await dialog.waitFor({ state: 'detached' })
  await page.getByText('noch 90,00 € von 90,00 €').waitFor()

  // A schedule from before this limit existed.
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query('ALTER TABLE jobs.automation_schedule DISABLE TRIGGER USER')
    await db.query(
      "UPDATE jobs.automation_schedule SET cap_total_cents=NULL,total_since=NULL,rhythm=rhythm-'endDate'",
    )
    await db.query('ALTER TABLE jobs.automation_schedule ENABLE TRIGGER USER')
  } finally {
    await db.end()
  }
  await page.reload()
  await page.getByText('keine Gesamtgrenze').waitFor()
  await pictures('gesamt-alt-bestand')
  await edit()
  assert.equal(await end.inputValue(), '')
  await field('Name des Zeitplans').fill('Wie bisher')
  await stepsFit(page, 'gesamt-alt')
  await dialog.getByText('keine Gesamtgrenze').waitFor()
  assert.equal(await total.inputValue(), '')
  await dialog.getByRole('button', { name: 'Änderungen speichern' }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByText('Wie bisher').first().waitFor()
  await page.getByText('keine Gesamtgrenze').waitFor()

  // Rankings name every item of their price. The same in English.
  const owner = await featureClient(site, 'owner')
  await ok(
    await owner.call('keywords/import', {
      ...{ market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
      ...{ source: 'manual', list: null, tracked: true, maximumCents: 0 },
      entries: ['rosen pflegen', 'tulpen setzen'].map((phrase) => ({ phrase, topic: null })),
    }),
  )
  await page.evaluate(() => localStorage.setItem('cf.lang', 'en'))
  await page.goto(site.origin + '/jobs/schedules')
  await page.reload()
  await page.getByRole('button', { name: /^Wie bisher/ }).click()
  await page.getByText('no total limit').waitFor()
  await pictures('gesamt-planer-en')
  await p.click('New schedule')
  await dialog
    .getByRole('combobox', { name: 'Tool', exact: true })
    .selectOption({ label: 'Rank tracking' })
  await accept('Next')
  await accept('Next')
  await dialog.getByText(/^\d+ runs until /).waitFor()
  await dialog.getByRole('button', { name: /^Activate with charges · max\. .+ in total$/ }).waitFor()
  assert.ok(await field('Max in total (EUR)').inputValue())
  await windowEverywhere(page, 'gesamt-rankings-en')
  clean()

  async function edit() {
    await page.getByRole('button', { name: 'Bearbeiten' }).first().click()
    await save.waitFor()
  }
})
