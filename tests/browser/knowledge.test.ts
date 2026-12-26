import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Stored } from '@crawlfoundry/contracts/documents'
import { agentConnections, changeModule, trashService } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('website knowledge preserves reviewed text, protects drafts and enforces document versions and roles', async () => {
  await using p = await product()
  const { site, page, click, visible, dialog, accept, context, screens } = p
  const root = site.origin + '/#/wissen?site=' + site.fixture.a
  const main = page.getByRole('main')
  const heading = (name: string) => main.getByRole('heading', { name, level: 1, exact: true }).waitFor()
  const label = (name: string) => main.getByRole('textbox', { name, exact: true })
  const reviewed = main.getByRole('checkbox', { name: 'Ich habe den Inhalt geprüft.' })
  const action = (name: string) => main.getByRole('button', { name, exact: true })
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/save')) writes.push(request.url())
  })
  await page.route('**/documents/browse', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto(root)
  await click('Erneut versuchen')
  await visible('Noch kein Wissen hinterlegt')
  await click('Wissen hinzufügen')
  await accept('Markenprofil anlegen')
  await label('Markenname').fill('Garten Nord')
  await label('Zielgruppe').fill('Menschen mit Balkon')
  await label('Angebot').fill('Saatgut für kleine Flächen')
  await label('Tonalität').fill('Direkt und freundlich')
  await click('Speichern')
  await heading('Garten Nord')
  await visible('Saatgut für kleine Flächen')
  // Every entry opens under its own readable number.
  const profile = page.url()
  assert.match(new URL(profile).pathname, /\/knowledge\/\d+$/)
  await click('Bearbeiten')
  assert.equal(await label('Tonalität').inputValue(), 'Direkt und freundlich')
  await label('Tonalität').fill('Persönlich und direkt')
  await click('Speichern')
  await heading('Garten Nord')
  await visible('Persönlich und direkt')
  await screens('knowledge-profile')
  await click('Zurück zu Wissen')
  await visible('Garten Nord')
  await click('Wissen hinzufügen')
  await heading('Dokument hinzufügen')
  const input = main.locator('input[type=file]')
  await input.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from([255]) })
  await main.getByRole('alert').waitFor()
  const original = 'Montag bis Freitag\n\n<script>untrusted()</script>'
  await input.setInputFiles({
    name: 'Sommerzeiten.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(original),
  })
  await input.waitFor({ state: 'hidden' })
  assert.equal(await label('Titel').inputValue(), 'Sommerzeiten')
  assert.equal(await label('Inhalt').inputValue(), original)
  assert.equal(await label('Quelle (optional)').inputValue(), 'Sommerzeiten.md')
  await label('Quelle (optional)').fill('/kontakt/')
  await label('Schlagwörter (optional, eins pro Zeile)').fill('Service\nÖffnungszeiten')
  await reviewed.check()
  await page.getByRole('link', { name: 'Site Audit', exact: true }).first().click()
  await accept('Weiter bearbeiten')
  assert.equal(await label('Inhalt').inputValue(), original)
  assert.equal(writes.length, 2)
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
  assert.notEqual(detail, profile)
  assert.ok(id)
  await screens('knowledge-document')
  await click('Zurück zu Wissen')
  await main.getByRole('table').waitFor()
  await visible('/kontakt/')
  await screens('knowledge-list')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await heading('Knowledge')
  await click('Documents')
  await visible('Reviewed')
  assert.equal(await action('Garten Nord').count(), 0)
  await screens('knowledge-dark')
  await click('All 2')
  await action('Garten Nord').waitFor()
  await click('Light theme')
  await click('Change language · DE')
  const search = main.getByRole('searchbox', { name: 'Nach Titel suchen' })
  await search.fill('Sommer')
  await action('Garten Nord').waitFor({ state: 'hidden' })
  assert.ok(!page.url().includes('Sommer'))
  assert.ok(
    !(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes('Sommer'),
  )
  await click('Sommerzeiten')
  await click('Zurück zu Wissen')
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
  await visit('editor', profile)
  await heading('Garten Nord')
  await visible('Persönlich und direkt')
  assert.equal(await action('Bearbeiten').count(), 0)
  await page.goto(detail)
  await action('Bearbeiten').waitFor()
  assert.equal(await action('Löschen').count(), 0)
  await visit('owner', detail)
  await click('Löschen')
  await dialog.getByText(/„Sommerzeiten“ in den Papierkorb legen\?/).waitFor()
  await screens('knowledge-trash')
  await accept('Löschen')
  await action('Garten Nord').waitFor()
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
  await visible('Vorschlag für das Firmenprofil')
  await screens('knowledge-proposal')
  await click('Firmenprofil prüfen')
  await dialog.getByText('Bisher: Saatgut für kleine Flächen', { exact: true }).waitFor()
  await accept('Bestätigen')
  await visible('Das Firmenprofil ist bestätigt')
  await accept('Fertig')
  await click('Garten Nord')
  await visible('Saatgut und Stauden')
  p.clean()
})
