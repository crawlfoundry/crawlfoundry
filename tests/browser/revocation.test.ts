import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { installation, openDatabase } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { policy } from '@crawlfoundry/core'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'

await test('a dead HTTP service expires on a heartbeat even without a workspace change', async () => {
  await using demo = await local({ web: true, worker: false, events: { listen: false, interval: 600 } })
  await using resources = new AsyncDisposableStack()
  const admin = new Client({ connectionString: demo.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [demo.fixture.owner.subject])
  const site = await maintain(demo.urls.migrate, demo.epoch, {
    action: 'site',
    email: 'owner@demo.example',
    organization: demo.fixture.org,
    origin: 'http://studio.example',
    activate: true,
  })
  assert.ok('workspace' in site)
  const worker = await openDatabase({ url: demo.urls.worker, role: 'worker', epoch: demo.epoch, policy })
  resources.defer(() => worker.close())
  await installation.heartbeat(worker, true, true)
  const browser = await launch()
  resources.defer(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(20_000)
  await page.request.post(demo.origin + '/api/v1/demo', {
    headers: { origin: demo.origin },
    data: { profile: 'owner' },
  })
  await page.goto(demo.origin + '/#/audit?site=' + site.workspace)
  const start = page.getByRole('button', { name: 'Website prüfen', exact: true })
  await start.waitFor()
  // The recovery once stayed out on a hosted runner without any server error.
  // Name the last answers, so a repeat shows what the page was waiting for.
  const answers: string[] = []
  const note = (state: string | number, url: string) => answers.push(state + ' ' + new URL(url).pathname)
  page.on('response', (r) => note(r.status(), r.url()))
  page.on('requestfailed', (r) => note(r.failure()?.errorText ?? 'failed', r.url()))
  const release = await holdAuthorizedResponse(page)
  try {
    await admin.query("UPDATE app.service_check SET seen=1 WHERE name='http'")
    await page.getByText(/HTML-Export ist nicht verbunden/).waitFor()
  } finally {
    release()
  }
  await delay(100)
  assert.equal(await start.count(), 0)
  await installation.heartbeat(worker, true, true)
  await start.waitFor().catch(async (cause: unknown) => {
    const shown = await page.locator('body').innerText()
    throw new Error('No recovery: ' + answers.slice(-12).join(', ') + ' | ' + shown.slice(0, 400), {
      cause,
    })
  })
})

async function open(page: Page, origin: string) {
  await page.goto(origin + '/#/dashboard')
  await page.getByText('Dashboard', { exact: true }).first().waitFor()
  await page.getByText('garten.example', { exact: true }).first().waitFor()
  assert.equal(await page.evaluate(() => document.visibilityState), 'visible')
}
async function holdAuthorizedResponse(page: Page) {
  const captured = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let intercepted = false
  await page.route('**/api/v1/dashboard', async (route) => {
    if (intercepted) return route.continue()
    intercepted = true
    const response = await route.fetch()
    assert.equal(response.status(), 200)
    captured.resolve()
    await release.promise
    await route.fulfill({ response }).catch(() => undefined)
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await captured.promise
  return release.resolve
}
async function privateContent(page: Page) {
  return /garten\.example|Studio Nord|Jana Wolf/.test(await page.locator('body').innerText())
}

await test('two visible tabs discard delayed success after lost notifications and a role change, then after a code-policy update', async () => {
  await using demo = await local({ web: true, worker: false, events: { listen: false, interval: 1500 } })
  const browser = await launch()
  const admin = new Client({ connectionString: demo.urls.migrate })
  await admin.connect()
  try {
    const ctx = await browser.newContext()
    ctx.setDefaultTimeout(20_000)
    const headers = { origin: demo.origin }
    const login = await ctx.request.post(demo.origin + '/api/v1/demo', {
      headers,
      data: { profile: 'editor' },
    })
    assert.equal(login.status(), 200)
    const tabs = [await ctx.newPage(), await ctx.newPage()]
    await Promise.all(tabs.map((page) => open(page, demo.origin)))
    for (const kind of ['membership', 'policy']) {
      const release = await Promise.all(tabs.map(holdAuthorizedResponse))
      const start = Date.now()
      if (kind === 'membership') {
        await admin.query("UPDATE app.membership SET scope='none' WHERE user_id=$1", [
          demo.fixture.editor.subject,
        ])
      } else {
        await admin.query('UPDATE app.installation SET policy=$1', [
          JSON.stringify({ read: ['owner'], start: ['owner'] }),
        ])
      }
      const denied = await ctx.request.get(
        demo.origin + '/api/v1/workspaces/' + demo.fixture.a + '/audits/' + crypto.randomUUID(),
      )
      assert.equal(denied.status(), kind === 'membership' ? 404 : 503)
      try {
        await Promise.all(
          tabs.map((page) =>
            page
              .getByText(kind === 'membership' ? 'Keine Website verfügbar' : /vorübergehend gesperrt/)
              .waitFor(),
          ),
        )
        assert.ok(Date.now() - start < 45000)
      } finally {
        for (const unblock of release) unblock()
      }
      await delay(200)
      for (const page of tabs) {
        assert.equal(await privateContent(page), false)
        await page.unrouteAll({ behavior: 'wait' })
      }
      if (kind === 'membership') {
        await admin.query("UPDATE app.membership SET scope='customer' WHERE user_id=$1", [
          demo.fixture.editor.subject,
        ])
        await Promise.all(tabs.map((page) => open(page, demo.origin)))
      }
    }
  } finally {
    await browser.close()
    await admin.end()
  }
})

await test('old responses after changing account and a disconnected stream cannot keep private data alive', async () => {
  await using demo = await local({ web: true, worker: false })
  const browser = await launch()
  try {
    const ctx = await browser.newContext()
    ctx.setDefaultTimeout(20_000)
    const login = (profile: string) =>
      ctx.request.post(demo.origin + '/api/v1/demo', {
        headers: { origin: demo.origin },
        data: { profile },
      })
    assert.equal((await login('owner')).status(), 200)
    const page = await ctx.newPage()
    await page.clock.install()
    await open(page, demo.origin)
    const main = page.getByRole('main')
    const reader = page.getByRole('button', { name: 'Konto · EB', exact: true })
    await main.getByRole('button', { name: 'radhaus.example', exact: true }).waitFor()
    const release = await holdAuthorizedResponse(page)
    try {
      assert.equal((await login('reader')).status(), 200)
      await reader.waitFor()
    } finally {
      release()
    }
    await page.unrouteAll({ behavior: 'wait' })
    await delay(100)
    assert.ok(await reader.isVisible())
    await main.getByRole('button', { name: 'garten.example', exact: true }).waitFor()
    assert.equal(await main.getByRole('button', { name: /\.example öffnen$/ }).count(), 1)
    // With a single organization the list carries no group heading.
    assert.equal(await main.locator('summary').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /radhaus\.example/)
    // Break the stream and hold fallback reads open so only the heartbeat can expire the data.
    const resume = Promise.withResolvers<void>()
    await page.route('**/api/v1/dashboard', async (route) => {
      await resume.promise
      await route.abort()
    })
    try {
      // The stream breaks at once, but stopping the database can outlast the
      // heartbeat on a busy machine. Look for the notice while it shuts down.
      await Promise.all([
        page.getByText('Verbindung wird wiederhergestellt', { exact: true }).waitFor(),
        demo.close(),
      ])
      await page.clock.fastForward(46000)
      await page.getByText(/Server antwortet nicht/).waitFor()
      assert.equal(await reader.count(), 0)
      assert.equal(await privateContent(page), false)
    } finally {
      resume.resolve()
      await page.unrouteAll({ behavior: 'wait' })
    }
  } finally {
    await browser.close()
  }
})
