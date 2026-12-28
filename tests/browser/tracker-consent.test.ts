import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trackingScript } from '../../apps/server/src/tracker.ts'
import { launch } from './browser.ts'

await test('renewed consent resumes only new interactions on the same view', async () => {
  const browser = await launch({ args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'] })
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 900, height: 500 },
    })
    const base = 'https://metrics.example/api/website-analytics/'
    const url = 'https://site.example/guide'
    await page.route('**/*', (route) => {
      switch (route.request().url()) {
        case url:
          return route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><body style="height:2000px;margin:0">
              <a href="/detail" onclick="event.preventDefault()">Details</a>
              <script>window.setInterval = () => 0</script>
              <script defer src="${base}script" data-website-id="site" data-cf-host="site.example"
                data-crawl-foundry-verification="proof"></script>`,
          })
        case base + 'script':
          return route.fulfill({ contentType: 'application/javascript', body: trackingScript })
        case base + 'umami.js':
          // Record the two outgoing channels locally. Flush explicitly on pagehide.
          return route.fulfill({
            contentType: 'application/javascript',
            body: `window.sent ??= []
              window.umami = { track: async () => {
                const view = window.crawlFoundrySend('event', { website: 'site', url: location.href })
                if (view) sent.push('view:' + view.url)
              }}
              window.fetch = async (_, { body }) => {
                for (const {event, count} of JSON.parse(body).events) sent.push(...Array(count).fill(event))
              }
              umami.track()`,
          })
        default:
          return route.abort()
      }
    })
    const grant = (detail: boolean) =>
      page.evaluate(
        (detail) => dispatchEvent(new CustomEvent('crawl-foundry-consent', { detail })),
        detail,
      )
    const click = () => page.getByRole('link').click()
    const scroll = () =>
      page.evaluate(() => {
        scrollTo(0, document.body.scrollHeight)
        dispatchEvent(new Event('scroll'))
      })
    const flush = () =>
      page.evaluate(() => {
        dispatchEvent(new Event('pagehide'))
        return Reflect.get(window, 'sent') as string[]
      })
    await page.goto(url)
    await grant(true)
    await page.waitForFunction(() => 'umami' in window)
    await page.evaluate(() => dispatchEvent(new Event('scroll')))
    const first = ['view:/guide', '25']
    assert.deepEqual(await flush(), first)
    await click()
    await click()
    await scroll()
    await grant(false)
    await click()
    assert.deepEqual(await flush(), first)
    await grant(true)
    await grant(true)
    await click()
    await scroll()
    assert.deepEqual(await flush(), [...first, 'cell', 'click', '50', '75', '100'])
    await grant(false)
    await page.evaluate(() => history.pushState(null, '', '/next'))
    await grant(true)
    assert.equal((await flush()).filter((e) => e === 'view:/next').length, 1)
  } finally {
    await browser.close()
  }
})
