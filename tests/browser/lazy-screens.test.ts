// What a page loads and when: the first address fetches the code of its own screen and one
// language only, a hover or focus of a link fetches the code of exactly that screen. While
// code or texts are on their way, the last thing a person did wins.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { local } from '../../tools/local.ts'
import { account, add } from '../site-transfer.ts'
import { launch } from './browser.ts'
import { serveBundle } from './bundle.ts'

const shell = readFileSync('apps/web/src/main.tsx', 'utf8')
const screens = new Set([...shell.matchAll(/import\('\.\/([\w-]+)\.tsx'\)/g)].map(([, name]) => name))

await test('a page loads its own screen and language, others on demand, and the last action wins', async () => {
  assert.ok(screens.size > 25)
  await using site = await local({ web: true, worker: false })
  const browser = await launch({
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1900, height: 900 },
      serviceWorkers: 'block',
    })
    await serveBundle(context, site.origin)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    let files: string[] = []
    page.on('request', (request) => {
      const name = /\/assets\/([\w-]+)-[\w-]{8}\.js$/.exec(new URL(request.url()).pathname)?.[1]
      if (name) files.push(name)
    })
    const code = () => files.filter((name) => screens.has(name)).toSorted()
    const texts = () => files.filter((name) => name.startsWith('texts-'))
    // Holds back a file until the returned function lets it through.
    const hold = async (name: string) => {
      const gate = Promise.withResolvers<void>()
      await page.route('**/assets/' + name + '-*.js', async (route) => {
        await gate.promise
        await route.fallback()
      })
      return () => gate.resolve()
    }

    const login = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: 'owner' },
    })
    assert.equal(login.status(), 200)

    // The theme chosen while the other language still loads stays.
    const english = await hold('texts-en')
    const stored = page.waitForResponse(
      (response) => response.url().endsWith('/api/v1/account') && response.request().method() === 'POST',
    )
    await page.goto(site.origin)
    await page.getByRole('button', { name: /^Konto · / }).click()
    await page.getByRole('menuitemradio', { name: 'English', exact: true }).click()
    await stored
    await page.getByRole('menuitemradio', { name: 'Dunkel', exact: true }).click()
    await page.locator('html[lang=de][data-theme=dark]').waitFor({ state: 'attached' })
    english()
    await page.locator('html[lang=en]').waitFor({ state: 'attached' })
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.deepEqual(texts(), ['texts-de', 'texts-en'])
    await page.waitForLoadState('networkidle')
    // Away from every link, so nothing is loaded for a hover.
    await page.mouse.move(1890, 890)
    files = []
    // A document of its own: what the first address loads is the question here.
    await page.goto(site.origin + '/o/studio-nord/w/garten-example/settings', { waitUntil: 'load' })
    await page.locator('main .settings-nav').waitFor()
    await page.waitForLoadState('networkidle')
    assert.deepEqual(code(), ['settings'])
    assert.deepEqual(texts(), ['texts-en'])

    const area = (path: string) => page.locator(`aside a[href$="${path}"]`).first()
    const arrived = (name: string) =>
      page.waitForFunction(
        (file) => {
          const pattern = new RegExp(file)
          return performance.getEntriesByType('resource').some((entry) => pattern.test(entry.name))
        },
        '/assets/' + name + '-[\\w-]{8}\\.js$',
      )
    await area('/knowledge').hover()
    await arrived('knowledge')
    assert.deepEqual(code(), ['knowledge', 'settings'])
    await area('/ai/tracking').focus()
    await arrived('visibility')
    assert.deepEqual(code(), ['knowledge', 'settings', 'visibility'])

    // Waits longer than a click waits for the code of its screen (main.tsx).
    const after = (path: string, back: boolean) =>
      page.evaluate(
        async ([next, leave]) => {
          const click = (end: string) =>
            document.querySelector<HTMLElement>(`aside a[href$="${end}"]`)?.click()
          click('/backlinks')
          if (leave) history.back()
          else click(next)
          await new Promise((done) => setTimeout(done, 600))
          return location.pathname
        },
        [path, back] as const,
      )
    const backlinks = await hold('backlinks')
    await area('/knowledge').click()
    await page.waitForURL('**/knowledge')
    assert.match(await after('/settings', true), /\/settings(\/\w+)?$/)
    assert.match(await after('/knowledge', false), /\/knowledge$/)
    backlinks()
    await arrived('backlinks')
    assert.match(new URL(page.url()).pathname, /\/knowledge$/)

    // An action that needs the room of the period folds it at once. The head never
    // shows its tabs in a second row for the time until the next task.
    await area('/backlinks').click()
    await page.waitForURL('**/backlinks')
    await page.locator('main .page-bar .period-picker[data-narrow=false]').waitFor()
    const head = await page.evaluate(async () => {
      const bar = document.querySelector<HTMLElement>('main .page-bar')
      const picker = bar?.querySelector<HTMLElement>('.period-picker')
      const spacer = document.createElement('i')
      spacer.style.cssText = 'flex:none;overflow:hidden'
      bar?.querySelector('.page-actions')?.append(spacer)
      const fits = new Set<string | undefined>()
      for (let width = 40; width < 1900 && picker?.dataset.narrow === 'false'; width += 8) {
        spacer.style.width = width + 'px'
        spacer.textContent = String(width)
        // Observers and what follows from them, but no further task and no paint.
        for (let i = 0; i < 20; i++) await Promise.resolve()
        fits.add(bar?.dataset.fit)
      }
      spacer.remove()
      return { narrow: picker?.dataset.narrow, wrapped: fits.has('stack') }
    })
    assert.deepEqual(head, { narrow: 'true', wrapped: false })

    // A new website changes what the session may see, and the page starts anew. A navigation
    // that still waits for its code arrives all the same.
    const owner = await account(site, 'owner')
    const content = await hold('content')
    await area('/content').click()
    await add(owner, 'neu.example')
    await page.waitForURL('**/content')
    content()
    await page.locator('main .page-bar').waitFor()

    // Without the file of the chosen language the page starts in the other one.
    await page.route('**/assets/texts-en-*.js', (route) => route.abort())
    await page.reload()
    await page.locator('main .page-bar').waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'de')
    // The button for the missing language says what helps instead of doing nothing.
    await page.goto(site.origin + '/account', { waitUntil: 'load' })
    await page.getByRole('button', { name: /^Konto · / }).click()
    await page.getByRole('menuitemradio', { name: 'English', exact: true }).click()
    await page.getByRole('button', { name: 'Neu laden', exact: true }).waitFor()
    assert.deepEqual(errors, [])
    // Without both files the page names the reason and the next step in both languages.
    await page.route('**/assets/texts-de-*.js', (route) => route.abort())
    for (const path of ['/', '/github/share']) {
      await page.goto(site.origin + path, { waitUntil: 'load' })
      await page.getByRole('alert').getByText('The text of this page could not be loaded.').waitFor()
      await page.getByRole('button', { name: 'Neu laden · Reload', exact: true }).waitFor()
    }
    assert.equal(errors.length, 1)
  } finally {
    await browser.close()
  }
})
