// The Connect limit of a cloud, raised through the window against the real server with a
// throwaway account: its own password, a second step from an app and the stored result.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '@crawlfoundry/server/app'
import { hashPassword, sessions } from '@crawlfoundry/server/auth'
import { root, secret } from '../../tools/postgres.ts'
import { inCloud } from '../db/signup-fixture.ts'
import { setup } from '../setup.ts'
import { totp } from '../totp.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

const origin = 'https://cloud.example'

await test('a higher limit needs the own password and a fresh code, a lower one neither', async () => {
  const password = secret()
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ passwordHash: await hashPassword(password) }))
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const cloud = resources.use(await inCloud(t))
  await t.admin.query(
    `INSERT INTO billing.connect_supply_limit(epoch,cents,changed_at,changed_by)
     SELECT epoch,50000,1,$1 FROM app.installation`,
    [owner.subject],
  )
  const auth = resources.adopt(await sessions(t.urls.auth, origin, secret(), t.epoch), (a) => a.close())
  const service = resources.adopt(
    await createApp({
      db: cloud.system.app,
      auth,
      origin,
      connectionKey: randomBytes(32),
      webRoot: process.env.CF_WEB_DIST || join(root, 'apps/web/dist'),
      events: { listen: false },
    }),
    (running) => running.close(),
  )
  const stored = async () => {
    const { rows } = await t.admin.query<{ cents: string }>(
      'SELECT cents FROM billing.connect_supply_limit',
    )
    return rows.map(({ cents }) => Number(cents))
  }
  const journal = async () => {
    const { rows } = await t.admin.query<{ event: string; actor: string }>(
      `SELECT event,actor FROM app.system_event WHERE event LIKE 'connect_limit:%' ORDER BY at`,
    )
    return rows
  }

  const browser = resources.adopt(await launch(), (b) => b.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, locale: 'de-DE' })
  // The address exists only in this test. Every request ends at the server above.
  await context.route('**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    assert.equal(url.origin, origin, 'nothing leaves the test')
    // The open stream only announces changes.
    if (url.pathname.endsWith('/events')) return route.abort()
    const body = request.postDataBuffer()
    const answer = await service.app.request(url.href, {
      method: request.method(),
      headers: { ...(await request.allHeaders()), host: url.host },
      ...(body && { body: new Uint8Array(body) }),
    })
    const headers = Object.fromEntries(answer.headers)
    const cookies = answer.headers.getSetCookie()
    if (cookies.length) headers['set-cookie'] = cookies.join('\n')
    return route.fulfill({
      status: answer.status,
      headers,
      body: Buffer.from(await answer.arrayBuffer()),
    })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
  await page.goto(origin + '/admin/sales')
  await page.locator('input[type=email]').fill('owner@demo.example')
  await page.locator('input[name=password]').fill(password)
  await button('Anmelden').click()

  // In a cloud nobody operates without a second step.
  await page.locator('input[type=email]').waitFor({ state: 'detached' })
  await page.locator('input[name=password]').fill(password)
  await button('Weiter').click()
  await page.getByText('Von Hand eingeben').click()
  const key = (await page.locator('.factor-secret').innerText()).replaceAll(' ', '')
  await page.getByLabel('Code aus der App').fill(totp(key))
  await button('Bestätigen').click()
  await button('Codes sind gesichert').click()

  const dialog = page.getByRole('dialog')
  const start = async (cents: string) => {
    await button('Grenze ändern').click()
    await dialog.getByRole('button', { name: cents }).click()
  }
  await start('750 €')
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  const refused = dialog.getByText('Passwort oder Code stimmt nicht. Die Grenze ist unverändert.')
  const prove = async (own: string, given: string) => {
    await dialog.getByLabel('Dein Passwort').fill(own)
    await dialog.getByLabel('Code aus deiner App').fill(given)
    const answer = page.waitForResponse('**/api/v1/operator/connect/limit')
    await dialog.getByRole('button', { name: 'Erhöhen auf 750 €' }).click()
    return (await answer).status()
  }
  const code = () => totp(key, Date.now() + 30_000)
  const wrong = () => (code() === '000000' ? '111111' : '000000')
  for (const [own, given] of [
    [secret(), code()],
    [password, wrong()],
  ] as const) {
    assert.equal(await prove(own, given), 403)
    await refused.waitFor()
    assert.deepEqual(await stored(), [50_000])
  }
  await verifyLayout(page, 'limit refused')
  await accessibility(page)
  assert.equal(await prove(password, code()), 200)
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(await stored(), [75_000])
  await page
    .getByText(/750,00\s€/)
    .first()
    .waitFor()
  await page.screenshot({ path: '.agent-work/staging/browser/grenze-echt-1440.png', fullPage: true })

  await start('450 €')
  await dialog.getByRole('button', { name: /^Senken/ }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(await stored(), [45_000])
  assert.deepEqual(
    (await journal()).map(({ event, actor }) => [event, actor === owner.subject]),
    [
      ['connect_limit:50000:75000', true],
      ['connect_limit:75000:45000', true],
    ],
  )
})
