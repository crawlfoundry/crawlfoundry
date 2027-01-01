import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  OrganizationResult,
  TeamView,
  type OrganizationChange,
  type Permission,
} from '@crawlfoundry/contracts/organization'
import { local, type Local } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { login } from '../client.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchLanguage } from './language.ts'

async function issuer(t: Local) {
  const cookie = await login(t, 'owner')
  const root = t.origin + '/api/v1'
  const team = root + '/organizations/' + t.fixture.org
  async function access() {
    const data = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const org = data.directory?.organizations.find((item) => item.organizationId === t.fixture.org)
    assert.ok(org)
    const headers = {
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': data.identity.session,
      'X-Crawl-Access': org.accessRevision,
    }
    return { headers, revision: org.revision }
  }
  async function issue(change: OrganizationChange) {
    const { headers, revision } = await access()
    const response = await fetch(team + '/change', {
      method: 'POST',
      headers,
      body: JSON.stringify({ revision, change }),
    })
    assert.equal(response.status, 200)
    const { invitation } = OrganizationResult.parse(await response.json())
    assert.ok(invitation)
    return invitation.token
  }
  const invite = (email: string, permission: Permission) =>
    issue({ action: 'invite', email, permission })
  async function renew(email: string) {
    const { headers } = await access()
    const state = TeamView.parse(await (await fetch(team + '/team', { headers })).json())
    const item = state.invitations.find((invite) => invite.email === email)
    assert.ok(item)
    return issue({ action: 'renew', invitationId: item.id })
  }
  return { invite, renew }
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

async function register(page: Page, name: string, password: string) {
  await page.getByLabel('Dein Name').fill(name)
  await page.getByLabel('Passwort', { exact: true }).fill(password)
  await button(page, 'Konto anlegen und beitreten').click()
}

await test('invitation links open privately and end at the appropriate organization destination', async (runner) => {
  await using t = await local({ web: true, worker: false })
  const browser = await launch()
  const { invite, renew } = await issuer(t)
  const site: Permission = {
    role: 'member',
    level: 'read',
    scope: 'site',
    targets: [t.fixture.a],
    billing: false,
  }
  const invalid =
    'Dieser Einladungslink ist ungültig oder abgelaufen. Bitte das Team um einen neuen Link.'
  const link = (token: string) => t.origin + '/#/einladung?invite=' + token
  const leaks: string[] = []
  const sensitive = new Set([t.password])
  function contains(text: string) {
    return [...sensitive].some((s) => text.includes(s))
  }
  async function recipient(wrongAccount = false) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    if (wrongAccount) {
      const account = await context.request.post(t.origin + '/api/v1/demo', {
        headers: { origin: t.origin },
        data: { profile: 'owner' },
      })
      assert.equal(account.status(), 200)
    }
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', () => leaks.push('Unexpected browser error'))
    page.on('console', (message) => {
      if (contains(message.text())) leaks.push('Console')
    })
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.origin !== t.origin) leaks.push('External origin')
      if (contains(req.url()) || contains(JSON.stringify(req.headers())))
        leaks.push('URL or request headers')
      if (
        contains(req.postData() ?? '') &&
        ![
          '/api/v1/login',
          '/api/v1/invitations/preview',
          '/api/v1/invitations/register',
          '/api/v1/invitations/accept',
        ].includes(url.pathname)
      )
        leaks.push('Unexpected request body')
    })
    return page
  }
  async function privatePage(page: Page) {
    const state = await page.evaluate(() =>
      JSON.stringify([
        location.href,
        history.state,
        document.title,
        document.body.innerText,
        document.cookie,
        localStorage,
        sessionStorage,
      ]),
    )
    assert.ok(
      !contains(state),
      'Invitation or signup credentials remained in the visible page or browser storage',
    )
    assert.deepEqual(leaks, [])
  }
  // Organization pages live under the readable organization address (ADR 0010).
  const orgPaths: Record<string, string> = {
    // The only website somebody may see opens directly.
    '/org': '/o/studio-nord/w/garten-example',
    '/org/berichte': '/o/studio-nord/reports',
    '/org/guthaben': '/o/studio-nord/funds',
  }
  async function destination(page: Page, path: string, heading: string | RegExp) {
    await page.waitForURL((url) => url.pathname === orgPaths[path] && !url.hash)
    await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    await privatePage(page)
    await verifyLayout(page, path)
  }
  try {
    await runner.test(
      'a wrong account must switch, authenticate as the invited person and explicitly accept',
      async () => {
        const token = await invite('other@demo.example', site)
        sensitive.add(token)
        const page = await recipient(true)
        await page.goto(link(token))
        await button(page, 'Konto wechseln').waitFor()
        // An old invitation link lands on /invite with the token gone from the address.
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).hash, '/invite')
        assert.equal(await button(page, 'Einladung annehmen').count(), 0)
        assert.equal(await page.locator('input').count(), 0)
        await privatePage(page)
        await button(page, 'Konto wechseln').click()
        await button(page, 'Ich habe ein Konto').click()
        const password = page.getByLabel('Passwort', { exact: true })
        await password.fill(secret())
        await button(page, 'Anmelden und Einladung prüfen').click()
        await page.getByText('Anmeldung fehlgeschlagen. Prüfe deine Angaben.', { exact: true }).waitFor()
        assert.equal(await password.inputValue(), '')
        await password.fill(t.password)
        await button(page, 'Anmelden und Einladung prüfen').click()
        await button(page, 'Einladung annehmen').waitFor()
        await privatePage(page)
        await button(page, 'Einladung annehmen').click()
        await destination(page, '/org', 'Übersicht')
        const sites = await page.locator('body').innerText()
        assert.match(sites, /garten\.example/)
        assert.doesNotMatch(sites, /radhaus\.example|atelier\.example/)
        await page.goto(link(token))
        await page.getByText(invalid, { exact: true }).waitFor()
        await privatePage(page)
        await page.context().close()
        // Without a session both ways are offered, so the page never tells whether
        // the address already has an account.
        const guest = await recipient()
        const again = await invite('owner@foreign.example', site)
        sensitive.add(again)
        await guest.goto(link(again))
        const known = button(guest, 'Ich habe ein Konto')
        await known.waitFor()
        assert.equal(await button(guest, 'Konto erstellen').getAttribute('aria-pressed'), 'true')
        await known.click()
        await button(guest, 'Anmelden und Einladung prüfen').waitFor()
        assert.equal(await guest.getByLabel('Dein Name').count(), 0)
        await privatePage(guest)
        await guest.context().close()
      },
    )
    await runner.test(
      'a replacement link clears stale form data and client registration lands on shared reports only',
      async () => {
        const email = 'client@invites.example'
        const first = await invite(email, { ...site, level: 'customer' })
        const password = secret()
        sensitive.add(first)
        sensitive.add(password)
        const page = await recipient()
        await page.goto(link(first))
        await page.getByRole('heading', { name: 'Einladung zu Studio Nord' }).waitFor()
        await page.getByText(/Kunden-Sicht/).waitFor()
        for (const width of [1440, 1024, 768, 375]) {
          await page.setViewportSize({ width, height: 820 })
          await verifyLayout(page, 'Invite ' + width)
        }
        await accessibility(page)
        await privatePage(page)
        const token = await renew(email)
        sensitive.add(token)
        await register(page, 'Vorheriger Entwurf', password)
        await page.getByText(/^Das hat nicht geklappt\. Hast du schon ein Konto/).waitFor()
        await page.goto(link(token))
        const name = page.getByLabel('Dein Name')
        await name.waitFor()
        assert.equal(await name.inputValue(), '')
        assert.equal(await page.getByLabel('Passwort', { exact: true }).inputValue(), '')
        await register(page, 'Mara König', password)
        await destination(page, '/org/berichte', 'Freigegebene Berichte')
        const body = await page.locator('body').innerText()
        assert.doesNotMatch(body, /Guthaben|Aufladen|Person einladen|radhaus\.example|atelier\.example/)
        await page.reload()
        await destination(page, '/org/berichte', 'Freigegebene Berichte')
        await page.context().close()
      },
    )
    await runner.test(
      'ambiguous and reloaded links stay invalid until reopened, finance registration lands on usage',
      async () => {
        const token = await invite('finance@invites.example', {
          role: 'member',
          scope: 'none',
          level: 'read',
          targets: [],
          billing: true,
        })
        const password = secret()
        sensitive.add(token)
        sensitive.add(password)
        const page = await recipient()
        await page.goto(link(token) + '&invite=' + token)
        await page.getByText(invalid, { exact: true }).waitFor()
        await privatePage(page)
        await page.goto(link(token))
        await page.getByText(/Finanzrecht/).waitFor()
        await switchLanguage(page, 'EN')
        // Before the sign-in the colours follow the device.
        await page.emulateMedia({ colorScheme: 'dark' })
        await page.locator('html[data-theme=dark]').waitFor()
        await page.getByText(/Billing permission/).waitFor()
        await page.getByRole('heading', { name: 'Invitation to Studio Nord' }).waitFor()
        await verifyLayout(page, 'Finance invitation in English')
        await accessibility(page)
        await switchLanguage(page, 'DE')
        await page.emulateMedia({ colorScheme: 'light' })
        await page.reload()
        await page.getByText(invalid, { exact: true }).waitFor()
        await privatePage(page)
        await page.goto(link(token))
        await register(page, 'Ari Kaufmann', password)
        await destination(page, '/org/guthaben', /^Team und Guthaben$/)
        assert.doesNotMatch(
          await page.locator('main').innerText(),
          /garten\.example|radhaus\.example|atelier\.example/,
        )
        await page.context().close()
      },
    )
    await runner.test(
      'a newly opened link supersedes a pending preview and survives an earlier registration completing in the same tab',
      async () => {
        const first = await invite('first@invites.example', site)
        const second = await invite('second@invites.example', site)
        const password = secret()
        for (const value of [first, second, password]) sensitive.add(value)
        const page = await recipient()
        const delay = async (path: string) => {
          const gate = Promise.withResolvers<void>()
          const url = '**/api/v1/invitations/' + path
          await page.route(
            url,
            async (route) => {
              await gate.promise
              await route.continue()
            },
            { times: 1 },
          )
          return { requested: page.waitForRequest(url), release: gate.resolve }
        }
        const preview = await delay('preview')
        try {
          await page.goto(link(first))
          await preview.requested
          await page.goto(link(second))
          await page.getByText(/Eingeladen ist second@invites/).waitFor()
        } finally {
          preview.release()
        }
        await page.unrouteAll({ behavior: 'wait' })
        await privatePage(page)
        const submit = await delay('register')
        try {
          await register(page, 'Zweites Konto', password)
          await submit.requested
          // A new link in the same tab: same document, so the earlier request still completes.
          await page.goto(t.origin + '/invite#' + first)
          await page.getByText(/Eingeladen ist first@invites/).waitFor()
        } finally {
          submit.release()
        }
        // The completed request changes the active session. It must not replace the newer link.
        await page
          .getByRole('button', { name: 'Konto wechseln' })
          .or(page.getByRole('heading', { name: 'Studio Nord', exact: true }))
          .first()
          .waitFor()
        // An old invitation link lands on /invite with the token gone from the address.
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).hash, '/invite')
        await button(page, 'Konto wechseln').waitFor()
        await page.getByText(/Eingeladen ist first@invites/).waitFor()
        await privatePage(page)
        await page.context().close()
      },
    )
  } finally {
    await browser.close()
  }
})
