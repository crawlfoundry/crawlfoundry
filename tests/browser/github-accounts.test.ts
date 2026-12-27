import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { AxeBuilder } from '@axe-core/playwright'
import { GithubSetup } from '@crawlfoundry/contracts/provider-settings'
import {
  GithubAccounts,
  GithubGuest,
  GithubInviteLink,
  GithubRemoved,
  RepositorySettings,
  RepositoryView,
} from '@crawlfoundry/contracts/repository'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { verifyLayout, windowEverywhere } from './checks.ts'
import { withComponent } from './component-page.ts'

const ids = Array.from({ length: 4 }, () => randomUUID())
const [team, studio, shop, bakery] = ids as [string, string, string, string]
const siteOf = (workspaceId: string, domain: string) => ({
  workspaceId,
  domain,
  organizationId: team,
  accessRevision: 'one',
  revision: 1,
  modules: ['agents'],
})
const sites = [
  siteOf(studio, 'alpenrad.example'),
  siteOf(shop, 'blumen.example'),
  siteOf(bakery, 'ofen.example'),
]
// The real settings and the real page of a customer. Only the server is played.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {GithubSettings} from './github-settings.tsx'
  import {GithubShare} from './github-share.tsx'
  const snapshot={generation:1}
  function Page({locale,github,part}) {
    if(part==='share') return <GithubShare/>
    const feed={getSnapshot:()=>snapshot,refresh:()=>{},restart:()=>{window.restarted=true}}
    const page={data:{identity:{session:'test'},sites:${JSON.stringify(sites)}},generation:1,locale,path:'/settings/github',
      search:{github},t:translator(locale),feed,view:{organization:{organizationId:'${team}',accessRevision:'team',revision:7}}}
    return <SessionContext.Provider value={page}><main id="main" className="stack"><h1>GitHub</h1><GithubSettings page={page}/></main></SessionContext.Provider>
  }
  let key=0
  const root=createRoot(document.getElementById('root'))
  window.addEventListener('show',({detail})=>{
    document.documentElement.dataset.theme=detail.theme
    document.documentElement.lang=detail.locale
    root.render(<QueryClientProvider client={new QueryClient()} key={++key}><Page {...detail}/></QueryClientProvider>)
  })
`
const project = (installationId: number, repositoryId: number, owner: string, repo: string) => ({
  installationId,
  repositoryId,
  owner,
  repo,
})
const uses = (workspaceId: string, domain: string, repositoryId: number, repo: string) => ({
  workspaceId,
  domain,
  repositoryId,
  repo,
  access: 'pull_request',
  open: 1,
})
const filled = {
  organizationId: team,
  service: 'ready',
  canSetUp: false,
  canManage: true,
  accounts: [
    {
      installationId: 1,
      account: 'studio-nord',
      state: 'ready',
      sites: [uses(studio, 'alpenrad.example', 11, 'alpenrad')],
    },
    { installationId: 2, account: 'blumen-kunde', state: 'all', sites: [] },
    { installationId: 3, account: 'alt-gmbh', state: 'ending', sites: [] },
    { installationId: 4, account: 'werkstatt', state: 'gone', sites: [] },
  ],
  projects: [project(1, 11, 'studio-nord', 'alpenrad'), project(1, 12, 'studio-nord', 'blumen')],
  links: [{ workspaceId: bakery, expiresAt: Date.now() + 500_000_000 }],
}
const empty = { ...filled, accounts: [], projects: [], links: [] }

async function served(
  page: Page,
  errors: string[],
  state: { view: object; guest: object | null; sent: [string, Record<string, unknown>][] },
) {
  const css = await build({
    entryPoints: ['packages/ui/src/theme.css', 'apps/web/src/repository.css'].map((p) => resolve(p)),
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { pathname, origin } = new URL(request.url())
    if (origin !== 'http://127.0.0.1' || pathname === '/github/share')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="de"><title>GitHub</title><meta name="viewport" content="width=device-width"><body><div id="root"></div>',
      })
    const body = request.method() === 'POST' ? (request.postDataJSON() as Record<string, unknown>) : null
    if (body) state.sent.push([pathname.replace('/api/v1', ''), body])
    if (pathname === '/api/v1/public/github')
      return state.guest
        ? route.fulfill({ json: GithubGuest.parse(state.guest) })
        : route.fulfill({ status: 404, json: { error: 'not_found', requestId: randomUUID() } })
    if (pathname.endsWith('/remove'))
      return route.fulfill({ json: GithubRemoved.parse({ state: 'ended' }) })
    if (pathname === '/api/v1/operator/github/setup')
      return route.fulfill({
        json: GithubSetup.parse({
          provider: 'github',
          steps: [
            {
              id: 'app',
              state: 'open',
              reason: GithubAccounts.parse(state.view).service === 'off' ? 'unavailable' : null,
              checkedAt: null,
              copy: [],
            },
          ],
        }),
      })
    if (pathname.endsWith('/github')) return route.fulfill({ json: GithubAccounts.parse(state.view) })
    if (pathname.endsWith('/authorize') || pathname.endsWith('/start'))
      return route.fulfill({ json: { url: 'https://github.example/next' } })
    if (pathname.endsWith('/invite')) {
      const url = body?.action === 'create' ? 'http://127.0.0.1/github/share#' + 'a'.repeat(43) : null
      const expiresAt = url && Date.now() + 500_000_000
      return route.fulfill({ json: GithubInviteLink.parse({ url, expiresAt }) })
    }
    const workspaceId = pathname.split('/').at(-2) ?? ''
    if (pathname.endsWith('/repository')) {
      const settings = { workspaceId, revision: 0, connection: null }
      if (!body) {
        const { service, canSetUp, accounts } = GithubAccounts.parse(state.view)
        const used = accounts.some(({ sites }) => sites.some((site) => site.workspaceId === workspaceId))
        const kept = { installationId: 1, repositoryId: 11, owner: 'studio-nord', repo: 'alpenrad' }
        const rest = { baseBranch: 'main', root: '', access: 'merge', organizationId: team }
        const connection = used ? { ...kept, ...rest, workspaceId, revision: 1 } : null
        return route.fulfill({
          json: RepositoryView.parse({
            ...settings,
            ...(connection && { connection, revision: 1 }),
            service,
            canSetUp,
          }),
        })
      }
      const { installationId, repositoryId, access } = body
      const connection = {
        ...{ installationId, repositoryId, access, workspaceId, organizationId: team, revision: 1 },
        ...{ owner: 'studio-nord', repo: 'blumen', baseBranch: 'main', root: '' },
      }
      return route.fulfill({
        json: RepositorySettings.parse({ workspaceId, revision: 1, connection }),
      })
    }
    errors.push(pathname)
    await route.abort()
  })
  return async (address: string) => {
    await page.goto('http://127.0.0.1/github/share' + address)
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
  }
}

async function screens(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, name + ' ' + theme + ' ' + width)
      await page.screenshot({
        path: `.agent-work/staging/browser/github-${name}-${theme}-${width}.png`,
      })
    }
    const { violations } = await new AxeBuilder({ page })
      .setLegacyMode()
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    assert.deepEqual(
      violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
      [],
      name + ' ' + theme,
    )
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}
const show = async (page: Page, detail: object) => {
  await page.evaluate((value) => dispatchEvent(new CustomEvent('show', { detail: value })), {
    locale: 'de',
    theme: 'light',
    ...detail,
  })
  await page.waitForLoadState('networkidle')
}

await test('the settings show every account, what it needs and which website uses it', async () => {
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(5000)
    const state = {
      view: filled as object,
      guest: null,
      sent: [] as [string, Record<string, unknown>][],
    }
    const enter = await served(page, errors, state)
    await enter('')
    await mount()
    const dialog = page.getByRole('dialog')
    const says = (text: string) => page.getByText(text, { exact: true }).first().waitFor()
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    const menu = async (name: string, item: string) => {
      await page.getByRole('button', { name: 'Aktionen für ' + name }).click()
      await page.getByRole('menuitem', { name: item }).click()
    }
    const mounted = async (view: object, detail: object = {}) => {
      state.view = view
      state.sent = []
      await show(page, detail)
    }

    await mounted(empty)
    await says('Noch kein GitHub-Konto verbunden')
    await screens(page, 'none')
    await mounted(empty, { github: 'taken' })
    await says('Dieses GitHub-Konto ist schon mit einer anderen Organisation verbunden')
    await mounted(empty, { github: 'failed' })
    await says('Die Verbindung mit GitHub ist nicht zustande gekommen')
    await mounted(filled, { github: 'choose' })
    await says('GitHub-Konto verbunden')
    await mounted(filled, { github: 'requested' })
    await says('Anfrage bei GitHub gesendet')
    await mounted(filled, { github: 'saved' })
    await says('Auswahl bei GitHub gespeichert')
    await mounted({ ...empty, service: 'setup', canSetUp: true })
    await page.getByRole('button', { name: 'Konto hinzufügen' }).click()
    // The app comes first. Whoever shares the project is chosen before.
    await dialog.getByRole('heading', { name: 'Wer kann das Projekt freigeben?' }).waitFor()
    await dialog.getByRole('radio', { name: 'Mein Kunde' }).check()
    await button('Weiter').click()
    await button('Bei GitHub anlegen').waitFor()
    await button('Später weiter').click()
    await dialog.waitFor({ state: 'detached' })
    await mounted(empty, { github: 'invite' })
    await button('Link erstellen').waitFor()
    assert.equal(await dialog.getByText('Wer kann das Projekt freigeben?').count(), 0)

    await mounted(filled)
    await says('Für alpenrad.example')
    await says('Der Zugriff wurde bei GitHub beendet.')
    await says('alpenrad aus studio-nord, nur Vorschläge')
    await screens(page, 'accounts')

    // Adding asks first who can share the project. A customer gets a link.
    await page.getByRole('button', { name: 'Konto hinzufügen' }).click()
    await says('Wer kann das Projekt freigeben?')
    await screens(page, 'add')
    await dialog.getByRole('radio', { name: /Mein Kunde/ }).check()
    // The website is chosen in a field of the product, not in the plain one of the browser.
    const website = dialog.getByRole('combobox', { name: 'Für welche Website?', exact: true })
    assert.equal(await website.evaluate((el) => getComputedStyle(el).appearance), 'base-select')
    assert.equal(await website.evaluate((el) => el.closest('.select') !== null), true)
    await screens(page, 'add-customer')
    await button('Link erstellen').click()
    await button('Link kopieren').waitFor()
    assert.equal(state.sent.at(-1)?.[1].action, 'create')
    await screens(page, 'link')
    await dialog.getByRole('button', { name: 'Fertig' }).click()

    // A removal names the websites first and sends exactly these.
    await menu('studio-nord', 'Konto entfernen')
    await says('GitHub-Konto studio-nord entfernen?')
    await dialog.getByText('alpenrad.example').waitFor()
    // Ending the access itself only works at GitHub.
    const grants = dialog.getByRole('link', { name: 'Freigaben bei GitHub verwalten' })
    assert.equal(await grants.getAttribute('href'), 'https://github.com/settings/installations')
    await windowEverywhere(page, 'github-entfernen')
    await screens(page, 'remove')
    await button('Konto entfernen').click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(state.sent.at(-1), [
      `/organizations/${team}/github/1/remove`,
      { revision: 7, sites: [studio] },
    ])

    // Another try to end an account on GitHub.
    await page.getByRole('button', { name: 'Erneut versuchen' }).click()
    await page.waitForLoadState('networkidle')
    assert.equal(state.sent.at(-1)?.[0], `/organizations/${team}/github/3/remove`)
    await menu('ofen.example', 'Link zurückziehen')
    await page.waitForLoadState('networkidle')
    assert.deepEqual(state.sent.at(-1), [
      `/workspaces/${bakery}/repository/invite`,
      { action: 'withdraw' },
    ])

    // The project of a website is chosen without leaving the settings.
    await page.getByRole('button', { name: 'Verbinden · blumen.example' }).click()
    await says('Welches Projekt gehört zu blumen.example?')
    assert.equal(await dialog.getByRole('radio', { name: /blumen/ }).isChecked(), true)
    await button('Verbinden').click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(state.sent.at(-1), [
      `/workspaces/${shop}/repository`,
      { action: 'choose', installationId: 1, repositoryId: 12, access: 'pull_request', revision: 0 },
    ])

    // Somebody who manages single websites removes nothing and sends no links.
    await mounted({ ...filled, canManage: false, links: [] })
    await page.getByRole('button', { name: 'Aktionen für studio-nord' }).click()
    assert.equal(await page.getByRole('menuitem', { name: 'Konto entfernen' }).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Erneut versuchen' }).count(), 0)
    // After a restore the accounts stay on the list with the reason and the next step.
    const lost = { ...filled.accounts[0], state: 'lost' }
    await mounted({ ...filled, accounts: [lost], links: [] })
    await says('Die Schlüssel für dieses Konto fehlen. Verbinde es neu.')
    await says('Bitte neu verbinden')
    const again = page.getByRole('button', { name: 'Neu verbinden', exact: true })
    assert.equal(await again.isDisabled(), false)
    await page.getByRole('button', { name: 'Neu verbinden · alpenrad.example' }).waitFor()
    // Until the service runs, nothing is offered that can only fail.
    await mounted({ ...filled, accounts: [lost], service: 'setup', canSetUp: true })
    await says('GitHub muss neu eingerichtet werden')
    assert.equal(await page.getByRole('button', { name: /verbinden/i }).count(), 0)
    await page.getByRole('button', { name: 'Ansehen · alpenrad.example' }).waitFor()
    await page.getByRole('button', { name: 'Aktionen für ofen.example' }).click()
    // The menu shows once its place is known.
    await page.getByRole('menuitem').first().waitFor()
    assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(), ['Link zurückziehen'])
    await page.keyboard.press('Escape')
    await screens(page, 'lost')
    // A connected website still opens and says the same, for the operator and for members.
    await mounted({ ...filled, service: 'off', canSetUp: false })
    await page.getByRole('button', { name: 'Ansehen · alpenrad.example' }).click()
    await dialog.getByText('GitHub ist auf dem Server ausgeschaltet').waitFor()
    await button('Trennen').waitFor()
    assert.equal(await dialog.getByText('GitHub ist noch nicht eingerichtet').count(), 0)
    assert.equal(await button('Einschalten').count(), 0)
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()
    await mounted({ ...filled, accounts: [lost], links: [], service: 'setup', canSetUp: true })
    await page.getByRole('button', { name: 'Neu einrichten' }).click()
    await says('Wer kann das Projekt freigeben?')
    await mounted({ ...empty, service: 'setup' })
    await says('GitHub ist noch nicht eingerichtet')
    await mounted({ ...empty, service: 'off' })
    await says('GitHub ist auf dem Server ausgeschaltet')
    assert.equal(await page.getByRole('button', { name: 'Einschalten' }).count(), 0)
    // The operator sees the same reason at once and gets the way to turn it on.
    await mounted({ ...empty, service: 'off', canSetUp: true })
    await says('GitHub ist auf dem Server ausgeschaltet')
    await says('Schalte GitHub auf dem Server ein. Danach kannst du Konten verbinden.')
    assert.equal(await page.getByRole('button', { name: 'Konto hinzufügen' }).count(), 0)
    await screens(page, 'off')
    await page.getByRole('button', { name: 'Einschalten', exact: true }).click()
    await dialog.getByText('cf.mjs github').waitFor()
    await mounted(filled, { locale: 'en' })
    await says('GitHub accounts')
    assert.equal(await page.evaluate(() => Reflect.get(window, 'restarted') as unknown), undefined)

    // An older all-projects account needs a fresh proof of the person's rights.
    await mounted({ ...filled, accounts: [filled.accounts[1]], projects: [] })
    await page.getByRole('button', { name: 'Verbinden · blumen.example' }).click()
    await button('Projekte laden').click()
    await page.waitForURL('https://github.example/next')
    assert.deepEqual(state.sent.at(-1), [
      '/workspaces/' + shop + '/repository/authorize',
      { action: 'start', from: 'settings' },
    ])
    // Back from GitHub the window of this website opens again with its project chosen.
    const loaded = {
      ...filled,
      accounts: [filled.accounts[1]],
      projects: [
        project(2, 21, 'blumen-kunde', 'intern'),
        project(2, 22, 'blumen-kunde', 'BlumenExample'),
      ],
    }
    await enter('')
    await mount()
    await mounted(loaded, { github: 'choose' })
    await says('Welches Projekt gehört zu blumen.example?')
    assert.equal(await dialog.getByRole('radio', { name: 'BlumenExample' }).isChecked(), true)
    // Closed once, it stays closed.
    await button('Abbrechen').click()
    await dialog.waitFor({ state: 'detached' })
    await mounted(loaded, { github: 'choose' })
    await says('GitHub-Konto verbunden')
    assert.equal(await dialog.count(), 0)
  })
})

await test('a customer sees who asks, for which website and what happens next', async () => {
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(5000)
    const guest = { organization: 'Studio Nord', domain: 'ofen.example', account: null }
    const state = {
      view: filled,
      guest: { ...guest, state: 'open' } as object | null,
      sent: [] as [string, Record<string, unknown>][],
    }
    const enter = await served(page, errors, state)
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'language', { value: 'de-DE', configurable: true }),
    )
    const secret = 'a'.repeat(43)
    const shown = async (address: string, next: object | null) => {
      state.guest = next
      await enter(address)
      await mount()
      await show(page, { part: 'share' })
    }
    await shown('#' + secret, state.guest)
    await page.getByRole('heading', { level: 1 }).waitFor()
    assert.deepEqual(state.sent, [['/public/github', { secret }]])
    // Nobody can copy the link out of the address bar or the history.
    assert.equal(new URL(page.url()).hash, '')
    assert.match((await page.getByRole('main').textContent()) ?? '', /Studio Nord.*ofen\.example/s)
    await screens(page, 'share')
    await page.getByRole('button', { name: 'Weiter zu GitHub' }).click()
    await page.waitForURL('https://github.example/next')

    await page.goto('about:blank')
    await shown('', {
      ...guest,
      state: 'all',
      account: 'ofen-gmbh',
      projects: [
        { repositoryId: 21, owner: 'ofen-gmbh', repo: 'shop' },
        { repositoryId: 22, owner: 'ofen-gmbh', repo: 'ofen' },
      ],
    })
    await page.getByRole('heading', { name: 'Welches Projekt gehört zu ofen.example?' }).waitFor()
    assert.equal(await page.getByRole('radio', { name: 'ofen', exact: true }).isChecked(), true)
    await screens(page, 'share-all')
    state.guest = { ...guest, state: 'shared', account: 'ofen-gmbh' }
    await page.getByRole('button', { name: 'Projekt freigeben' }).click()
    await page.getByRole('heading', { name: 'Freigabe erteilt' }).waitFor()
    assert.deepEqual(state.sent.at(-1), ['/public/github', { repositoryId: 22 }])

    const answers = [
      ['shared', 'Freigabe erteilt'],
      ['empty', 'Es fehlt noch ein Projekt'],
      ['taken', 'Dieses GitHub-Konto ist schon vergeben'],
      ['failed', 'Die Verbindung mit GitHub ist nicht zustande gekommen'],
    ] as const
    for (const [step, title] of answers) {
      await page.goto('about:blank')
      await shown('', { ...guest, state: step, account: 'ofen-gmbh' })
      await page.getByRole('heading', { name: title }).waitFor()
      await screens(page, 'share-' + step)
    }
    await page.goto('about:blank')
    await shown('', null)
    await page.getByRole('heading', { name: 'Dieser Link gilt nicht mehr' }).waitFor()
    await screens(page, 'share-gone')
    await page.goto('about:blank')
    await shown('?github=saved', null)
    await page.getByRole('heading', { name: 'Auswahl bei GitHub gespeichert' }).waitFor()

    // Without an answer there is no cookie, so the link stays for the next try.
    await page.goto('about:blank')
    await page.route('**/api/v1/public/github', (route) => route.abort(), { times: 1 })
    await shown('#' + secret, { ...guest, state: 'open' })
    await page.getByText('Der Server antwortet nicht.').waitFor()
    assert.equal(new URL(page.url()).hash, '#' + secret)
  })
})
