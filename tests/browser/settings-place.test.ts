// One place for settings: the entries of organization, website and person open in the
// same frame, former addresses lead there and every role sees only its own entries.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Client } from 'pg'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchTheme } from './language.ts'

const operator = [
  'Übersicht',
  'Umsatz und Einkauf',
  'Läufe und Fehler',
  'Nutzer',
  'Organisationen',
  'Registrierung',
  'Anbieter',
  'Crawl Foundry Connect',
  'Verkauf und Grenzen',
  'Zahlungen',
  'System',
]
const organization = [
  'Allgemein',
  'Module',
  'Verbindungen',
  'Agenten und API',
  'GitHub',
  'Exporte',
  'Archiv und Papierkorb',
]
const website = ['Allgemein', 'Keywords und Tracking', 'Crawler', 'Verbindungen', 'Zugriff']
const personal = ['Profil', 'Sicherheit']

await test('all settings share one place, keep former addresses and follow the role', async () => {
  await using app = await product()
  const { site, page, context, dialog, accept, click, clean, visible } = app
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  const { a, org } = site.fixture
  const nav = page.locator('.settings-nav')
  const group = (name: string) => nav.getByRole('group', { name })
  const entries = (name: string) => group(name).getByRole('link').allInnerTexts()
  const current = () => nav.locator('.btn.row[aria-current=page]')
  const ready = async (name: string) => {
    await current().filter({ hasText: name }).waitFor()
    await page.waitForFunction(() => !document.querySelector('main .loading'))
    // The operator's pages stand below the settings and carry their own name.
    const title = new URL(page.url()).pathname.startsWith('/admin') ? name : 'Einstellungen'
    await page.getByRole('heading', { name: title, level: 1, exact: true }).waitFor()
  }
  const root = '/o/studio-nord/settings'
  const site1 = '/o/studio-nord/w/garten-example/settings'

  // Every entry opens under its own address and marks itself.
  await page.goto(site.origin + root)
  await ready('Allgemein')
  await group('Organisation Studio Nord').getByRole('link', { name: 'Module' }).waitFor()
  assert.deepEqual(await entries('Organisation Studio Nord'), organization)
  assert.deepEqual(await entries('Website garten.example'), website)
  assert.deepEqual(await entries('Persönlich'), personal)
  // This person also runs the installation, the others below never see that group. It comes
  // first and like every other group it is always open.
  const names = (await nav.getByRole('link').allInnerTexts()).map((text) => text.split('\n')[0])
  assert.deepEqual(names, [...operator, ...organization, ...website, ...personal])
  assert.equal(await page.locator('main nav.tabs').count(), 0)
  const points = [
    ['Betreiber Ganze Installation', 'Übersicht', '/admin', 'operator'],
    ['Betreiber Ganze Installation', 'Umsatz und Einkauf', '/admin/figures', 'operator-figures'],
    ['Betreiber Ganze Installation', 'Läufe und Fehler', '/admin/runs', 'operator-runs'],
    ['Betreiber Ganze Installation', 'Nutzer', '/admin/users', 'operator-users'],
    ['Betreiber Ganze Installation', 'Organisationen', '/admin/organizations', 'operator-orgs'],
    ['Betreiber Ganze Installation', 'Registrierung', '/admin/registration', 'operator-signup'],
    ['Betreiber Ganze Installation', 'Anbieter', '/admin/providers', 'operator-providers'],
    ['Betreiber Ganze Installation', 'Crawl Foundry Connect', '/admin/connect', 'operator-connect'],
    ['Betreiber Ganze Installation', 'Verkauf und Grenzen', '/admin/sales', 'operator-sales'],
    ['Betreiber Ganze Installation', 'Zahlungen', '/admin/payments', 'operator-payments'],
    ['Betreiber Ganze Installation', 'System', '/admin/system', 'operator-system'],
    ['Organisation Studio Nord', 'Allgemein', root, 'org-general'],
    ['Organisation Studio Nord', 'Module', root + '/modules', 'org-modules'],
    ['Organisation Studio Nord', 'Verbindungen', root + '/connections', 'org-connections'],
    ['Organisation Studio Nord', 'Agenten und API', root + '/agents', 'org-agents'],
    ['Organisation Studio Nord', 'GitHub', root + '/github', 'org-github'],
    ['Organisation Studio Nord', 'Exporte', root + '/exports', 'org-exports'],
    ['Organisation Studio Nord', 'Archiv und Papierkorb', root + '/archive', 'org-archive'],
    ['Website garten.example', 'Allgemein', site1 + '/general', 'site-general'],
    ['Website garten.example', 'Keywords und Tracking', site1 + '/tracking', 'site-tracking'],
    ['Website garten.example', 'Crawler', site1 + '/crawler', 'site-crawler'],
    ['Website garten.example', 'Verbindungen', site1 + '/connections', 'site-connections'],
    ['Website garten.example', 'Zugriff', site1 + '/access', 'site-access'],
    ['Persönlich', 'Profil', '/account', 'profile'],
    ['Persönlich', 'Sicherheit', '/account/security', 'security'],
  ] as const
  const sizes = [
    [1440, 940],
    [1920, 1080],
    [375, 812],
  ] as const
  const tall = () => nav.evaluate((element) => Math.round(element.getBoundingClientRect().height))
  async function pictures(theme: string) {
    const height = await tall()
    for (const [title, name, path, file] of points) {
      await page.setViewportSize({ width: 1440, height: 940 })
      // The first entry also carries the number of open tasks.
      await group(title)
        .getByRole('link', { name: new RegExp('^' + name + '( \\d+ offen)?$') })
        .click()
      await page.waitForURL((url) => url.pathname === path)
      await ready(name)
      assert.equal(await current().count(), 1, name + ' is the only marked entry')
      assert.equal(await tall(), height, name + ' moves no other entry')
      assert.equal(
        await page.locator('aside .btn.row.active').innerText(),
        'Einstellungen',
        name + ' belongs to the settings in the navigation',
      )
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height })
        await verifyLayout(page, theme + ' ' + file + ' ' + width)
        await page.screenshot({
          path: `.agent-work/staging/browser/settings-${theme}-${file}-${width}.png`,
          fullPage: true,
        })
      }
      await accessibility(page)
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  await pictures('light')

  // Former addresses of all three places lead to their entry. It survives a reload,
  // and Back returns to the page before instead of bouncing off the former address.
  const former = [
    ['/#/einstellungen?site=' + a + '&s=modules', root + '/modules', 'Module'],
    ['/#/einstellungen?site=' + a + '&s=account', '/account', 'Profil'],
    ['/#/einstellungen?site=' + a + '&s=zugriff', site1 + '/access', 'Zugriff'],
    ['/#/org/einstellungen?org=' + org, root, 'Allgemein'],
    ['/#/konto', '/account', 'Profil'],
    [site1 + '/modules', root + '/modules', 'Module'],
    ['/#/einstellungen?site=' + a + '&s=agenten', site1 + '/access', 'Zugriff'],
    [site1 + '/agents', site1 + '/access', 'Zugriff'],
    [site1 + '/notifications', site1 + '/crawler', 'Crawler'],
  ] as const
  for (const [from, path, name] of former) {
    const opened = async () => {
      await page.waitForURL((url) => url.pathname === path)
      await ready(name)
      assert.equal(await current().count(), 1, from + ' marks one entry')
    }
    await page.goto(site.origin + '/o/studio-nord/team')
    await page.getByRole('heading', { name: 'Team und Guthaben', level: 1 }).waitFor()
    await page.goto(site.origin + from)
    await opened()
    await page.reload()
    await opened()
    await page.goBack()
    await page.waitForURL((url) => url.pathname === '/o/studio-nord/team')
    await page.getByRole('heading', { name: 'Team und Guthaben', level: 1 }).waitFor()
    await page.goForward()
    await opened()
  }
  await page.goto(site.origin + root + '/account')
  await page.waitForURL((url) => url.pathname === '/new')
  await page.getByLabel('Name der Organisation').waitFor()

  // A small screen shows the open entry in one line and unfolds the list.
  await page.goto(site.origin + '/account')
  await ready('Profil')
  await page.setViewportSize({ width: 375, height: 812 })
  const toggle = nav.getByRole('button', { name: 'Persönlich · Profil' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await nav.getByRole('link').count(), 0)
  await toggle.click()
  await verifyLayout(page, 'settings list 375')
  await page.screenshot({
    path: '.agent-work/staging/browser/settings-light-list-375.png',
    fullPage: true,
  })
  await group('Website garten.example').getByRole('link', { name: 'Crawler' }).click()
  await nav.getByRole('button', { name: 'Website · Crawler' }).waitFor()
  assert.equal(await nav.getByRole('link').count(), 0)
  await page.setViewportSize({ width: 1440, height: 940 })

  // Single changes open a dialog. Nothing is saved before its button.
  const dialogs = [
    [root, 'Name ändern', 'org-name'],
    [root, 'Adresse ändern', 'org-address'],
    [site1 + '/crawler', 'Seiten je Crawl: Ändern', 'site-limit'],
    ['/account', 'Name ändern', 'name'],
  ] as const
  for (const [path, name, file] of dialogs) {
    await page.goto(site.origin + path)
    await click(name)
    await dialog.waitFor()
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 812 })
      await verifyLayout(page, 'dialog ' + file + ' ' + width)
      await page.screenshot({
        path: `.agent-work/staging/browser/settings-light-dialog-${file}-${width}.png`,
      })
    }
    await accessibility(page)
    await accept('Abbrechen')
    await dialog.waitFor({ state: 'detached' })
    await page.setViewportSize({ width: 1440, height: 940 })
  }

  // The details of a website change in their own line.
  await page.goto(site.origin + site1)
  for (const name of ['Name', 'Markt', 'Adresse', 'Übersicht']) {
    await click(name + ' ändern')
    const line = page.getByRole('form', { name, exact: true })
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'open line ' + name + ' ' + width)
      await page.screenshot({
        path: `.agent-work/staging/browser/settings-light-line-${name}-${width}.png`,
        fullPage: true,
      })
    }
    await accessibility(page)
    await line.getByRole('button', { name: 'Abbrechen' }).click()
    await line.waitFor({ state: 'detached' })
  }
  await page.setViewportSize({ width: 1440, height: 940 })

  await page.goto(site.origin + root)
  await ready('Allgemein')
  await switchTheme(page, 'dark')
  await pictures('dark')

  const signIn = async (profile: 'owner' | 'editor' | 'reader') => {
    const login = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.equal(login.status(), 200)
  }
  // What the server says to the signed-in person, with a valid session and access.
  const github = async () => {
    const answer = await context.request.get(site.origin + '/api/v1/dashboard')
    const { identity, directory } = Dashboard.parse(await answer.json())
    const team = directory?.organizations.find((row) => row.organizationId === org)
    assert.ok(team)
    const response = await context.request.get(
      site.origin + '/api/v1/organizations/' + org + '/github',
      {
        headers: { 'X-Crawl-Session': identity.session, 'X-Crawl-Access': team.accessRevision },
      },
    )
    return response.status()
  }
  assert.equal(await github(), 200)

  // Editors and readers get their own entries only, by link and by address.
  const denied = [root, root + '/modules', root + '/github', root + '/exports', '/admin'] as const
  for (const profile of ['editor', 'reader'] as const) {
    await signIn(profile)
    assert.equal(await github(), 403, profile + ' reads no GitHub accounts')
    await page.goto(site.origin + site1)
    await ready('Allgemein')
    await page.getByRole('group', { name: 'Name', exact: true }).waitFor()
    const names = await nav.getByRole('link').allInnerTexts()
    for (const name of ['Nutzer', 'Registrierung', 'Module', 'GitHub', 'Zugriff'])
      assert.ok(!names.includes(name), profile + ' does not see ' + name)
    assert.deepEqual(await entries('Persönlich'), personal)
    assert.equal(await page.getByRole('button', { name: 'Adresse ändern' }).count(), 0)
    assert.equal(
      await page.getByRole('button', { name: 'Name ändern' }).count(),
      profile === 'editor' && names.filter((name) => name === 'Verbindungen').length ? 1 : 0,
    )
    for (const path of denied) {
      await page.goto(site.origin + path)
      const refused = page.getByText(/^(Dieses Ziel ist nicht verfügbar|Dienste|Noch keine Website)/)
      await refused.first().waitFor()
      for (const name of [
        'Name ändern',
        'Aktivieren',
        'Deaktivieren',
        'Konto hinzufügen',
        'Schlüssel erstellen',
      ])
        assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, profile + path)
      assert.equal(await page.getByRole('switch').count(), 0, profile + path)
    }
    // The other areas of the organization stay where they were.
    await page.goto(site.origin + '/o/studio-nord/team')
    await page.getByRole('heading', { name: 'Team', level: 1 }).waitFor()
    await page.goto(site.origin + '/account')
    await ready('Profil')
    await page.screenshot({
      path: `.agent-work/staging/browser/settings-dark-role-${profile}.png`,
      fullPage: true,
    })
  }

  // Whoever manages single websites also reaches the GitHub accounts, but nothing that
  // belongs to administrators.
  await signIn('owner')
  await app.grant(site.fixture.editor.subject, {
    role: 'member',
    scope: 'site',
    level: 'manage',
    billing: false,
    targets: [a],
  })
  await signIn('editor')
  assert.equal(await github(), 200)
  await page.goto(site.origin + root + '/github')
  await ready('GitHub')
  await visible('GitHub ist auf dem Server ausgeschaltet')
  // The archive without the trash, which only administrators see.
  assert.deepEqual(await entries('Organisation Studio Nord'), ['Verbindungen', 'GitHub', 'Archiv'])
  assert.equal(await page.getByRole('button', { name: 'Konto hinzufügen', exact: true }).count(), 0)
  clean()
})
