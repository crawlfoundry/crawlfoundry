// The trash of a website and of the organization: steps by day, restoring with a clear answer for
// each entry, the icon in the heads and "Undo" right after deleting.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Locator } from 'playwright'
import { agentConnections, automationService, scheduleService, trashService } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { pictures } from './browser.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'
import { visibilityRows } from '../db/visibility-rows.ts'

const minute = 60_000
async function direct(url: string) {
  const client = new Client({ connectionString: url })
  await client.connect()
  return Object.assign(client, { [Symbol.asyncDispose]: () => client.end() })
}
const size = async (part: Locator) => {
  const box = await part.boundingBox()
  assert.ok(box)
  return [Math.round(box.x), Math.round(box.width), Math.round(box.height)]
}

await test('the trash shows steps and brings them back', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, screens } = p
  const { a, org, customerA, owner, editor } = site.fixture
  await using admin = await direct(site.urls.migrate)
  const trash = trashService(site.db)
  const main = page.getByRole('main')
  const toast = page.locator('.closure-toast')
  const both = async (name: string) => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme)
      await screens(name + (theme === 'dark' ? '-dark' : ''))
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  const shot = async (name: string) => {
    if (pictures) await page.screenshot({ path: '.agent-work/staging/browser/' + name + '.png' })
  }
  const now = Date.now()
  const row = async (sql: string, ...values: unknown[]) => {
    const id = randomUUID()
    await admin.query(sql, [id, a, ...values])
    return id
  }
  const list = (name: string) =>
    row(
      `INSERT INTO data.keyword_list(id,workspace_id,name,mode,created_at,updated_at) VALUES($1,$2,$3,'manual',${now},${now})`,
      name,
    )
  const view = (name: string) =>
    row(
      `INSERT INTO data.keyword_saved_view(id,workspace_id,name,state,created_at,updated_at) VALUES($1,$2,$3,'{"order":"phrase","desc":false,"columns":"standard"}',${now},${now})`,
      name,
    )
  const put = (kind: string, ...items: string[]) => trash.put(owner, a, { kind, items })
  // Everything so far happened earlier and belongs to somebody else.
  const earlier = (minutes: number) =>
    admin.query('UPDATE app.trash_entry SET at=at-$1,expires_at=expires_at-$1', [minutes * minute])
  const { connection: claude } = await agentConnections.createConnection(
    site.db,
    owner,
    org,
    site.origin,
    {
      ...{ kind: 'api', label: 'Claude', customerId: customerA, sites: [a] },
      ...{
        rights: { keywords: ['read', 'write', 'delete'] },
        lifetimeDays: null,
        requestId: randomUUID(),
      },
    },
  )
  const last = (change: string, value: string) =>
    admin.query(
      `UPDATE app.trash_entry SET ${change}=$1 WHERE step_id=(SELECT step_id FROM app.trash_entry ORDER BY at DESC,id DESC LIMIT 1)`,
      [value],
    )

  // Nothing deleted yet.
  await page.goto(site.origin + '/#/papierkorb?site=' + a)
  await main.getByText('Der Papierkorb ist leer', { exact: true }).waitFor()
  await both('trash-empty')

  await put('keywords.list', await list('Frühling 2026'))
  await earlier(24 * 24 * 60)
  await put('keywords.view', await view('Fast auf Seite 1'))
  await last('actor', editor.subject)
  await earlier(4 * 24 * 60)
  const { id: plan } = await scheduleService(site.db, { automation: automationService(site.db) }).save(
    owner,
    a,
    { tool: 'audit', name: 'Technik wöchentlich' },
  )
  const taken = await list('Doppelstabmatten')
  await put('keywords.list', await list('Gartenzaun Metall'), taken)
  await put('keywords.view', await view('Sichtschutz mit Kaufabsicht'))
  await put('automation.schedule', plan)
  await last('grant_id', claude.id)
  await earlier(24 * 60)
  const many = Array.from({ length: 23 }, (_, i) => 'Liste ' + (i + 1))
  for (const name of many) await put('keywords.list', await list(name))
  await last('actor', editor.subject)
  await earlier(30)
  await put('keywords.list', await list('Terrassendach'))
  // The name is in use again, so one of four cannot come back.
  await list('Doppelstabmatten')
  await page.reload()
  await main.getByText('Heute', { exact: true }).waitFor()
  await both('trash-page')

  // A choice and an open step move nothing beside them.
  const frame = async () => [
    await size(main.locator('.bin-head')),
    await size(main.locator('.bin-tools')),
    ...(await Promise.all((await main.locator('.bin-row').all()).map(size))),
    ...(await Promise.all((await main.locator('.bin-act .btn').all()).map(size))),
  ]
  const before = await frame()
  const step = main.getByRole('listitem').filter({ hasText: 'Claude für' }).first()
  await step.getByRole('checkbox', { name: 'Gartenzaun Metall auswählen' }).check()
  await main.getByRole('checkbox', { name: /23 Einträge gelöscht auswählen$/ }).check()
  await page.getByText('24 ausgewählt', { exact: true }).first().waitFor()
  assert.deepEqual(await frame(), before)
  await both('trash-selection')
  // The same with the keyboard alone.
  const unfold = main.getByRole('button', { name: 'Einträge zeigen' })
  assert.equal(await unfold.getAttribute('aria-expanded'), 'false')
  await main.getByRole('checkbox', { name: /23 Einträge gelöscht auswählen$/ }).focus()
  await page.keyboard.press('Space')
  await page.getByText('1 ausgewählt', { exact: true }).first().waitFor()
  await page.keyboard.press('Space')
  await page.getByText('24 ausgewählt', { exact: true }).first().waitFor()
  await page.keyboard.press('Tab')
  assert.ok(await unfold.evaluate((node) => node === document.activeElement))
  await page.keyboard.press('Enter')
  await main.getByText('Liste 1', { exact: true }).waitFor()
  assert.deepEqual(await frame(), before)
  await shot('trash-open')
  await page.getByRole('button', { name: 'Auswahl aufheben' }).click()

  // Four come back at once, one says why not and what to do.
  await step.getByRole('button', { name: 'Alle 4 zurückholen' }).click()
  await dialog.getByText('3 von 4 zurückgeholt', { exact: true }).waitFor()
  await dialog.getByText(/^Den Namen gibt es inzwischen wieder/).waitFor()
  await both('trash-result')
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  const state = await admin.query('SELECT state FROM jobs.automation_schedule WHERE id=$1', [plan])
  assert.deepEqual(state.rows, [{ state: 'paused' }])

  // Filters stand in the address.
  await main.getByLabel('Gelöscht von').selectOption({ label: 'Claude für Robin Keller' })
  const roof = main.getByRole('button', { name: 'Terrassendach zurückholen' })
  await roof.waitFor({ state: 'detached' })
  assert.match(page.url(), /who=program-/)
  await main.getByLabel('Gelöscht von').selectOption('')
  await main.getByRole('button', { name: /^Keyword-Datenbank/ }).click()
  assert.match(page.url(), /filter=keywords/)

  // One comes back with a short message.
  await roof.click()
  await toast.getByText('„Terrassendach“ ist wieder da.').waitFor()

  // An answer needs its question. Both come back together in a window that keeps its size.
  const rows = visibilityRows({ app: site.db, admin, fixture: site.fixture })
  const question = await rows.question(a, 'Wer bietet Sichtschutz für den Garten an?')
  const answer = await rows.answer(
    a,
    question,
    'openai',
    now - minute,
    { response: 'Zaunwelt.' },
    null,
    'gpt-5-mini',
  )
  await put('ai_visibility.answer', answer)
  await put('ai_visibility.question', question)
  await page.goto(site.origin + '/#/papierkorb?site=' + a)
  await main.locator('.bin-item').filter({ hasText: 'KI-Antwort' }).getByRole('button').click()
  await dialog.getByText('Die Antwort braucht zuerst ihre Frage', { exact: true }).waitFor()
  await both('trash-needs')
  const window = await size(dialog)
  await dialog.getByRole('button', { name: 'Beide zurückholen' }).click()
  await dialog.getByText('Zurückgeholt', { exact: true }).waitFor()
  assert.deepEqual(await size(dialog), window)
  await shot('trash-needs-done')
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()

  // The way in: the icon of the area. Right after deleting there is "Undo".
  const words = await featureClient(site, 'owner')
  await ok(
    await words.call('keywords/import', {
      ...{ market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
      ...{ tracked: false, maximumCents: 0 },
      ...{ source: 'manual', list: null, entries: [{ phrase: 'gartenzaun', topic: null }] },
    }),
  )
  await page.goto(site.origin + '/#/datenbank?site=' + a)
  const icon = main.getByRole('link', { name: 'Papierkorb', exact: true })
  await icon.waitFor()
  await page.waitForLoadState('networkidle')
  await shot('trash-icon')
  const saved = main.locator('.kr-item').filter({ hasText: 'Gartenzaun Metall' })
  await saved.hover()
  await saved.getByRole('button', { name: 'Liste Gartenzaun Metall bearbeiten' }).click()
  await dialog.getByRole('button', { name: 'Liste löschen' }).click()
  await dialog.getByRole('button', { name: 'Liste löschen' }).click()
  await toast.getByText('„Gartenzaun Metall“ liegt im Papierkorb.').waitFor()
  await both('trash-undo')
  await toast.getByRole('button', { name: 'Rückgängig' }).click()
  await toast.getByText('„Gartenzaun Metall“ ist wieder da.').waitFor()
  await saved.waitFor()
  await icon.click()
  await main.getByText('Neueste zuerst, nach 30 Tagen ist es endgültig weg').waitFor()
  assert.match(page.url(), /filter=keywords/)

  // Every area that deletes something shows the icon once, opened on what belongs there.
  for (const [route, area] of [
    ...[
      ['action', 'actions'],
      ['audit', 'audit'],
      ['backlinks', 'backlinks'],
      ['berichte', 'reports'],
    ],
    ...[
      ['content', 'content'],
      ['datenbank', 'keywords'],
      ['domain', 'domains'],
      ['domains', 'ai_visibility'],
    ],
    ...[
      ['gebiet', 'local'],
      ['keywords', 'research'],
      ['ki/prompts', 'ai_visibility'],
      ['rankings', 'rankings'],
    ],
    ...[
      ['ki/tracking', 'ai_visibility'],
      ['wissen', 'knowledge'],
      ['rankings?ansicht=automation', 'automation'],
    ],
    ['tools?tool=links', 'backlinks'],
  ] as const) {
    await page.goto(`${site.origin}/#/${route}${route.includes('?') ? '&' : '?'}site=${a}`)
    const link = main.getByRole('link', { name: 'Papierkorb', exact: true })
    await link.waitFor()
    assert.match(
      (await link.getAttribute('href')) ?? '',
      new RegExp('/trash\\?filter=' + area + '$'),
      route,
    )
    await page.waitForLoadState('networkidle')
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await shot(`trash-head-${route.replaceAll(/\W/g, '-')}-${width}`)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  }

  // In English and for the organization.
  await page.goto(site.origin + '/#/papierkorb?site=' + a + '&filter=keywords')
  assert.equal(await toast.getByRole('button', { name: 'Rückgängig' }).count(), 0)
  await switchLanguage(page, 'EN')
  // The entries are up to a few hours old, so right after midnight they are from yesterday.
  await main
    .getByText(/^(Today|Yesterday)$/)
    .first()
    .waitFor()
  await screens('trash-english')
  await main.getByRole('link', { name: 'Studio Nord', exact: true }).click()
  await main.getByText('The trash is empty', { exact: true }).waitFor()
  assert.match(page.url(), /\/trash/)

  p.clean()
})
