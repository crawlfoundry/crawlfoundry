// This process runs inside the pinned, disposable Playwright test container.
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { chromium, type BrowserContext } from 'playwright'
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const read = async () => {
  const line = await lines.next()
  if (line.done) throw new Error('Missing test step')
  return String(line.value)
}
const origin = 'https://localhost:3410'
const timeout = 120000
let where = 'configuration'
async function exercise() {
  const pin = await read()
  assert.match(pin, /^[A-Za-z0-9+/]{43}=$/)
  const email = await read(),
    password = await read()
  const previous = await read()
  assert.match(previous, /^\d+\.\d+\.\d+$/)
  where = 'launch'
  const browser = await chromium.launch({
    timeout,
    args: ['--disable-gpu', '--ignore-certificate-errors-spki-list=' + pin],
  })
  try {
    let writes = 0,
      external = 0
    const asset = (url: string) => url.includes('/assets/previous-settings-')
    // The shell fetches a screen on the first hover or click of its link. Hold only the
    // fixture's request until each tab is ready to test the real proxy after the upgrade.
    const retain = Promise.withResolvers<void>()
    const retire = Promise.withResolvers<void>()
    function open(context: BrowserContext, resume: Promise<void>) {
      context.setDefaultTimeout(timeout)
      return context.route('**/*', async (r) => {
        const req = r.request()
        if (!req.url().startsWith(origin + '/')) {
          external++
          return r.abort()
        }
        if (req.method() === 'POST' && req.url() !== origin + '/api/v1/login') writes++
        if (previous === '0.0.0' && asset(req.url())) await resume
        await r.continue()
      })
    }
    // Without a stored choice the browser decides which language a page opens in.
    const locale = 'de-DE'
    const first = await browser.newContext({ locale })
    await open(first, retain.promise)
    const left = await first.newPage()
    where = 'initial login'
    await left.goto(origin, { waitUntil: 'domcontentloaded' })
    await left.getByLabel('E-Mail-Adresse').fill(email)
    await left.getByLabel('Passwort', { exact: true }).fill(password)
    await left.getByRole('button', { name: 'Anmelden', exact: true }).click()
    const settings = (p: typeof left) => {
      const match = { name: 'Einstellungen', exact: true }
      const link = p.getByRole('link', match)
      return previous === '0.0.0' ? link.first() : link.or(p.getByRole('button', match)).first()
    }
    await settings(left).waitFor()
    where = 'second context'
    const second = await browser.newContext({ locale, storageState: await first.storageState() })
    await open(second, retire.promise)
    const right = await second.newPage()
    await right.goto(origin, { waitUntil: 'domcontentloaded' })
    await settings(right).waitFor()
    const version = (p: typeof left) => p.locator('meta[name=cf-release]').getAttribute('content')
    for (const p of [left, right]) {
      assert.equal(await version(p), previous)
      assert.ok(
        !(await p.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))).some(
          asset,
        ),
      )
    }
    let navigations = 0
    right.on('request', (req) => {
      if (req.isNavigationRequest()) navigations++
    })
    console.log('OPEN')
    const current = await read()
    assert.match(current, /^\d+\.\d+\.\d+$/)
    where = 'resume after upgrade'
    for (const tab of [left, right]) {
      await tab.evaluate(() => window.dispatchEvent(new Event('focus')))
      await settings(tab).waitFor()
      assert.equal(await version(tab), previous)
    }
    if (previous !== '0.0.0') {
      // Real releases have no fixture-only chunk prefix. Never delete
      // a signed predecessor file that might be shared with the target.
      await settings(left).click()
      await left.getByText('Aktive Auswahl', { exact: true }).waitFor()
      assert.equal(navigations, 0)
      await right.reload({ waitUntil: 'domcontentloaded' })
      await settings(right).waitFor()
      assert.equal(await version(right), current)
      assert.equal(navigations, 1)
      assert.equal(writes, 0)
      assert.equal(external, 0)
      console.log('RELOADED')
      return
    }
    where = 'old module available'
    const retained = left.waitForResponse((r) => asset(r.url()))
    retain.resolve()
    await settings(left).click()
    where = 'retained module response'
    assert.equal((await retained).status(), 200)
    where = 'retained module rendered'
    await left.getByText('Aktive Auswahl', { exact: true }).waitFor()
    console.log('RETAINED')
    assert.equal(await read(), 'RETIRED')
    where = 'module withdrawn'
    const absent = right.waitForResponse((r) => asset(r.url()))
    retire.resolve()
    await settings(right).click()
    assert.equal((await absent).status(), 404)
    await right.getByText(/Diese Ansicht konnte nicht geladen werden/).waitFor()
    const reload = right.getByRole('button', { name: 'Neu laden', exact: true })
    assert.equal(await reload.count(), 1)
    assert.equal(navigations, 0)
    where = 'one manual reload'
    await reload.click()
    await right.getByText('Aktive Auswahl', { exact: true }).waitFor()
    assert.equal(await version(right), current)
    assert.equal(navigations, 1)
    assert.equal(writes, 0)
    assert.equal(external, 0)
    console.log('RELOADED')
    where = 'published evidence'
    const target = await read()
    assert.match(target, /^\/#\/action\?site=[a-f0-9-]{36}&task=[a-f0-9-]{36}$/)
    await right.goto(origin + target, { waitUntil: 'domcontentloaded' })
    await right.getByText('Behoben', { exact: true }).waitFor()
    await right.getByText('Local news', { exact: true }).waitFor()
    assert.equal(writes, 0)
    assert.equal(external, 0)
    console.log('PROOF')
  } finally {
    await browser.close()
  }
}
try {
  await exercise()
} catch (error) {
  // URLs, login data and Playwright's transcript stay inside this process.
  const type = error instanceof Error ? error.name : 'Error'
  console.log('FAILED ' + where + ' ' + type)
  process.exitCode = 1
}
