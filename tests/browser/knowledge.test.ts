import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Stored } from '@crawlfoundry/contracts/documents'
import { agentConnections, changeModule, trashService } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'
import { back } from './shell.ts'

await test('website knowledge preserves reviewed text, protects drafts and enforces document versions and roles', async () => {
  await using p = await product()
  const { site, page, click, visible, dialog, accept, context, screens } = p
  const root = site.origin + '/#/wissen?site=' + site.fixture.a
  const main = page.getByRole('main')
  const heading = (name: string) => page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
  const label = (name: string) => main.getByRole('textbox', { name, exact: true })
  const reviewed = main.getByRole('checkbox', { name: 'Ich habe den Inhalt geprüft.' })
  const action = (name: string) => main.getByRole('button', { name, exact: true })
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/save')) writes.push(request.url())
  })
  // The company page: a failed read says so, the empty page asks for the first statement.
  await page.route('**/company/statements', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto(root)
  await click('Erneut versuchen')
  await visible('Was macht dein Unternehmen aus?')
  await click('Wissen hinzufügen')
  await click('Website')
  await visible('Dafür braucht es zuerst ein Site Audit. Es zeigt, welche Seiten es gibt.')
  await page.keyboard.press('Escape')
  // Writing it down oneself happens right in the areas.
  await click('Selbst eintragen')
  await click('Zu „Orte“ hinzufügen')
  await main.getByRole('textbox', { name: 'Text der Aussage' }).fill('Laden in Kiel')
  await screens('knowledge-first')
  await click('Speichern')
  await visible('Laden in Kiel')
  await visible('Alles bestätigt')
  await click('Firmenprofil anlegen')
  const pane = main.getByRole('region', { name: 'Firmenprofil' })
  await pane.getByLabel('Marke').fill('Garten Nord')
  await pane.getByLabel('Zielgruppe').fill('Menschen mit Balkon')
  assert.ok(await action('Speichern').isDisabled())
  await pane.getByLabel('Angebot').fill('Saatgut für kleine Flächen')
  await pane.getByLabel('Ansprache (optional)').fill('Direkt und freundlich')
  await screens('knowledge-profile')
  await click('Speichern')
  await visible('Firmenprofil gespeichert.')
  await pane.waitFor({ state: 'detached' })
  await visible('Saatgut für kleine Flächen')
  await visible('5 von 5')
  // What somebody typed survives a look at a statement.
  await click('Firmenprofil bearbeiten')
  assert.equal(await pane.getByLabel('Ansprache (optional)').inputValue(), 'Direkt und freundlich')
  await pane.getByLabel('Ansprache (optional)').fill('Persönlich und direkt')
  await click('Laden in Kiel')
  await main.getByRole('region', { name: 'Orte' }).waitFor()
  await click('Firmenprofil bearbeiten')
  assert.equal(await pane.getByLabel('Ansprache (optional)').inputValue(), 'Persönlich und direkt')
  await click('Speichern')
  await visible('Persönlich und direkt')

  // Notes keep their own page with a title, a source, dates and tags.
  await main.getByRole('link', { name: 'Notizen', exact: true }).click()
  await action('Laden in Kiel').waitFor()
  assert.match(new URL(page.url()).pathname, /\/knowledge\/notes$/)
  assert.equal(await action('Garten Nord').count(), 0)
  // A new one comes in beside the company page. What was read waits for one look.
  await click('Hinzufügen')
  assert.match(new URL(page.url()).pathname, /\/knowledge\/new$/)
  await click('Datei')
  const input = main.locator('input[type=file]')
  await input.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from([0, 1]) })
  await main.getByRole('alert').waitFor()
  const original = 'Montag bis Freitag\n\n<script>untrusted()</script>'
  await input.setInputFiles({
    name: 'Sommerzeiten.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(original),
  })
  await input.waitFor({ state: 'detached' })
  assert.equal(await label('Titel').inputValue(), 'Sommerzeiten')
  assert.equal(await label('Inhalt').inputValue(), original)
  await click('Später prüfen')
  await visible('„Sommerzeiten“ liegt bei den Notizen, bis du es prüfst.')
  await click('Ansehen')
  await heading('Sommerzeiten')
  await visible('Ungeprüft')
  await click('Bearbeiten')
  await heading('Notiz bearbeiten')
  assert.equal(await label('Quelle (optional)').inputValue(), 'Sommerzeiten.md')
  await label('Quelle (optional)').fill('/kontakt/')
  await label('Schlagwörter (optional, eins pro Zeile)').fill('Service\nÖffnungszeiten')
  await reviewed.check()
  await page.getByRole('link', { name: 'Site Audit', exact: true }).first().click()
  await accept('Weiter bearbeiten')
  assert.equal(await label('Inhalt').inputValue(), original)
  assert.equal(writes.length, 3)
  await screens('knowledge-editor')
  const stored = page.waitForResponse((response) => response.url().endsWith('/documents/save'))
  await click('Speichern')
  const { id } = (await (await stored).json()) as { id?: string }
  await heading('Sommerzeiten')
  await visible('Geprüft')
  await visible('Öffnungszeiten')
  assert.equal(await main.locator('script').count(), 0)
  const detail = page.url()
  assert.match(new URL(detail).pathname, /\/knowledge\/\d+$/)
  assert.ok(id)
  await screens('knowledge-document')
  await back(page, 'Wissen')
  await main.getByRole('table').waitFor()
  await visible('/kontakt/')
  await screens('knowledge-list')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await heading('Knowledge')
  await click('All 2')
  await visible('Reviewed')
  await screens('knowledge-dark')
  await switchTheme(page, 'light')
  await switchLanguage(page, 'DE')
  const search = main.getByRole('searchbox', { name: 'Nach Titel suchen' })
  await search.fill('Sommer')
  await action('Laden in Kiel').waitFor({ state: 'hidden' })
  assert.ok(!page.url().includes('Sommer'))
  assert.ok(
    !(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes('Sommer'),
  )
  await click('Sommerzeiten')
  await back(page, 'Wissen')
  await search.waitFor()
  assert.equal(await search.inputValue(), 'Sommer')
  await click('Sommerzeiten')
  await click('Bearbeiten')
  await label('Inhalt').fill('Mein Entwurf')
  assert.equal(await reviewed.isChecked(), false)

  const writer = await featureClient(site, 'editor')
  const prior = Stored.parse(await ok(await writer.call('documents/note/' + id)))
  assert.equal(prior.body.kind, 'note')
  await ok(
    await writer.call('documents/save', {
      id: prior.id,
      title: prior.title,
      version: prior.version,
      maximumCents: 0,
      body: { ...prior.body, content: 'Neue Öffnungszeiten', reviewed: false },
    }),
  )
  await visible('Dieser Eintrag wurde inzwischen geändert.')
  assert.equal(await label('Inhalt').inputValue(), 'Mein Entwurf')
  assert.ok(await action('Speichern').isDisabled())
  await click('Aktuelle Version laden')
  await visible('Neue Öffnungszeiten')
  await click('Bearbeiten')
  await label('Inhalt').fill('Montag bis Samstag')
  await click('Speichern')
  await heading('Sommerzeiten')
  await visible('Montag bis Samstag')
  await page.reload()
  await visible('Montag bis Samstag')
  await visible('Ungeprüft')
  const saved = Stored.parse(await ok(await writer.call('documents/note/' + id)))
  assert.equal(saved.version, prior.version + 2)

  async function visit(name: string, url: string) {
    const response = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: name },
    })
    assert.ok(response.ok())
    await page.goto(url)
  }
  await visit('reader', detail)
  await visible('Montag bis Samstag')
  await visible('Du hast Lesezugriff.')
  assert.equal(await action('Bearbeiten').count(), 0)
  assert.equal(await action('Löschen').count(), 0)
  // The profile belongs to whoever manages the website, other statements to every editor.
  await page.goto(root)
  await visible('Persönlich und direkt')
  assert.equal(await main.getByRole('button', { name: /[hH]inzufügen$|^Ändern/ }).count(), 0)
  await screens('knowledge-reader')
  await visit('editor', root)
  await visible('Persönlich und direkt')
  assert.equal(await action('Firmenprofil bearbeiten').count(), 0)
  await main.getByRole('button', { name: 'Zu „Orte“ hinzufügen' }).waitFor()
  await page.goto(detail)
  await action('Bearbeiten').waitFor()
  assert.equal(await action('Löschen').count(), 0)
  await visit('owner', detail)
  await click('Löschen')
  await dialog.getByText(/„Sommerzeiten“ in den Papierkorb legen\?/).waitFor()
  await screens('knowledge-trash')
  await accept('Löschen')
  await action('Laden in Kiel').waitFor()
  assert.equal(await action('Sommerzeiten').count(), 0)
  assert.equal((await writer.call('documents/note/' + id)).status, 404)
  const { a, org, customerA, owner } = site.fixture
  const trash = await trashService(site.db).list(owner, a, { kinds: ['knowledge.document'] })
  assert.deepEqual(
    trash.items.map(({ item }) => item),
    [id],
  )

  // Without the area Agents, the proposal of a connected agent waits on this page.
  await changeModule(site.db, owner, a, {
    ...{ feature: 'agents', level: 'organization', enabled: false, version: 0 },
  })
  const { token } = await agentConnections.createConnection(site.db, owner, org, site.origin, {
    ...{ kind: 'api', label: 'Texte', customerId: customerA, sites: [a] },
    ...{ rights: { knowledge: ['read', 'write'] }, lifetimeDays: null, requestId: randomUUID() },
  })
  const sent = await fetch(`${site.origin}/api/v1/sites/${a}/company-profile`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({
      offer: 'Saatgut und Stauden',
      sources: [
        { source: 'site_pages', ref: 'https://garten.example/stauden', quote: 'Stauden für den Balkon' },
      ],
    }),
  })
  assert.equal(sent.status, 200, await sent.text())
  await page.goto(root)
  await visible('Eine Aussage offen')
  await screens('knowledge-proposal')
  await main.getByRole('button', { name: /Saatgut und Stauden/ }).click()
  const proposal = main.getByRole('region', { name: 'Vorschlag der Agenten' })
  await proposal.getByText('Bisher: Saatgut für kleine Flächen', { exact: true }).waitFor()
  await proposal.getByText('Stauden für den Balkon', { exact: true }).waitFor()
  await click('Übernehmen')
  await visible('Das Firmenprofil gilt ab jetzt.')
  await proposal.waitFor({ state: 'detached' })
  await visible('Alles bestätigt')
  await visible('Saatgut und Stauden')
  p.clean()
})
