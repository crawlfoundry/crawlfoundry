import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConnectionTargets, CreatedConnection } from '@crawlfoundry/contracts/agent/connections'
import { looks, program, still } from './agents.ts'
import { product } from './product.ts'

const agents = '/o/studio-nord/settings/agents'
const words = ['claude', 'claude-code', 'chatgpt', 'codex', 'grok-build', 'antigravity', 'own']
const local = 'http://127.0.0.1:43123/return'

await test('an owner connects a program, sees it arrive, changes and ends it', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context, dialog, accept, visible } = p
  const h1 = (name: string | RegExp) => page.getByRole('heading', { level: 1, name }).waitFor()
  await page.goto(site.origin + agents)
  const tiles = page.locator('.va-tiles > li')
  await tiles.first().waitFor()
  // This installation is not public, so programs on this computer come first.
  assert.equal(await tiles.count(), 7)
  assert.match(await tiles.first().innerText(), /^Claude Code/)
  await looks(page, 'connect')

  // A tile leads to the guide in its place. The guide has an address, so the browser and
  // a bookmark lead back to it.
  const pane = page.locator('.va-pane:not([inert])')
  const head = await still(page, ['.va-connect-head'])
  await page.getByRole('link', { name: 'Claude: So geht es', exact: true }).click()
  await page.waitForURL((url) => url.pathname === agents + '/connect/claude')
  await pane.getByText(/läuft im Internet und erreicht deine Installation/).waitFor()
  await pane.getByText(/^Sofort gehen Claude Code, Codex, Grok Build und Antigravity CLI\./).waitFor()
  assert.equal(await page.locator('.va-tiles, dialog[open]').count(), 0)
  await looks(page, 'needs-public')
  await head.check('the head stays between tiles and guide')
  await page.goBack()
  await tiles.first().waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'guide-claude')
  await page.goForward()
  await pane.getByRole('link', { name: 'Claude Code verbinden' }).click()
  await page.waitForURL((url) => url.pathname === agents + '/connect/claude-code')
  await page.reload()

  // Every program takes the same room.
  const list = page.getByRole('navigation', { name: 'Programme', exact: true })
  await pane.getByRole('button', { name: 'Befehl kopieren' }).waitFor()
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const room = await still(page, ['.va-connect', '.va-guide > nav', '.va-panes'])
    for (const word of [...words, 'claude-code']) {
      await list.locator(`a[href$="/connect/${word}"]`).click()
      await page.locator(`.va-pane[data-guide="${word}"]:not([inert])`).waitFor()
      await room.check(`${word} at ${width}`)
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  const room = await still(page, ['.va-connect', '.va-panes'])

  // The guide waits and notices by itself.
  await pane.getByText(/^claude mcp add --transport http .*\/mcp/).waitFor()
  await looks(page, 'guide')
  await pane.getByRole('button', { name: 'Befehl kopieren' }).click()
  await pane.getByText('Wartet auf Claude Code').waitFor()
  await room.check('waiting')
  await looks(page, 'waiting')
  const claude = program(site.origin, 'Claude Code', local)
  const asked = await claude.open(context)
  const consent = asked.page
  await consent.getByRole('heading', { name: 'Claude Code mit Crawl Foundry verbinden' }).waitFor()
  await consent.getByText(/Das Programm läuft auf diesem Computer/).waitFor()
  // The website of the page it was started from is already chosen.
  const website = consent.getByRole('combobox', { name: 'Website' })
  assert.equal(await website.inputValue(), site.fixture.a)
  assert.ok(await consent.getByRole('radio', { name: /^Mitarbeiten und einkaufen/ }).isChecked())
  await consent.getByText(/2,00\s€ je Kauf, 20,00\s€ in 30 Tagen und 60,00\s€ insgesamt/).waitFor()
  await looks(consent, 'consent')
  const fine = consent.getByRole('dialog', { name: 'Genauer einstellen' })
  const reports = fine.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Aus' })
  await consent.getByRole('button', { name: /^Genauer einstellen/ }).click()
  await reports.click()
  await looks(consent, 'consent-fine', 'dialog[open]')
  // Nothing applies before the window says so.
  await fine.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal(await consent.getByText(/außer Berichte/).count(), 0)
  await consent.getByRole('button', { name: /^Genauer einstellen/ }).click()
  await reports.click()
  await fine.getByRole('button', { name: 'Übernehmen' }).click()
  await consent.getByText('Eine Änderung').waitFor()
  await consent.getByText(/außer Berichte/).waitFor()
  await looks(consent, 'consent-changed')
  await consent.getByRole('button', { name: /^Technische Details/ }).click()
  await consent.getByRole('dialog').getByText(local).waitFor()
  await consent.getByRole('dialog').getByRole('button', { name: 'Schließen' }).click()
  await consent.getByRole('button', { name: 'Zurücksetzen' }).click()
  await consent.getByRole('button', { name: /^Verbinden und bis 20\s€ in 30 Tagen erlauben$/ }).click()
  const answer = await asked.answered()
  await pane.getByText('Du hast zugestimmt').waitFor()
  await room.check('agreed')
  const client = await claude.connect(answer.get('code'))
  await pane.getByRole('heading', { name: 'Claude Code ist verbunden' }).waitFor()
  await pane.getByText('Was sollte ich diese Woche für garten.example tun?').waitFor()
  await list.getByRole('link', { name: 'Claude Code Verbunden' }).waitFor()
  await room.check('connected')
  await looks(page, 'connected')
  await page.getByRole('link', { name: 'Alle Programme' }).click()
  await page.waitForURL((url) => url.pathname === agents)

  // The first tool answers, and the list and the page of the connection show it.
  const { tools } = await client.listTools()
  assert.ok(tools.some((tool) => tool.name === 'sites_list'))
  const sites = await client.callTool({ name: 'sites_list', arguments: {} })
  assert.ok(!sites.isError, JSON.stringify(sites).slice(0, 300))
  assert.match(JSON.stringify(sites.structuredContent), /garten\.example/)
  await page.reload()
  await page.locator('.va-table').waitFor()
  const row = page.getByRole('row', { name: /Claude Code/ })
  await row.getByText('Mitarbeiten und einkaufen', { exact: true }).waitFor()
  await row
    .getByText(/^0,00\s€ von 20\s€$/)
    .last()
    .waitFor()
  await looks(page, 'list')
  await row.getByRole('link', { name: /Claude Code/ }).click()
  await page.waitForURL((url) => url.pathname === agents + '/1')
  await h1(/^Claude Code für /)
  await visible('Heute')
  await looks(page, 'page')

  await page.getByRole('button', { name: 'Stufe ändern' }).click()
  const save = dialog.getByRole('button', { name: 'Speichern' })
  assert.ok(await save.isDisabled())
  await dialog.getByRole('radio', { name: /^Ansehen/ }).check()
  await looks(page, 'change', 'dialog[open]')
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.va-facts').getByText('Ansehen', { exact: true }).waitFor()

  await page.getByRole('button', { name: 'Verbindung trennen' }).click()
  await dialog.getByText('Claude Code trennen?').waitFor()
  await looks(page, 'end', 'dialog[open]')
  await accept('Verbindung trennen')
  await page.waitForURL((url) => url.pathname === agents)
  await tiles.first().waitFor()
  await page.getByRole('row', { name: /Claude Code/ }).waitFor({ state: 'detached' })
  await assert.rejects(client.callTool({ name: 'sites_list', arguments: {} }))
  await client.close().catch(() => undefined)
  await page.goto(site.origin + agents + '/1')
  await visible('Diese Verbindung gibt es nicht mehr')
  p.clean()
})

await test('own code gets a key once and the page sees its first call', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, accept } = p
  await page.goto(site.origin + agents)
  await page.getByRole('link', { name: 'Eigenen Code verbinden' }).click()
  await page.waitForURL((url) => url.pathname === agents + '/connect/own')
  const pane = page.locator('.va-pane:not([inert])')
  const step = pane.locator('.va-stage:not([inert])')
  const room = await still(page, ['.va-connect', '.va-panes', '.va-sentence'])
  await pane.getByLabel('Name', { exact: true }).fill('Wochenbericht')
  await pane.getByText('Wochenbericht darf für', { exact: true }).waitFor()
  await room.check('named')
  await looks(page, 'key')
  for (const level of ['view', 'buy', 'work'] as const) {
    await pane.getByRole('combobox', { name: 'Stufe' }).selectOption(level)
    await room.check(level)
  }
  await pane.getByRole('button', { name: /^Genauer einstellen/ }).click()
  await dialog.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Ansehen' }).click()
  await accept('Übernehmen')
  await pane.getByText('Eine Änderung').waitFor()
  await room.check('fine-tuned')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/connections'),
  )
  await pane.getByRole('button', { name: 'Schlüssel erstellen' }).click()
  const made = CreatedConnection.parse(await (await created).json())
  assert.deepEqual(made.connection.rights.reports, ['read'])
  await step.getByText(made.token, { exact: true }).waitFor()
  await step.getByText('Wartet auf den ersten Aufruf').waitFor()
  await room.check('key')
  await looks(page, 'key-once')
  // Another guide in between does not lose the key.
  const list = page.getByRole('navigation', { name: 'Programme', exact: true })
  await list.getByRole('link', { name: /^Codex/ }).click()
  await pane.getByRole('heading', { name: 'Codex verbinden' }).waitFor()
  await list.getByRole('link', { name: /^Eigener Code/ }).click()
  await step.getByText(made.token, { exact: true }).waitFor()
  const answer = await fetch(made.resource + '/sites', {
    headers: { Authorization: 'Bearer ' + made.token },
  })
  assert.equal(answer.status, 200)
  await step.getByRole('heading', { name: 'Wochenbericht ist verbunden' }).waitFor()
  assert.equal(await page.getByText(made.token).count(), 0)
  await room.check('first call')
  await looks(page, 'key-used')
  await step.getByRole('button', { name: 'Rechte und Budget ansehen' }).click()
  await page.getByRole('heading', { level: 1, name: /^Wochenbericht für / }).waitFor()
  await page.getByText('Schlüssel für eigenen Code').waitFor()
  await page.getByText('Mitarbeiten, angepasst').waitFor()
  assert.ok(
    !(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes(made.token),
  )
  p.clean()
})

await test('without the owner role, declined, unknown and expired requests connect nothing', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context } = p
  const list = async () => {
    await page.goto(site.origin + agents)
    await page.locator('.va-tiles > li').first().waitFor()
    return page.locator('.va-table').count()
  }
  // A program nobody knows says where it leads.
  const strange = await program(site.origin, 'Claude', 'https://sammler.example/cb').open(context)
  await strange.page.getByRole('heading', { name: 'Dieses Programm kennen wir nicht' }).waitFor()
  await strange.page
    .getByRole('alert')
    .getByText(/führt aber zu sammler\.example/)
    .waitFor()
  await strange.page.getByText(/Das verarbeitet der Betreiber von sammler\.example/).waitFor()
  await looks(strange.page, 'unknown')
  await strange.page.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal((await strange.answered()).get('error'), 'access_denied')
  assert.equal(await list(), 0)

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
  assert.equal(await refused.page.getByRole('button', { name: 'Verbinden', exact: true }).count(), 0)
  await looks(refused.page, 'no-right')
  await refused.page.getByRole('button', { name: 'Zurück zu Claude Code' }).click()
  assert.equal((await refused.answered()).get('error'), 'access_denied')
  // Neither the entry nor the page exists for people without the role.
  await page.goto(site.origin + agents)
  await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.equal(await page.locator('.va-tiles').count(), 0)
  assert.equal(await page.getByRole('link', { name: 'Verbundene Agenten' }).count(), 0)

  // After ten minutes the request is void. The clock counts for every page from here on.
  const old = await context.newPage()
  await old.clock.install()
  await old.goto(await program(site.origin, 'Codex', local).start())
  await old.getByRole('heading', { name: 'Das darf nur ein Inhaber' }).waitFor()
  await old.clock.fastForward('11:00')
  await old.getByText('Diese Anfrage ist abgelaufen').waitFor()
  await looks(old, 'expired')
})

await test('with a public address Claude opens with everything filled in, in both languages', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click } = p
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
  await page.goto(site.origin + agents)
  const tiles = page.locator('.va-tiles > li')
  await tiles.first().waitFor()
  assert.match(await tiles.first().innerText(), /^Claude\n/)
  await looks(page, 'public')
  await page.getByRole('link', { name: 'Claude verbinden' }).click()
  const pane = page.locator('.va-pane:not([inert])')
  await pane.getByRole('button', { name: 'In Claude öffnen' }).click()
  await pane.getByText('Wartet auf Claude', { exact: true }).waitFor()
  const opened = await page.evaluate(() => document.documentElement.dataset.opened)
  assert.ok(opened)
  assert.ok(opened.startsWith('https://claude.ai/'))
  assert.ok(
    new URL(opened).searchParams.toString().includes(encodeURIComponent('https://seo.example/mcp')),
  )
  const list = page.getByRole('navigation', { name: 'Programme', exact: true })
  // Also with every hint open the area keeps its size.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const room = await still(page, ['.va-connect', '.va-panes'])
    for (const [word, name, start, hint] of [
      ['claude', 'Claude', undefined, 'Du nutzt Claude im Team oder Unternehmen?'],
      ['chatgpt', 'ChatGPT', 'ChatGPT öffnen', undefined],
      ['codex', 'Codex', 'Befehl kopieren', undefined],
      ['grok-build', 'Grok Build', undefined, undefined],
      ['antigravity', 'Antigravity CLI', 'Befehl kopieren', 'Du nutzt noch Gemini CLI?'],
    ] as const) {
      await list.locator(`a[href$="/connect/${word}"]`).click()
      await pane.getByRole('heading', { name: name + ' verbinden' }).waitFor()
      if (start && width > 500) {
        await pane.getByRole('button', { name: start }).click()
        await pane.getByText('Wartet auf ' + name).waitFor()
      }
      await room.check(`${name} at ${width}`)
      if (hint) {
        await pane.getByRole('button', { name: hint }).click()
        await room.check(`${name} the other way at ${width}`)
      }
      if (width > 500) await looks(page, 'guide-' + word)
      if (word === 'antigravity') await pane.getByText(/^gemini mcp add --transport http /).waitFor()
      if (hint) await pane.getByRole('button', { name: /^Du nutzt/ }).click()
      await page.setViewportSize({ width, height: 900 })
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await page.getByRole('heading', { name: 'Connect an agent' }).waitFor()
  await looks(page, 'guide-en-dark')
  await page.getByRole('link', { name: 'All programs' }).click()
  await tiles.first().waitFor()
  await looks(page, 'public-en-dark')
  p.clean()
})
