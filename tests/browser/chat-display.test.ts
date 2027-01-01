import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDisplays } from '../../apps/web/displays.mjs'
import type { Sample } from '../displays.ts'
import { frame } from '../displays/purchase.ts'
import { cases as rankings } from '../displays/rankings.ts'
import { withComponent } from './component-page.ts'

const component = `
  import { createRoot } from 'react-dom/client'
  import { ChatDisplay } from './chat-display.tsx'
  import { PageContext } from './context.ts'
  import { translator } from './messages.ts'

  const root = createRoot(document.getElementById('root'))
  const site = { workspaceId: '${frame.site?.id}' }
  window.addEventListener('show', ({detail}) => {
    const { width, dark, locale, path = '/rankings', props, key } = detail
    const search = { ansicht: 'keywords', page: 2, rkTag: 'A' }
    const go = (path, search) => {
      document.querySelector('output').textContent = JSON.stringify({path, search})
    }
    const page = { t: translator(locale), locale, dark, site, path, search, go }
    root.render(
      <PageContext.Provider value={page}>
        <section style={{width, position:'relative'}}>
          <ChatDisplay key={key} workspaceId={site.workspaceId} {...props} />
        </section>
      </PageContext.Provider>
    )
  })
`

const origin = 'https://app.example'
await test('browser echoes the local stamp without a receipt and handles withdrawn access', async () => {
  const client = `
    import { chatApi } from './chat-api.ts'
    const api = chatApi('test', { workspaceId: '${frame.site?.id}', accessRevision: 'test' })
    window.askLocal = async () => {
      const offer = await api.quote('conversation')
      if (!offer.ok || offer.payer !== null) return offer
      const { number, priceReceipt, stamp } = offer
      return api.ask('conversation', { question: 'Count', view: null, number, priceReceipt, stamp })
    }
  `
  await withComponent(client, async (page, mount) => {
    const stamp = 'a'.repeat(64)
    const unavailable = { ok: false, reason: 'unavailable' }
    const offer = {
      ok: true,
      payer: null,
      model: 'local',
      maximumCents: 0,
      number: 1,
      expiresAt: Date.now() + 60000,
      stamp,
      priceReceipt: null,
    }
    const questions: unknown[] = []
    await page.route(origin + '/**', (route) => {
      const request = route.request()
      if (request.url() === origin + '/')
        return route.fulfill({ contentType: 'text/html', body: '<main/>' })
      if (request.url().endsWith('/quote'))
        return route.fulfill({ json: questions.length ? unavailable : offer })
      if (request.url().endsWith('/turns')) {
        questions.push(request.postDataJSON())
        return route.fulfill({ json: { ok: false, reason: 'forbidden' } })
      }
      return route.abort()
    })
    await page.goto(origin)
    await mount()
    const ask = () => page.evaluate('window.askLocal()')
    assert.deepEqual(await ask(), { ok: false, reason: 'forbidden' })
    assert.deepEqual(await ask(), unavailable)
    assert.deepEqual(questions, [
      { question: 'Count', view: null, number: 1, stamp, priceReceipt: null },
    ])
  })
})

const options = { width: 380, dark: true, locale: 'de' }
const ready = { state: 'ready', name: 'rankings', filter: 'down', answer: rankings.bewegung!.answered }
const table = { jsonrpc: '2.0', method: 'crawl-foundry/show-table' }
const large = {
  jsonrpc: '2.0',
  method: 'ui/notifications/size-changed',
  params: { width: 380, height: 5000 },
}

await test('compact chat displays are isolated and read-only', async (suite) => {
  const built = await buildDisplays(undefined, 'compact')
  assert.equal(built.length, 12)
  await withComponent(component, async (page, mount) => {
    const requests: string[] = []
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url === origin + '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><main id="root"></main><output></output>',
        })
      const display = built.find(({ name }) => url === origin + '/displays/compact/' + name)
      if (!display) {
        requests.push(url)
        return route.abort()
      }
      return route.fulfill({
        contentType: 'text/html',
        headers: { 'Content-Security-Policy': "frame-ancestors 'self'; sandbox allow-scripts" },
        body: display.html,
      })
    })
    await page.goto(origin)
    await page.addStyleTag({ path: 'apps/web/src/display/frame.css' })
    await mount()
    let key = 0
    const show = async (props: object, settings: object = {}, replace = true) => {
      if (replace) key++
      await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('show', { detail })), {
        ...options,
        ...settings,
        key,
        props,
      })
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      )
    }
    const card = page.frameLocator('iframe')
    const element = page.locator('iframe')
    const result = page.locator('output')
    for (const { name, html } of built) {
      await suite.test(name, async () => {
        assert.ok(Buffer.byteLength(html) < 60_000, name)
        assert.match(html, /default-src 'none'; script-src 'sha256-[^']+'; style-src 'sha256-[^']+'/)
        const url = new URL(`../displays/${name}.ts`, import.meta.url)
        const { cases } = (await import(url.href)) as { cases: Record<string, Sample> }
        const sample = Object.values(cases)[0] ?? assert.fail(name)
        for (const width of [380, 800])
          for (const dark of [true, false]) {
            const locale = dark ? 'de' : 'en'
            const context = `${name} ${width} ${locale}`
            await show({ state: 'ready', name, answer: sample.answered }, { width, dark, locale })
            await card.locator('figure').waitFor()
            assert.equal(await element.getAttribute('sandbox'), 'allow-scripts')
            const box = (await element.boundingBox()) ?? assert.fail(context)
            assert.equal(box.width, width)
            assert.ok(box.height > 0 && box.height <= 420, context)
            const shape = await card.locator('html').evaluate((root) => ({
              theme: root.getAttribute('data-theme'),
              lang: root.getAttribute('lang'),
              overflow: [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight],
              rows: root.querySelectorAll('tbody tr').length,
              actions: root.querySelectorAll('button, a, form, img, iframe').length,
              footer: root.querySelector('footer')?.textContent,
              bottom: root.querySelector('footer')?.getBoundingClientRect().bottom,
              origin: window.origin,
            }))
            assert.equal(shape.origin, 'null')
            assert.equal(shape.theme, dark ? 'dark' : 'light')
            assert.equal(shape.lang, locale)
            assert.deepEqual(shape.overflow, [0, 0], context)
            assert.ok(shape.rows >= 1 && shape.rows <= 5, context)
            assert.ok(shape.bottom && shape.bottom <= box.height, context)
            assert.equal(shape.actions, 0)
            assert.match(shape.footer ?? '', /.+ · .+/)
            assert.doesNotMatch(await card.locator('body').innerText(), /undefined|NaN|\[object/)
          }
      })
    }

    await suite.test('only a valid message from this frame can filter its own table', async () => {
      await show({ state: 'loading' })
      const reserved = await page.locator('section').getByRole('status').boundingBox()
      await show(ready)
      const action = card.getByRole('button', { name: 'In der Tabelle zeigen' })
      await action.waitFor()
      assert.equal((await element.boundingBox())?.height, reserved?.height)
      assert.equal(await card.locator('tbody tr').count(), 5)
      assert.match(await card.locator('footer').innerText(), /2026.*gekaufte Daten/)
      await page.evaluate(
        (messages) => {
          const foreign = document.createElement('iframe')
          foreign.sandbox.add('allow-scripts')
          document.body.append(foreign)
          for (const data of messages)
            window.dispatchEvent(
              new MessageEvent('message', { source: foreign.contentWindow, origin: 'null', data }),
            )
          foreign.remove()
        },
        [large, table],
      )
      await card.locator('body').evaluate(
        (_, messages) => {
          for (const message of messages) parent.postMessage(message, '*')
        },
        [
          { ...table, params: { path: '/jobs' } },
          { ...large, params: { height: '1', width: 380 } },
          { jsonrpc: '2.0', method: 'tools/call', params: { name: 'purchases_confirm' } },
          { jsonrpc: '2.0', method: 'ui/open-link', params: { url: 'https://foreign.example' } },
        ],
      )
      await card.locator('body').evaluate(() => new Promise((done) => requestAnimationFrame(done)))
      assert.equal(await result.textContent(), '')
      assert.equal((await element.boundingBox())?.height, reserved?.height)
      assert.equal(page.url(), origin + '/')
      await action.click()
      await result.filter({ hasText: 'rkShow' }).waitFor()
      assert.deepEqual(JSON.parse(await result.innerText()), {
        path: '/rankings',
        search: { ansicht: 'keywords', rkTag: 'A', rkShow: 'down' },
      })
      await card.locator('body').evaluate((_, message) => parent.postMessage(message, '*'), large)
      await page.locator('iframe[height="420"]').waitFor()
      await show(ready, { path: '/audit', locale: 'en', dark: false }, false)
      await card.locator('html[lang=en][data-theme=light]').waitFor()
      await card.getByRole('button').waitFor({ state: 'detached' })
      await result.evaluate((node) => {
        node.textContent = ''
      })
      await card.locator('body').evaluate((_, message) => parent.postMessage(message, '*'), table)
      await show({ ...ready, workspaceId: 'other' })
      await page.getByText(/Nicht freigegeben/).waitFor()
      assert.equal(await result.textContent(), '')
      assert.equal(await element.count(), 0)
    })

    await suite.test('a timeline keeps the course and only the five latest rows', async () => {
      await show({ ...ready, answer: rankings.verlauf!.answered })
      await card.locator('figure svg path').waitFor()
      assert.equal(await card.locator('tbody tr').count(), 5)
      assert.match(await card.locator('tbody').innerText(), /%/)
      const phrase = '<img src="https://foreign.example/pixel">' + 'a'.repeat(800)
      await show({
        ...ready,
        answer: { ...frame, data: { items: [{ phrase, position: 4, previousPosition: 7 }] } },
      })
      await card.getByText(phrase, { exact: true }).first().waitFor()
      assert.equal(await card.locator('img, a').count(), 0)
      const overflow = () => card.locator('html').evaluate((node) => node.scrollWidth - node.clientWidth)
      assert.equal(await overflow(), 0)
      // In any font a long keyword gives way and its missing value stays inside.
      const long = {
        ...ready,
        name: 'keywords',
        answer: {
          ...frame,
          data: {
            items: [
              { phrase: 'rosen', volume: 90 },
              { phrase, volume: null },
            ],
          },
        },
      }
      await show(long, { width: 380 })
      const value = card.locator('figure > p b')
      await value.waitFor()
      const { x, width } = (await value.boundingBox()) ?? assert.fail()
      const frameBox = (await element.boundingBox()) ?? assert.fail()
      assert.ok(x + width <= frameBox.x + frameBox.width)
      assert.equal(await overflow(), 0)
    })
    await suite.test('empty, denied and failed answers stay in the card', async () => {
      await show({ ...ready, answer: rankings.leer!.answered })
      await card.getByText(/Keine Daten/).waitFor()
      await show({
        ...ready,
        answer: { ...frame, missing: [{ fields: ['data'], reason: 'no_right' }], data: {} },
      })
      await page.getByText(/Nicht freigegeben/).waitFor()
      assert.equal(await element.count(), 0)
      await show({ ...ready, answer: { ...frame, site: { id: 'foreign' }, data: {} } })
      await page.getByText(/Nicht freigegeben/).waitFor()
      assert.equal(await element.count(), 0)
      await show({ state: 'error', code: 'unavailable', requestId: '12345678abc' })
      assert.match(await page.getByRole('alert').innerText(), /Lade die Seite neu.*12345678/s)
      assert.equal(await element.count(), 0)
    })
    assert.deepEqual(requests, [])
  })
})
