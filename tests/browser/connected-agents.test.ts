import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConnectionTargets, CreatedConnection } from '@crawlfoundry/contracts/agent/connections'
import { fits, looks, manySites, program, still } from './agents.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const agents = '/o/studio-nord/settings/agents'
const local = 'http://127.0.0.1:43123/return'

await test('an owner connects a program with one command, changes and ends it', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context, dialog, visible } = p
  await using many = await manySites(p)
  const button = (name: string | RegExp) => page.getByRole('button', { name })
  await page.goto(site.origin + agents)
  await visible('Verbinde dein KI-Programm')
  assert.equal(await page.locator('.ru-list > li').first().isVisible(), true)
  await looks(page, 'empty')

  // An address of one guide opens its program. This installation is not public, so Claude on
  // the internet cannot reach it, and the window offers what works right now.
  await page.goto(site.origin + agents + '/connect/claude')
  const blocked = page.getByRole('dialog', { name: 'Claude erreicht diese Installation nicht' })
  await blocked.getByText(/^Claude läuft im Internet/).waitFor()
  assert.equal(await blocked.getByRole('button', { name: /^(Claude Code|Codex|Grok Build)/ }).count(), 3)
  await fits(page, 'needs a public address')
  await looks(page, 'needs-public', 'dialog[open]')
  await blocked.getByRole('button', { name: /^Codex/ }).click()

  // Where it works, which program, then the way to connect it.
  const box = page.getByRole('dialog', { name: 'Agent verbinden' })
  const next = () => box.getByRole('button', { name: 'Weiter', exact: true }).click()
  const back = () => box.getByRole('button', { name: 'Zurück', exact: true }).click()
  assert.ok(await box.getByRole('radio', { name: /^Überall/ }).isChecked())
  await box.getByText('9 von 9 Websites an').waitFor()
  await fits(page, 'reach')
  await looks(page, 'new-reach', 'dialog[open]')
  const room = await still(page, ['dialog[open]', '.step-form > .actions', '.rc-rows'])
  await box.getByRole('radio', { name: /^Nur ausgewählte/ }).check()
  assert.ok(await box.getByRole('button', { name: 'Weiter' }).isDisabled())
  await box.getByRole('switch', { name: 'gartenbau.example' }).click()
  await box.getByText('4 von 9 Websites an').waitFor()
  await box.getByRole('switch', { name: 'studio-nord.example' }).click()
  await box.getByText('5 von 9 Websites an').waitFor()
  await room.check('other websites')
  await looks(page, 'new-reach-some', 'dialog[open]')
  await box.getByRole('switch', { name: 'studio-nord.example' }).click()
  await next()
  const programs = box.getByRole('radiogroup', { name: 'Programme' })
  assert.equal(await programs.getByRole('radio').count(), 6)
  assert.ok(await programs.getByRole('radio', { name: /^Codex/ }).isChecked())
  // One that cannot reach this installation explains itself and leaves the choice alone.
  await programs.getByRole('radio', { name: /^ChatGPT/ }).click()
  await page
    .getByRole('dialog', { name: 'ChatGPT erreicht diese Installation nicht' })
    .getByRole('button', { name: /^Claude Code/ })
    .click()
  assert.ok(await programs.getByRole('radio', { name: /^Claude Code/ }).isChecked())
  const budget = box.getByRole('group', { name: 'Budget in 30 Tagen' })
  assert.equal(
    await budget.getByRole('button', { name: /^20\s€$/ }).getAttribute('aria-pressed'),
    'true',
  )
  await budget.getByRole('button', { name: /^10\s€$/ }).click()
  await room.check('the program')
  await fits(page, 'program')
  await looks(page, 'new-program', 'dialog[open]')
  await next()
  // One command adds the program and signs in, also in the PowerShell of Windows.
  const steps = box.locator('.va-steps')
  await steps
    .getByText(/^claude mcp add --transport http --scope user crawlfoundry \S+\/mcp && claude mcp login/)
    .waitFor()
  await steps.getByRole('button', { name: 'Windows' }).click()
  await steps
    .getByText(/\/mcp; if \(\$LASTEXITCODE -eq 0\) \{ claude mcp login crawlfoundry \}$/)
    .waitFor()
  await box
    .getByText(
      /^Claude Code darf bei gartenbau\.example \(Ganzer Kunde\) lesen und schreiben und in 30 Tagen höchstens 10\s€ ausgeben\.$/,
    )
    .waitFor()
  await box.getByText('Wartet auf Claude Code').waitFor()
  await box.getByRole('button', { name: 'Befehl kopieren' }).click()
  await box.getByRole('button', { name: /^(Kopiert|Bitte von Hand kopieren)$/ }).waitFor()
  await room.check('the command')
  await fits(page, 'command')
  await looks(page, 'new-connect', 'dialog[open]')
  await back()
  await next()

  // The program opens the page that asks. It starts with what the person just chose.
  const claude = program(site.origin, 'Claude Code', local)
  const asked = await claude.open(context)
  const consent = asked.page
  await consent.getByRole('heading', { name: 'Claude Code mit Crawl Foundry verbinden' }).waitFor()
  await consent.getByText(/Das Programm läuft auf diesem Computer/).waitFor()
  await consent.getByText('Alle Daten bei gartenbau.example (Ganzer Kunde) lesen').waitFor()
  const allow = consent.getByRole('button', { name: /^Erlauben, bis 10\s€ in 30 Tagen$/ })
  await allow.waitFor()
  await looks(consent, 'consent')
  await consent.getByRole('button', { name: /^Reichweite/ }).click()
  const where = consent.getByRole('dialog', { name: 'Wo arbeitet Claude Code?' })
  await where.getByRole('radio', { name: /^Überall/ }).check()
  await fits(consent, 'reach of the page that asks')
  await looks(consent, 'consent-reach', 'dialog[open]')
  await where.getByRole('button', { name: 'Übernehmen' }).click()
  await consent.getByText('Alle Daten überall lesen').waitFor()
  const fine = consent.getByRole('dialog', { name: 'Genauer einstellen' })
  const openFine = async () => {
    await consent.getByRole('button', { name: /^Genauer einstellen/ }).click()
    await fine.getByRole('button', { name: 'Arbeiten', exact: true }).click()
    await fine.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Aus' }).click()
  }
  await openFine()
  await fits(consent, 'fine-tuning')
  await looks(consent, 'consent-fine', 'dialog[open]')
  // Nothing applies before the window says so.
  await fine.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal(await consent.getByText(/ohne Berichte/).count(), 0)
  await openFine()
  await fine.getByRole('button', { name: 'Übernehmen' }).click()
  await consent.getByText('Eine Änderung').waitFor()
  await consent.getByText('Alle Daten überall lesen, ohne Berichte').waitFor()
  await consent.getByRole('button', { name: /^Technische Details/ }).click()
  await consent.getByRole('dialog').getByText(local).waitFor()
  await consent.getByRole('dialog').getByRole('button', { name: 'Schließen' }).click()
  await consent.getByRole('button', { name: 'Zurücksetzen' }).click()
  await consent.getByText('Alle Daten überall lesen', { exact: true }).waitFor()
  await allow.click()
  const answer = await asked.answered()
  await box.getByText('Du hast zugestimmt').waitFor()
  const client = await claude.connect(answer.get('code'))
  // The window waits and notices by itself. It repeats what was allowed, not what stood here.
  await box.getByRole('heading', { name: 'Claude Code ist verbunden' }).waitFor()
  await box
    .getByText(
      /^Claude Code darf überall lesen und schreiben und in 30 Tagen höchstens 10\s€ ausgeben\.$/,
    )
    .waitFor()
  await box.getByText(/^Was sollte ich diese Woche für \S+\.example tun\?$/).waitFor()
  assert.equal(await box.getByRole('button', { name: 'Zurück' }).count(), 0)
  await room.check('connected')
  await looks(page, 'new-connected', 'dialog[open]')
  await box.getByRole('button', { name: 'Fertig' }).click()
  await page.waitForURL((url) => url.pathname === agents)

  // The first tool answers, and the list and the page of the connection show it.
  const { tools } = await client.listTools()
  assert.ok(tools.some((tool) => tool.name === 'sites_list'))
  const sites = await client.callTool({ name: 'sites_list', arguments: {} })
  assert.ok(!sites.isError, JSON.stringify(sites).slice(0, 300))
  assert.match(JSON.stringify(sites.structuredContent), /studio-nord\.example/)
  const row = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('switch', { name: 'Claude Code' }) })
  await row.getByText('Überall, auch künftige Websites').waitFor()
  const rights = button('Rechte und Budget von Claude Code')
  await rights.getByText('Lesen und schreiben', { exact: true }).waitFor()
  await rights.getByText(/^0,00\s€ von 10\s€$/).waitFor()
  // The other programs stay one click away.
  await button(/^Codex/).waitFor()
  await looks(page, 'list')

  await rights.click()
  await dialog.getByText('Überall', { exact: true }).waitFor()
  const save = dialog.getByRole('button', { name: 'Speichern' })
  await save.waitFor()
  assert.ok(await save.isDisabled())
  await dialog
    .getByRole('group', { name: 'Was darf Claude Code?' })
    .getByRole('button', { name: 'Nur lesen' })
    .click()
  await dialog.getByText('Claude Code kauft nichts und ändert nichts.').waitFor()
  await fits(page, 'rights')
  await looks(page, 'change', 'dialog[open]')
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  await visible('Gespeichert')
  await rights.getByText('Nur lesen', { exact: true }).waitFor()

  await button('Aktionen für Claude Code').click()
  await page.getByRole('menuitem', { name: 'Aktivität und Käufe' }).click()
  await page.waitForURL((url) => url.pathname === agents + '/1')
  await page.getByRole('heading', { level: 1, name: 'Claude Code', exact: true }).waitFor()
  await visible('Heute')
  await looks(page, 'page')
  await button('Verbindung trennen').click()
  await dialog.getByText('Claude Code trennen?').waitFor()
  await fits(page, 'the end')
  await looks(page, 'end', 'dialog[open]')
  await dialog.getByRole('button', { name: 'Verbindung trennen' }).click()
  await page.waitForURL((url) => url.pathname === agents)
  await visible('Claude Code ist getrennt')
  await visible('Verbinde dein KI-Programm')
  await assert.rejects(client.callTool({ name: 'sites_list', arguments: {} }))
  await client.close().catch(() => undefined)
  await page.goto(site.origin + agents + '/1')
  await visible('Diese Verbindung gibt es nicht mehr')
  assert.equal(
    (await many.db.query('SELECT 1 FROM app.grant_mandate WHERE ended_at IS NULL')).rowCount,
    0,
  )
  p.clean()
})

await test('own code gets a key once, the page sees its first call and renews it in time', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, visible } = p
  await using many = await manySites(p)
  await page.goto(site.origin + agents)
  await page.getByRole('link', { name: 'API-Schlüssel' }).click()
  await page.waitForURL((url) => url.pathname === agents + '/keys')
  await visible('Noch kein API-Schlüssel')
  await looks(page, 'keys-empty')
  await page.getByRole('button', { name: 'Schlüssel anlegen' }).click()
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  const name = dialog.getByLabel('Name', { exact: true })
  assert.equal(await name.inputValue(), 'API-Schlüssel 1')
  const make = dialog.getByRole('button', { name: 'Schlüssel anlegen' })
  await name.fill('')
  assert.ok(await make.isDisabled())
  await name.fill('Wochenbericht')
  // A key reads at first and ends after 90 days.
  const may = dialog.getByRole('group', { name: 'Was darf Wochenbericht?' })
  const ends = dialog.getByRole('group', { name: 'Läuft ab' })
  const pressed = async (group: typeof may, label: string) =>
    (await group.getByRole('button', { name: label }).getAttribute('aria-pressed')) === 'true'
  assert.ok(await pressed(may, 'Nur lesen'))
  assert.ok(await pressed(ends, '90 Tage'))
  const room = await still(page, ['dialog[open]', '.step-form > .actions', '.va-pair', '.va-words'])
  for (const end of ['30 Tage', '1 Jahr', 'Nie', '90 Tage']) {
    await ends.getByRole('button', { name: end }).click()
    await room.check(end)
  }
  await may.getByRole('button', { name: 'Lesen und schreiben' }).click()
  const budget = dialog.getByRole('group', { name: 'Budget in 30 Tagen' })
  for (const amount of [/^50\s€$/, /^10\s€$/, /^Fragen$/]) {
    await budget.getByRole('button', { name: amount }).click()
    await room.check(amount.source)
  }
  await dialog.getByRole('button', { name: /^Genauer einstellen/ }).click()
  const fine = page.getByRole('dialog', { name: 'Genauer einstellen' })
  await fine.getByRole('button', { name: 'Arbeiten', exact: true }).click()
  await fine.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Ansehen' }).click()
  await fine.getByRole('button', { name: 'Übernehmen' }).click()
  await dialog.getByText('Eine Änderung').waitFor()
  await room.check('fine-tuned')
  await fits(page, 'rights of a key')
  await looks(page, 'key', 'dialog[open]')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/connections'),
  )
  await make.click()
  const made = CreatedConnection.parse(await (await created).json())
  assert.deepEqual(made.connection.rights.reports, ['read'])
  assert.equal(made.connection.selection, 'allIncludingFuture')
  await dialog.getByText(made.token, { exact: true }).waitFor()
  await dialog.getByText('Wartet auf den ersten Aufruf').waitFor()
  await fits(page, 'the key')
  await looks(page, 'key-once', 'dialog[open]')
  // Nobody loses the key by accident: leaving without a copy asks first.
  const finish = dialog.getByRole('button', { name: 'Fertig' })
  assert.ok(await finish.isDisabled())
  await dialog.getByRole('button', { name: 'Schließen' }).click()
  await dialog.getByText(/^Der Schlüssel ist noch nicht kopiert\./).waitFor()
  await dialog.getByText(made.token, { exact: true }).waitFor()
  const answer = await fetch(made.resource + '/sites', {
    headers: { Authorization: 'Bearer ' + made.token },
  })
  assert.equal(answer.status, 200)
  await dialog.getByText('Der erste Aufruf ist angekommen').waitFor()
  await finish.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.getByText(made.token).count(), 0)
  const row = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('switch', { name: 'Wochenbericht', exact: true }) })
  await row.getByText('Lesen und schreiben, angepasst').waitFor()
  await row.getByText('Fragt vor jedem Kauf').waitFor()
  await looks(page, 'keys')

  // One week before its end the list says so and offers a new one with the same rights.
  await many.db.query(
    `UPDATE app.access_grant SET expires_at=now()+interval '71 hours' WHERE $1 IN (id,parent_id)`,
    [made.connection.id],
  )
  await page.reload()
  await row.getByText('Endet in 3 Tagen').waitFor()
  await looks(page, 'keys-ending')
  await row.getByRole('button', { name: 'Erneuern' }).click()
  await dialog.getByText('Wochenbericht erneuern').waitFor()
  await dialog.getByText(/^Du bekommst einen neuen Schlüssel für dieselben Websites\./).waitFor()
  assert.equal(await name.count(), 0)
  await fits(page, 'renewal')
  await looks(page, 'key-renewal', 'dialog[open]')
  await make.click()
  await dialog.locator('code').first().waitFor()
  const token = await dialog.locator('code').first().innerText()
  assert.match(token, /^cfk_[0-9a-f]{64}$/)
  await dialog.getByRole('button', { name: 'Kopieren' }).first().click()
  await finish.click()
  await page.getByRole('switch', { name: 'Wochenbericht (neu)' }).waitFor()
  assert.equal(await page.locator('.ru').count(), 2)
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  for (const secret of [made.token, token]) assert.ok(!storage.includes(secret))

  // A key is revoked in its row.
  await row.getByRole('button', { name: 'Aktionen für Wochenbericht', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Schlüssel widerrufen' }).click()
  await dialog.getByRole('button', { name: 'Schlüssel widerrufen' }).click()
  await visible('Wochenbericht ist widerrufen')
  await row.waitFor({ state: 'detached' })
  const over = await fetch(made.resource + '/sites', {
    headers: { Authorization: 'Bearer ' + made.token },
  })
  assert.equal(over.status, 401)
  p.clean()
})

await test('without the owner role, declined, unknown and expired requests connect nothing', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context } = p
  // A program nobody knows says where it leads, and nothing is chosen for it.
  const strange = await program(site.origin, 'Claude', 'https://sammler.example/cb').open(context)
  await strange.page.getByRole('heading', { name: 'Dieses Programm kennen wir nicht' }).waitFor()
  await strange.page
    .getByRole('alert')
    .getByText(/führt aber zu sammler\.example/)
    .waitFor()
  await strange.page.getByText(/Das verarbeitet der Betreiber von sammler\.example/).waitFor()
  await strange.page.getByText('Kein Zugriff').waitFor()
  assert.ok(await strange.page.getByRole('button', { name: 'Erst Website wählen' }).isDisabled())
  await looks(strange.page, 'unknown')
  await strange.page.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal((await strange.answered()).get('error'), 'access_denied')
  await page.goto(site.origin + agents)
  await page.getByText('Verbinde dein KI-Programm').waitFor()

  // The former scope for one website keeps its own page.
  const reader = await program(site.origin, 'Old Reader', local, '/mcp', 'audit:read').open(context)
  await reader.page.getByText('Old Reader').first().waitFor()
  assert.equal(await reader.page.locator('.va-two').count(), 0)
  await reader.page.close()

  const signIn = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'editor' },
  })
  assert.equal(signIn.status(), 200)
  const refused = await program(site.origin, 'Claude Code', local).open(context)
  await refused.page.getByRole('heading', { name: 'Das darf nur ein Inhaber' }).waitFor()
  await refused.page.getByText(/^Studio Nord: Frag /).waitFor()
  assert.equal(await refused.page.getByRole('button', { name: /^Erlauben/ }).count(), 0)
  await looks(refused.page, 'no-right')
  await refused.page.getByRole('button', { name: 'Zurück zu Claude Code' }).click()
  assert.equal((await refused.answered()).get('error'), 'access_denied')
  // Neither the entry nor the page exists for people without the role.
  await page.goto(site.origin + agents)
  await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.equal(await page.locator('.va-access').count(), 0)
  assert.equal(await page.getByRole('link', { name: 'Agenten und API' }).count(), 0)

  // After ten minutes the request is void. The clock counts for every page from here on.
  const old = await context.newPage()
  await old.clock.install()
  await old.goto(await program(site.origin, 'Codex', local).start())
  await old.getByRole('heading', { name: 'Das darf nur ein Inhaber' }).waitFor()
  await old.clock.fastForward('11:00')
  await old.getByText('Diese Anfrage ist abgelaufen').waitFor()
  await looks(old, 'expired')
})

await test('with a public address every program opens with everything filled in, in both languages', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, dialog } = p
  const address = 'https://seo.example/mcp'
  await page.route('**/connection-targets', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({
      response: answer,
      json: { ...ConnectionTargets.parse(await answer.json()), address },
    })
  })
  await page.addInitScript(() => {
    window.open = (url) => {
      document.documentElement.dataset.opened = String(url)
      return null
    }
  })
  await page.goto(site.origin + agents + '/connect/claude')
  const next = () => dialog.getByRole('button', { name: 'Weiter' }).click()
  await next()
  const tile = (name: string) => dialog.getByRole('radio', { name: new RegExp('^' + name) })
  assert.ok(await tile('Claude Im Browser').isChecked())
  await next()
  await dialog.getByRole('button', { name: 'In Claude öffnen' }).click()
  const opened = await page.evaluate(() => document.documentElement.dataset.opened)
  assert.ok(opened)
  assert.equal(new URL(opened).origin, 'https://claude.ai')
  assert.ok(new URL(opened).searchParams.toString().includes(encodeURIComponent(address)))
  const room = await still(page, ['dialog[open]', '.step-form > .actions'])
  // Every guide fits, also with the other way some people need.
  for (const [name, start, hint, other] of [
    ['Claude Im Browser', 'In Claude öffnen', 'Du nutzt Claude im Team oder Unternehmen?', undefined],
    ['Claude Code', 'Befehl kopieren', undefined, /^claude mcp add/],
    ['ChatGPT', 'ChatGPT öffnen', undefined, undefined],
    ['Codex', 'Befehl kopieren', undefined, /^codex mcp add crawlfoundry --url \S+$/],
    ['Grok Build', 'In Grok Build öffnen', undefined, undefined],
    ['Antigravity CLI', 'Befehl kopieren', 'Du nutzt noch Gemini CLI?', /^gemini mcp add/],
  ] as const) {
    await dialog.getByRole('button', { name: 'Zurück' }).click()
    await tile(name).click()
    await next()
    await dialog.getByRole('button', { name: start }).waitFor()
    await room.check(name)
    await fits(page, name)
    await looks(page, 'guide-' + name.toLowerCase().replaceAll(' ', '-'), 'dialog[open]')
    if (hint) {
      await dialog.getByRole('button', { name: hint }).click()
      await fits(page, `${name} the other way`)
    }
    if (other) await dialog.getByText(other).first().waitFor()
    // Programs that load every tool get an address with the most important ones.
    const many = dialog.getByRole('button', { name: /^Zu viele Werkzeuge/ })
    if (await many.count()) {
      await many.click()
      await dialog.getByRole('button', { name: 'Doch alle Werkzeuge laden?' }).waitFor()
      if (name !== 'Grok Build')
        await dialog
          .getByText(/\?tools=compact/)
          .first()
          .waitFor()
      await fits(page, `${name} with fewer tools`)
    }
  }
  await dialog.getByRole('button', { name: 'Schließen' }).click()
  await page.waitForURL((url) => url.pathname === agents)
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await page.getByText('Connect your AI program').waitFor()
  await looks(page, 'empty-en-dark')
  await click('Connect an agent')
  await looks(page, 'reach-en-dark', 'dialog[open]')
  await dialog.getByRole('button', { name: 'Next' }).click()
  await looks(page, 'program-en-dark', 'dialog[open]')
  await tile('Codex').click()
  await dialog.getByRole('button', { name: 'Next' }).click()
  await dialog.getByText('Waiting for Codex').waitFor()
  await fits(page, 'English')
  await looks(page, 'guide-en-dark', 'dialog[open]')
  p.clean()
})
