import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { AxeBuilder } from '@axe-core/playwright'
import {
  GithubAccounts,
  RepositorySettings,
  RepositoryView,
  type RepositoryPreview,
} from '@crawlfoundry/contracts/repository'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { verifyLayout } from './checks.ts'
import { withComponent } from './component-page.ts'

const team = randomUUID()
const [studio, shop] = [randomUUID(), randomUUID()]
const siteOf = (workspaceId: string, domain: string) => ({
  ...{ workspaceId, domain, organizationId: team, accessRevision: 'one', revision: 1 },
  modules: ['agents'],
})
const sites = [siteOf(studio, 'alpenrad.example'), siteOf(shop, 'blumen.example')]
// The real settings. Only the server is played.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {GithubSettings} from './github-settings.tsx'
  const snapshot={generation:1}
  const feed={getSnapshot:()=>snapshot,refresh:()=>{},restart:()=>{}}
  let key=0
  const root=createRoot(document.getElementById('root'))
  window.addEventListener('show',({detail:{locale}})=>{
    document.documentElement.lang=locale
    const page={data:{identity:{session:'test'},sites:${JSON.stringify(sites)}},generation:1,locale,path:'/settings/github',
      search:{},t:translator(locale),feed,view:{organization:{organizationId:'${team}',accessRevision:'team',revision:7}}}
    root.render(<QueryClientProvider client={new QueryClient()} key={++key}><SessionContext.Provider value={page}>
      <main id="main" className="stack"><h1>GitHub</h1><GithubSettings page={page}/></main></SessionContext.Provider></QueryClientProvider>)
  })
`
const good = 'b'.repeat(32)
type State = {
  preview: RepositoryPreview
  repositoryId: number
  // Whether there is a preview to try the key on.
  built: boolean
  sent: Record<string, unknown>[]
}

async function served(page: Page, errors: string[], state: State) {
  const css = await build({
    entryPoints: ['packages/ui/src/theme.css', 'apps/web/src/repository.css'].map((p) => resolve(p)),
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  const accounts = () => ({
    ...{ organizationId: team, service: 'ready', canSetUp: false, canManage: true, links: [] },
    accounts: [
      {
        ...{ installationId: 1, account: 'studio-nord', state: 'ready' },
        sites: [
          {
            ...{ workspaceId: studio, domain: 'alpenrad.example', repositoryId: 11, open: 0 },
            ...{ repo: 'website', access: 'merge', preview: state.preview },
          },
        ],
      },
    ],
    projects: [{ installationId: 1, repositoryId: 11, owner: 'studio-nord', repo: 'website' }],
  })
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { pathname, origin } = new URL(request.url())
    if (origin !== 'http://127.0.0.1' || pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="de"><title>GitHub</title><meta name="viewport" content="width=device-width"><body><div id="root"></div>',
      })
    if (pathname.endsWith('/github')) return route.fulfill({ json: GithubAccounts.parse(accounts()) })
    if (pathname !== `/api/v1/workspaces/${studio}/repository`) {
      errors.push(pathname)
      return route.abort()
    }
    const connection = {
      ...{ installationId: 1, repositoryId: state.repositoryId, access: 'merge', revision: 3 },
      ...{ workspaceId: studio, organizationId: team },
      ...{ owner: 'studio-nord', repo: 'website', baseBranch: 'main', root: '' },
    }
    const settings = { workspaceId: studio, revision: 3, connection }
    if (request.method() === 'GET') {
      const view = { ...settings, service: 'ready', canSetUp: false, preview: state.preview }
      return route.fulfill({ json: RepositoryView.parse(view) })
    }
    const body = request.postDataJSON() as { secret: string | null }
    state.sent.push(body)
    const saved = body.secret !== null
    const tried = body.secret === good ? 'accepted' : 'refused'
    const next = !state.built ? null : saved ? tried : 'protected'
    state.preview = { state: next, saved, checkedAt: next && Date.now() }
    return route.fulfill({ json: RepositorySettings.parse(settings) })
  })
  await page.goto('http://127.0.0.1/')
  for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
}

async function screens(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 667 : 900 })
      await verifyLayout(page, name + ' ' + theme + ' ' + width)
      const path = `.agent-work/staging/browser/github-key-${name}-${theme}-${width}.png`
      await page.screenshot({ path })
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

await test('a protected preview is unlocked, replaced and locked again in the settings', async () => {
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(5000)
    const state: State = {
      preview: { state: 'protected', saved: false, checkedAt: Date.now() },
      repositoryId: 11,
      built: true,
      sent: [],
    }
    await served(page, errors, state)
    await mount()
    const show = async (preview: RepositoryPreview, locale = 'de') => {
      state.preview = preview
      await page.evaluate(
        (value) => dispatchEvent(new CustomEvent('show', { detail: { locale: value } })),
        locale,
      )
      await page.waitForLoadState('networkidle')
    }
    const dialog = page.getByRole('dialog')
    const key = dialog.getByLabel(/Schlüssel von Vercel/)
    const save = dialog.getByRole('button', { name: 'Speichern' })
    const says = (text: string | RegExp) => page.getByText(text).first().waitFor()
    const menu = async (item: string) => {
      await page.getByRole('button', { name: 'Aktionen für alpenrad.example' }).click()
      await page.getByRole('menuitem', { name: item }).click()
    }

    await show(state.preview)
    await says('Vorschau ist geschützt, deshalb geht noch nichts live')
    await screens(page, 'missing')
    await page.getByRole('button', { name: 'Schlüssel eintragen' }).click()
    const steps = dialog.getByRole('list', { name: 'So findest du den Schlüssel bei Vercel' })
    assert.deepEqual(await steps.getByRole('listitem').allTextContents(), [
      'Projekt von alpenrad.example öffnen',
      'Settings',
      'Deployment Protection',
      'Protection Bypass for Automation',
    ])
    const link = dialog.getByRole('link', { name: 'Bei Vercel öffnen' })
    assert.match((await link.getAttribute('href')) ?? '', /^https:\/\/vercel\.com\/d\?to=/)
    assert.equal(await save.isEnabled(), false)
    await screens(page, 'enter')

    // On a phone the steps come first, and nothing has to be scrolled to save.
    await page.setViewportSize({ width: 375, height: 667 })
    const [way, field, button] = await Promise.all([
      steps.boundingBox(),
      key.boundingBox(),
      save.boundingBox(),
    ])
    assert.ok(way && field && button)
    assert.ok(way.y + way.height <= field.y, 'the steps are above the field')
    assert.ok(button.y + button.height <= 667, 'saving needs no scrolling')
    await page.setViewportSize({ width: 1440, height: 900 })

    // A refused key keeps the window open, the right one closes it.
    await key.fill('c'.repeat(32))
    await save.click()
    await says(/Vercel hat diesen Schlüssel abgelehnt/)
    await screens(page, 'refused')
    await key.fill(' ' + good + '\n')
    await save.click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(state.sent.at(-1), { action: 'protect', revision: 3, secret: good })
    await says(/Schlüssel der Vorschau geprüft: Heute/)
    assert.equal(await page.getByRole('button', { name: 'Schlüssel eintragen' }).count(), 0)
    await screens(page, 'saved')

    // Replacing shows the way again and never the old key.
    await menu('Schlüssel ersetzen')
    await steps.waitFor()
    assert.equal(await key.inputValue(), '')
    await screens(page, 'replace')
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()

    await menu('Schlüssel entfernen')
    await says('Schlüssel für alpenrad.example entfernen?')
    await screens(page, 'remove')
    await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(state.sent.at(-1)?.secret, null)
    await says('Vorschau ist geschützt, deshalb geht noch nichts live')

    // Nothing to try the key on yet.
    state.built = false
    await page.getByRole('button', { name: 'Schlüssel eintragen' }).click()
    await key.fill(good)
    await save.click()
    await says('Schlüssel gespeichert, wird an der nächsten Vorschau geprüft')

    // Vercel ended the key, or somebody chose another project in the meantime.
    await show({ state: 'refused', saved: true, checkedAt: Date.now() })
    await says('Vercel lehnt den gespeicherten Schlüssel ab, deshalb geht noch nichts live')
    state.repositoryId = 12
    const before = state.sent.length
    await page.getByRole('button', { name: 'Schlüssel ersetzen' }).click()
    await key.fill(good)
    await save.click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(state.sent.length, before)

    await show({ state: 'open', saved: false, checkedAt: Date.now() }, 'en')
    await says('website from studio-nord, goes live after approval')
    assert.equal(await page.getByRole('button', { name: 'Enter key' }).count(), 0)
  })
})
