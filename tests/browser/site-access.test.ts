// Who gets to one website: one page with every program and key, whether it comes from
// everywhere, from the client or from this website, with its switch and the keys from before.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { connections, fits, looks, manySites, program, still } from './agents.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const root = '/o/studio-nord/w/garten-example/settings'

await test('one page says who works with a website and turns it on and off right there', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context, dialog, accept, visible } = p
  await using many = await manySites(p)
  const button = (name: string | RegExp) => page.getByRole('button', { name })
  const toggle = (name: string) => page.getByRole('switch', { name, exact: true })
  const row = (name: string) => page.getByRole('listitem').filter({ has: toggle(name) })
  const says = async (name: string, reach: string, on: boolean) => {
    await row(name).getByText(reach, { exact: true }).waitFor()
    assert.equal(await toggle(name).getAttribute('aria-checked'), String(on), name + ': ' + reach)
  }

  // Nothing yet. The window starts with this website and nothing else.
  await page.goto(site.origin + root + '/access')
  await visible('Verbinde dein KI-Programm')
  await visible('Zugriff auf garten.example')
  await looks(page, 'site-empty')
  await button('Agent verbinden').click()
  const box = page.getByRole('dialog', { name: 'Agent verbinden' })
  assert.ok(await box.getByRole('radio', { name: /^Nur ausgewählte/ }).isChecked())
  await box.getByText('1 von 9 Websites an').waitFor()
  assert.equal(
    await box.getByRole('switch', { name: 'garten.example', exact: true }).getAttribute('aria-checked'),
    'true',
  )
  await fits(page, 'one website')
  await looks(page, 'site-new', 'dialog[open]')
  await box.getByRole('button', { name: 'Schließen' }).click()

  // Two programs sign in, two keys and one key from before join them.
  const api = await connections(p)
  const signIn = async (name: string, port: number) => {
    const client = program(site.origin, name, `http://127.0.0.1:${String(port)}/return`)
    const asked = await client.open(context)
    await asked.page.getByRole('button', { name: /^Erlauben/ }).click()
    const answer = await asked.answered()
    await asked.page.close()
    return client.connect(answer.get('code'))
  }
  const claude = await signIn('Claude Code', 43131)
  await claude.callTool({ name: 'sites_list', arguments: {} })
  const codex = await signIn('Codex', 43132)
  const stored = (await api.list()).find(({ label }) => label === 'Codex')
  assert.ok(stored)
  await api.change(stored.id, { selection: 'selected', customers: [many.customers.garden] })
  await api.create({
    label: 'Shopabgleich',
    selection: 'selected',
    sites: [many.site('garten.example')],
  })
  await api.create({
    label: 'Ein Wochenbericht',
    selection: 'selected',
    sites: [many.site('radhaus.example')],
  })
  const owner = await featureClient(site, 'owner')
  await ok(
    await owner.call('settings/readers', {
      requestId: randomUUID(),
      client: 'external-reader',
      domain: 'garten.example',
      kind: 'api',
      scope: 'audit:read',
      confirmed: true,
    }),
  )

  await page.reload()
  await says('Claude Code', 'Gilt überall, also auch hier', true)
  await says('Codex', 'Gilt für den ganzen Kunden', true)
  await says('Shopabgleich', 'Einzeln eingeschaltet', true)
  await says('Ein Wochenbericht', 'Kein Zugriff', false)
  await row('Claude Code')
    .getByText(/^Heute /)
    .waitFor()
  await row('Shopabgleich').getByText('Noch nie', { exact: true }).waitFor()
  // Whoever works here stands first, the keys from before come last.
  const order = await page.locator('.sa-table .ru-name strong').allInnerTexts()
  assert.deepEqual(order, [
    'Claude Code',
    'Codex',
    'Shopabgleich',
    'Ein Wochenbericht',
    'external-reader',
  ])
  await visible('Ältere Zugänge')
  await looks(page, 'site-access')
  // No way around in circles: only the actions of a row lead to another page.
  assert.equal(await page.locator('.site-settings-main a[href]').count(), 0)

  // Off, back and on again without a row that moves. The switch moves at once, the server
  // follows.
  const turn = async (name: string) => {
    const saved = page.waitForResponse((r) => r.url().endsWith('/change'))
    await toggle(name).click()
    assert.equal((await saved).status(), 200)
  }
  const places = await still(page, ['.sa-heads', '.sa-table .ru >> nth=1', '.sa-table .ru >> nth=3'])
  await turn('Codex')
  await says('Codex', 'Hier ausgeschaltet, sonst beim ganzen Kunden', false)
  await places.check('a program is off')
  await looks(page, 'site-off')
  await button('Rückgängig').click()
  await says('Codex', 'Gilt für den ganzen Kunden', true)
  await turn('Ein Wochenbericht')
  await says('Ein Wochenbericht', 'Einzeln eingeschaltet', true)
  await places.check('a key is on')
  const reach = (await api.list()).find(({ label }) => label === 'Ein Wochenbericht')
  assert.deepEqual(reach?.sites.map(({ domain }) => domain).sort(), [
    'garten.example',
    'radhaus.example',
  ])
  // Without its last website a key would end, so that is a question.
  await toggle('Shopabgleich').click()
  await dialog.getByText(/^Das ist die letzte Website von Shopabgleich\./).waitFor()
  await accept('Behalten')
  await says('Shopabgleich', 'Einzeln eingeschaltet', true)

  // The connections name the programs, and nothing below reads like one of them.
  await page.goto(site.origin + root + '/connections')
  await visible('Claude Code, Codex, Ein Wochenbericht, Shopabgleich')
  await button('Verbundene Programme verwalten')
    .or(page.getByRole('link', { name: 'Verbundene Programme verwalten' }))
    .waitFor()
  const own = page.locator('.panel').filter({ hasText: 'KI der Crawl-Foundry-Agenten' })
  await own.getByText('Claude-Abo', { exact: true }).waitFor()
  assert.equal(await own.getByText('Kein Abo hinterlegt').count(), 3)
  assert.equal(await own.getByText(/Claude Code|Codex/).count(), 0)
  await looks(page, 'site-connections')
  await page.getByRole('link', { name: 'Verbundene Programme verwalten' }).click()
  await page.waitForURL((url) => url.pathname === root + '/access')

  // The key from before ends for good.
  await button('Widerrufen · external-reader').click()
  await dialog.getByText(/^Der Client kann damit keine weiteren Ergebnisse/).waitFor()
  await fits(page, 'revoke')
  await looks(page, 'site-revoke', 'dialog[open]')
  await accept('Widerrufen')
  await visible('external-reader ist widerrufen')
  await page.getByText('Ältere Zugänge').waitFor({ state: 'detached' })

  // One step to the page of the program itself.
  await button('Aktionen für Claude Code').click()
  await page.getByRole('menuitem', { name: 'Aktivität und Käufe' }).click()
  await page.waitForURL((url) => /^\/o\/studio-nord\/settings\/agents\/\d+$/.test(url.pathname))

  await page.goto(site.origin + root + '/access')
  await switchTheme(page, 'dark')
  await looks(page, 'site-dark')
  await switchTheme(page, 'light')
  await switchLanguage(page, 'EN')
  await visible('Access to garten.example')
  await looks(page, 'site-english')
  await page.goto(site.origin + root + '/connections')
  await page.getByText('AI of the Crawl Foundry agents').waitFor()
  await looks(page, 'site-connections-english')
  await switchLanguage(page, 'DE')

  // Nobody else sees the list, and nothing asks the server for what it would refuse.
  const refused: string[] = []
  page.on('response', (answer) => {
    if (answer.status() >= 400) refused.push(`${String(answer.status())} ${answer.url()}`)
  })
  const signInAs = async (profile: 'owner' | 'editor' | 'reader') => {
    // The page of the person before must not ask again with an ended session.
    await page.goto('about:blank')
    const login = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.equal(login.status(), 200)
  }
  const locked = async (name: string) => {
    await page.goto(site.origin + root + '/access')
    await visible('Nur Inhaber sehen, wer Zugriff hat')
    const nav = page.getByRole('navigation', { name: 'Bereiche der Einstellungen' })
    await nav.getByRole('link', { name: 'Crawler' }).waitFor()
    assert.equal(await nav.getByRole('link', { name: 'Zugriff', exact: true }).count(), 0, name)
    for (const role of ['switch', 'alert'] as const)
      assert.equal(await page.getByRole(role).count(), 0, name + ' ' + role)
    assert.equal(await button(/Agent verbinden|Widerrufen/).count(), 0, name)
    assert.equal(await page.getByText('Ein Wochenbericht').count(), 0, name)
  }
  await signInAs('reader')
  await locked('a reader')
  assert.equal(await page.getByText(/Programme? arbeite/).count(), 0)
  await looks(page, 'site-locked')
  await signInAs('editor')
  await locked('an employee')
  // How many programs there are is known to whoever manages the website.
  await signInAs('owner')
  await p.grant(site.fixture.editor.subject, {
    role: 'member',
    scope: 'site',
    level: 'manage',
    billing: false,
    targets: [site.fixture.a],
  })
  await signInAs('editor')
  await locked('the manager of the website')
  await visible('4 Programme arbeiten mit dieser Website.')
  await looks(page, 'site-manager')
  await page.goto(site.origin + root + '/connections')
  await visible('Programme und eigener Code, die Crawl Foundry benutzen.')
  await visible('4 Zugänge')
  assert.deepEqual(refused, [])
  await claude.close()
  await codex.close()
  p.clean()
})
