import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'

type ViteProxy = {
  on: (
    event: 'proxyReq',
    cb: (req: {
      getHeader: (name: string) => unknown
      setHeader: (name: string, val: string) => void
    }) => void,
  ) => void
}
type ViteModule = {
  createServer: (config: {
    configFile: false
    logLevel: 'silent'
    root: string
    cacheDir: string
    plugins: unknown[]
    server: {
      host: string
      port: number
      strictPort: true
      proxy: Record<
        string,
        { target: string; changeOrigin: true; configure: (proxy: ViteProxy) => void }
      >
    }
  }) => Promise<{ listen: () => Promise<void>; close: () => Promise<void> }>
}
type ReactPluginModule = { default: () => unknown }

async function startBrowserSession() {
  const handles = new AsyncDisposableStack()
  try {
    const site = handles.use(await local({ web: false, worker: false }))
    const webPkg = resolve('apps/web/package.json')
    const req = createRequire(webPkg)
    const { createServer } = (await import(pathToFileURL(req.resolve('vite')).href)) as ViteModule
    const reactPlugin = (
      (await import(pathToFileURL(req.resolve('@vitejs/plugin-react')).href)) as ReactPluginModule
    ).default
    const { browserBoundary } = await import('../../tools/boundary.mjs')
    const { freePort } = await import('../../tools/postgres.ts')
    const port = await freePort()
    const viteOrigin = 'http://127.0.0.1:' + port
    const cacheDir = join(tmpdir(), 'cf-vite-test-' + port)
    const vite = await createServer({
      configFile: false,
      logLevel: 'silent',
      root: resolve('apps/web'),
      cacheDir,
      plugins: [reactPlugin(), browserBoundary()],
      server: {
        host: '127.0.0.1',
        port,
        strictPort: true,
        proxy: {
          '^/(api|mcp|health)(/|$)': {
            target: site.origin,
            changeOrigin: true,
            configure(proxy) {
              proxy.on('proxyReq', (pReq) => {
                if (pReq.getHeader('origin') === viteOrigin) pReq.setHeader('origin', site.origin)
              })
            },
          },
        },
      },
    })
    await vite.listen()
    handles.defer(async () => {
      await vite.close()
      await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined)
    })

    const browser = await chromium.launch({
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    })
    handles.defer(() => browser.close())
    const context = await browser.newContext({
      viewport: { width: 1440, height: 940 },
      serviceWorkers: 'block',
    })
    await context.route(
      (url) => url.origin !== viteOrigin && !['blob:', 'data:'].includes(url.protocol),
      (route) => route.abort('blockedbyclient'),
    )
    const page = await context.newPage()
    const errors: string[] = []
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (reqItem) => {
      const url = new URL(reqItem.url())
      if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== viteOrigin)
        errors.push('Unexpected request: ' + url.href)
    })

    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    const dialog = page.getByRole('dialog')
    const visible = (text: string) => page.getByText(text, { exact: true }).first().waitFor()
    await page.goto(viteOrigin)
    await click('Demo öffnen')
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()

    return {
      page,
      site,
      click,
      dialog,
      visible,
      clean: () => assert.deepEqual(errors, []),
      [Symbol.asyncDispose]: () => handles.disposeAsync(),
    }
  } catch (error) {
    await handles.disposeAsync()
    throw error
  }
}

await test('list manager, smart rules, cross-page bulk actions, inline editing, matrix, and saved views work in the browser', async () => {
  await using p = await startBrowserSession()
  const { page, click, visible, dialog, site, clean } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 60_000

  // Seed 24 keywords across two pages with metrics & SERP observations.
  const entries = Array.from({ length: 24 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0')
    return {
      phrase: i < 12 ? `alpha pflanze ${n}` : `beta garten ${n}`,
      topic: i < 12 ? 'Rosen' : null,
      metrics: {
        kind: 'metrics' as const,
        observedAt: now,
        source: 'manual' as const,
        costCents: 0 as const,
        value: {
          volume: i < 12 ? 2000 - i * 10 : 500 - i * 10,
          difficulty: i < 12 ? 25 : 65,
          competition: null,
          cpc: null,
          intent: i < 12 ? ('commercial' as const) : ('informational' as const),
          trend: [],
        },
      },
    }
  })
  const saved = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: null,
        engine: 'google',
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries,
      }),
    ),
  )
  assert.equal(saved.changed, 24)
  for (let i = 0; i < 4; i++) {
    await ok(
      await owner.call('keywords/readings', {
        id: saved.ids[i]!,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt: now + 500,
          value: {
            depth: 10,
            results: Array.from({ length: 10 }, (_, pos) => ({
              organic: pos + 1,
              absolute: pos + 1,
              title: null,
              url: pos === 1 ? 'https://garten.example/rosen/' : `https://nachbar.example/${pos + 1}/`,
            })),
          },
        },
      }),
    )
  }

  await page.reload()
  await click('Keyword-Datenbank')
  await visible('alpha pflanze 01')

  // 1. Manage lists + 4. Rule-based list: create empty manual list, create smart list, rename manual list.
  await click('Listen verwalten')
  await dialog.getByRole('button', { name: 'Neue Liste', exact: true }).click()
  await dialog.getByRole('textbox', { name: 'Liste' }).fill('Ostern')
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await dialog.getByText('Ostern', { exact: true }).waitFor()

  await dialog.getByRole('button', { name: 'Neue Liste', exact: true }).click()
  await dialog.getByRole('button', { name: 'Regelbasierte Liste', exact: true }).click()
  await dialog.getByRole('textbox', { name: 'Liste' }).fill('Chancen')
  await dialog.getByRole('combobox', { name: 'Feld' }).selectOption('phrase')
  await dialog.getByRole('textbox', { name: 'Wert' }).fill('alpha')
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await dialog.getByText('Chancen', { exact: true }).waitFor()
  await dialog.getByText('12 Keywords', { exact: true }).waitFor()

  // Rename manual list Ostern -> Sommer.
  await dialog.getByRole('button', { name: 'Liste umbenennen', exact: true }).first().click()
  await dialog.getByRole('textbox', { name: 'Liste' }).fill('Sommer')
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await dialog.getByText('Sommer', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).click()

  // Filter by smart list Chancen.
  await page.getByRole('combobox', { name: 'Alle Listen' }).selectOption({ label: 'Chancen' })
  await visible('12 von 12 Keywords')
  await click('Filter zurücksetzen')
  await visible('20 von 24 Keywords')

  // 2. Cross-page selection & bulk actions across Page 1 and Page 2.
  await page.getByRole('checkbox', { name: 'alpha pflanze 05 DE Desktop auswählen' }).check()
  await page.getByRole('button', { name: 'Nächste Seite', exact: true }).click()
  await visible('beta garten 24')
  await page.getByRole('checkbox', { name: 'beta garten 22 DE Desktop auswählen' }).check()
  await visible('2 ausgewählt')
  await click('Thema setzen')
  await dialog.getByRole('textbox', { name: 'Thema' }).fill('Schnitt')
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await visible('Schnitt')

  // Select all matching across pages and assign manual list Sommer.
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Alle 24 passenden auswählen')
  await visible('Alle 24 passenden Keywords ausgewählt')
  await click('Zur Liste hinzufügen')
  await dialog.getByRole('combobox', { name: 'Alle Listen' }).selectOption({ label: 'Sommer' })
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await visible('alpha pflanze 01')

  // 3. Inline editing of Priority and Target Page on row.
  await page.getByRole('button', { name: 'Priorität bearbeiten: alpha pflanze 01', exact: true }).click()
  await page.locator('main tbody').getByRole('combobox', { name: 'Priorität' }).selectOption('high')
  await visible('Hoch')

  await page.getByRole('button', { name: 'Zielseite bearbeiten: alpha pflanze 01', exact: true }).click()
  await page.locator('main tbody').getByRole('textbox', { name: 'Zielseite' }).fill('/rosen/')
  await page.locator('main tbody').getByRole('button', { name: 'Speichern', exact: true }).click()
  await visible('/rosen/')

  // 5. Matrix view (Topic x Intent and Topic x Position) + cell drill-down.
  await click('Matrix')
  await visible('Thema × Intention')
  await click('Thema × Position')
  await visible('Top 3')
  await page.getByRole('button', { name: /Rosen · Top 3: 4 Keywords filtern/ }).click()
  await visible('4 von 4 Keywords')
  await click('Filter zurücksetzen')

  // 6. Saved filter views: save active filter, reset, re-apply, delete.
  await page.getByRole('combobox', { name: 'Alle Listen' }).selectOption({ label: 'Chancen' })
  await visible('12 von 12 Keywords')
  await click('Ansicht speichern')
  await dialog.getByRole('textbox', { name: 'Name der Ansicht' }).fill('Meine Chancen')
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await visible('Ansicht gespeichert')
  await click('Filter zurücksetzen')
  await visible('20 von 24 Keywords')
  await page
    .getByRole('combobox', { name: 'Gespeicherte Ansichten' })
    .selectOption({ label: 'Meine Chancen' })
  await visible('12 von 12 Keywords')
  await page.getByRole('button', { name: 'Ansicht löschen: Meine Chancen', exact: true }).click()
  await dialog.getByRole('button', { name: 'Ansicht löschen', exact: true }).click()
  await visible('Ansicht gelöscht')
  await click('Filter zurücksetzen')

  await verifyLayout(page, 'Keyword organization')
  await page.setViewportSize({ width: 375, height: 815 })
  await verifyLayout(page, 'Keyword organization mobile')
  clean()
})

await test('example keyword library, mobile details, and matrix view remain responsive and read-safe', async () => {
  await using p = await startBrowserSession()
  const { page, click, visible, clean } = p
  await click('Keyword-Datenbank')
  await visible('Beispiel · alpenrad.de')
  await visible('192.390')
  await verifyLayout(page, 'Keyword library example')
  await page.setViewportSize({ width: 375, height: 815 })
  await click('Details zu e-bike kaufen')
  await page.locator('.kl-more').getByText('Veröffentlicht', { exact: true }).waitFor()
  await click('Details zu e-bike kaufen')
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Matrix')
  await visible('Thema × Intention')
  await click('Thema × Position')
  await visible('Top 3')
  await click('Tabelle')
  await visible('192.390')
  clean()
})
