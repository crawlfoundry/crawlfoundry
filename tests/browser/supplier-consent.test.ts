// SE Ranking has a consent for programs of its own, in its window and with its own sentence. The
// one for DataForSEO never changes with it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { exampleRates } from '../keyword-orders.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'
import { looks, still } from './agents.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

const allow = 'Verbundene Programme dürfen gekaufte Daten lesen und einkaufen'
const confirm = 'Damit bestätigst du, dass dein Vertrag mit SE Ranking das erlaubt.'
const programs = '/api/v1/operator/providers/programs'

await test('the administrator allows programs for the account of SE Ranking', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const rates = exampleRates({ channel: 'selfhost' })
  const p = resources.use(
    await product({ keywordRates: rates, externalSend: seRankingStub().check }, undefined, undefined, {
      open: false,
    }),
  )
  const { site, page } = p
  const { owner } = site.fixture
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const consents = async () =>
    (
      await admin.query<{ supplier: string; wording: string; open: boolean }>(
        `SELECT supplier,wording,revoked_at IS NULL AS open FROM billing.supplier_agreement
         WHERE confirmed_by IS NOT NULL ORDER BY created_at,open`,
      )
    ).rows
  const sent: unknown[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === programs) sent.push(request.postDataJSON())
  })
  const guide = guided(page, 'seranking')
  const box = guide.window.getByRole('checkbox', { name: new RegExp('^' + allow) })
  const wording = `${allow}. ${confirm}`
  const address = site.origin + '/admin/providers/seranking'
  const change = async (tick: boolean) => {
    await guide.press('Programme: Ändern')
    await box.setChecked(tick)
    await guide.press('Fertig')
    await guide.window.getByText(tick ? 'Dürfen lesen und einkaufen' : 'Dürfen nicht mitlesen').waitFor()
  }

  await suite.test('while connecting it, by keyboard', async () => {
    await page.goto(address + '?sheet=2')
    await guide.paste('key', seRankingKey)
    await guide.says('Passt.')
    await guide.next()
    await guide.title('Dürfen Programme mitlesen?')
    assert.equal(await box.isChecked(), false)
    await guide.window.getByText(confirm, { exact: true }).waitFor()
    await looks(page, 'consent-second-new', 'dialog[open]')
    const shape = await still(page, ['dialog[open]', '.guide-consent'])
    await box.focus()
    await page.keyboard.press('Space')
    assert.equal(await box.isChecked(), true)
    await shape.check('the box is ticked')
    // Ticking alone agrees to nothing.
    assert.equal(sent.length, 0)
    await guide.next()
    await guide.title('Wie viel höchstens?')
    assert.deepEqual(await consents(), [{ supplier: 'seranking', wording, open: true }])
    assert.partialDeepStrictEqual(sent, [{ supplier: 'seranking', allowed: true, language: 'de' }])
    await guide.press('Einschalten')
    await guide.title('SE Ranking liefert Daten')
  })
  await suite.test('withdrawn and given again without the key', async () => {
    await page.goto(address)
    await guide.title('SE Ranking ist verbunden')
    await change(false)
    assert.deepEqual(await consents(), [{ supplier: 'seranking', wording, open: false }])
    await change(true)
    assert.deepEqual(
      (await consents()).map(({ open }) => open),
      [false, true],
    )
  })
  await suite.test('another key may be another contract', async () => {
    const before = sent.length
    await guide.press('Schlüssel: Ändern')
    await guide.next()
    await guide.paste('key', seRankingKey + '1')
    await guide.says('Programme brauchen deine Erlaubnis noch einmal.')
    await guide.press('Fertig')
    await guide.window.getByText('Dürfen nicht mitlesen').waitFor()
    assert.ok((await consents()).every(({ open }) => !open))
    // The server ends the agreement by itself.
    assert.equal(sent.length, before)
  })
  await suite.test('the first supplier has its own sentence, which nobody ticked', async () => {
    const other = guided(page, 'dataforseo')
    await page.goto(site.origin + '/admin/providers/dataforseo?sheet=2')
    await other.paste('login', 'betrieb@garten.example')
    await other.paste('key', 'nur-fuer-den-test')
    await other.says('Passt.')
    await other.next()
    await other.title('Was darf Daten holen?')
    await other.next()
    await other.window
      .getByText('Damit bestätigst du, dass dein Vertrag mit DataForSEO das erlaubt.')
      .waitFor()
    assert.equal(await other.window.getByRole('checkbox').isChecked(), false)
  })
  p.clean()
})
