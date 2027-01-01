// Who sends which email of an installation. The server's numbers are tested in tests/db/mail.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { ConnectView } from '@crawlfoundry/contracts/connect-installation'
import type { MailResult, MailSettings } from '@crawlfoundry/contracts/mail'
import type { SignupRequests } from '@crawlfoundry/contracts/signup'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

type Kinds = MailSettings['kinds']
type Way = Kinds[number]['way']
const names = ['codes', 'notices', 'invitations', 'alerts', 'reports'] as const
const kindsOf = (
  way: (kind: Kinds[number]['kind']) => Way,
  today: number[],
  limits = [100, 50, 50, 100],
) =>
  names.map((kind, index): Kinds[number] => {
    const by = way(kind)
    const limit = by === 'connect' ? (limits[index] ?? null) : null
    return {
      kind,
      way: by,
      today: today[index] ?? 0,
      limit,
      ...(by === 'off' && { reason: 'mail_unavailable' }),
      ...(limit !== null &&
        (kind === 'codes' || kind === 'alerts') && {
          shared: true,
          sharedWith: [kind === 'codes' ? 'alerts' : 'codes'],
          poolUsed: (today[0] ?? 0) + (today[3] ?? 0),
          ownUsed: today[index] ?? 0,
        }),
    }
  })
const none: MailSettings = {
  kinds: kindsOf((kind) => (kind === 'invitations' || kind === 'reports' ? 'link' : 'off'), []),
  configured: false,
  version: 0,
  host: null,
  port: null,
  security: null,
  username: null,
  sender: null,
  passwordSet: false,
  test: null,
}
const connect: MailSettings = {
  ...none,
  connect: true,
  connectTest: true,
  kinds: kindsOf((kind) => (kind === 'reports' ? 'link' : 'connect'), [12, 3, 2, 15]),
}
const own: MailSettings = {
  ...none,
  kinds: kindsOf(() => 'smtp', [14, 3, 2, 6, 5]),
  configured: true,
  version: 1,
  host: 'smtp.garten.example',
  port: 587,
  security: 'starttls',
  username: 'post@garten.example',
  sender: 'post@garten.example',
  passwordSet: true,
}
const unlinked: ConnectView = {
  at: Date.now(),
  available: true,
  reachable: true,
  attempt: null,
  link: null,
  monthCents: 0,
  waiting: 0,
  organizations: [],
  uses: {},
  sources: {
    data: { source: 'own_key', revision: 0, login: null },
    answers: { source: 'own_key', revision: 0, stored: false },
  },
}
const linked: ConnectView = {
  ...unlinked,
  link: {
    id: randomUUID(),
    payer: 'Studio Nord',
    state: 'active',
    ended: null,
    since: Date.now() - 86_400_000,
    contactAt: Date.now(),
    availableCents: 2460,
    stopped: null,
    fundsUrl: null,
    monthlyLimit: 10000,
    payerLimit: 10000,
    products: ['organic', 'visibility'],
  },
}

await test('the operator sees who sends which email, what is left today and what to do next', async () => {
  await using p = await product()
  const { page, site, screens, clean } = p
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  await pg.end()
  // The page only trusts answers of its own release.
  const answered = await page.request.get(site.origin + '/api/v1/capabilities')
  const headers = { 'X-Crawl-Release': answered.headers()['x-crawl-release'] ?? '' }
  let mail = connect
  let view = linked
  let waiting = 0
  let unread = false
  await page.route('**/api/v1/operator/mail', (route) =>
    unread ? route.abort() : route.fulfill({ headers, json: mail }),
  )
  await page.route('**/api/v1/operator/connect', (route) => route.fulfill({ headers, json: view }))
  await page.route('**/api/v1/operator/registration', (route) => {
    const json: SignupRequests = {
      allowed: true,
      way: 'approval',
      links: { terms: null, privacy: null },
      requests: Array.from({ length: waiting }, (_, index) => ({
        id: randomUUID(),
        email: `neu${String(index)}@garten.example`,
        createdAt: Date.now(),
        expiresAt: Date.now() + 7 * 86400000,
        known: false,
      })),
    }
    return route.fulfill({ headers, json })
  })
  const main = page.getByRole('main')
  const card = main
    .locator('.ma-card')
    .filter({ has: page.getByRole('heading', { name: 'E-Mail', exact: true }) })
  const server = main.locator('.ma-card').filter({ hasText: 'Eigener Mailserver' }).last()
  const row = (name: string) =>
    card.getByRole('row').filter({
      has: page.getByRole('rowheader').getByText(name, { exact: true }),
    })
  const cells = (name: string) => row(name).getByRole('cell').allInnerTexts()
  const show = async (next: Partial<{ mail: MailSettings; view: ConnectView; waiting: number }>) => {
    mail = next.mail ?? connect
    view = next.view ?? linked
    waiting = next.waiting ?? 0
    await page.goto(site.origin + '/admin/providers')
    await card.waitFor()
  }

  await show({})
  await card.getByText('Kostenlos über Connect, ohne eigenen Mailserver.').waitFor()
  assert.match(
    (await cells('Codes'))[1] ?? '',
    /12 · zusammen 27 von 100\s*Gemeinsam mit der Zeile „Alarme“/,
  )
  assert.match(
    (await cells('Alarme'))[1] ?? '',
    /15 · zusammen 27 von 100\s*Gemeinsam mit der Zeile „Codes“/,
  )
  assert.deepEqual(await cells('Hinweise an dich'), ['Connect', '3 von 50'])
  assert.deepEqual(await cells('Kundenberichte'), ['Als Link', '–'])
  // Codes and alerts spend one limit and both say so.
  for (const name of ['Codes', 'Alarme'])
    await row(name)
      .getByTitle('Codes und Alarme teilen sich die Grenze. Zusammen heute 27 von 100.')
      .waitFor()
  assert.equal(await card.getByRole('button', { name: 'Testmail' }).count(), 1)
  await server.getByRole('button', { name: 'Einrichten: Eigener Mailserver' }).waitFor()
  await verifyLayout(page, 'Mail through Connect')
  await accessibility(page)
  await card.scrollIntoViewIfNeeded()
  await screens('admin-mail-connect')

  // 85 codes and 15 alerts: the common limit is spent although neither number reaches it.
  const full = {
    ...connect,
    kinds: kindsOf((k) => (k === 'reports' ? 'link' : 'connect'), [85, 3, 2, 15]),
  }
  await show({ mail: full, waiting: 4 })
  await card.getByText('Heute geht kein Code mehr raus').waitFor()
  await card.getByText('4 Konten warten auf deine Freigabe.').waitFor()
  assert.ok(await card.getByRole('button', { name: 'Testmail' }).isDisabled())
  for (const [label, part] of [
    ['Codes', 85],
    ['Alarme', 15],
  ] as const) {
    const total = row(label).locator('.tone-meter i')
    assert.equal(await total.evaluate((el: HTMLElement) => el.style.width), '100%')
    assert.equal(await total.locator('span').evaluate((el: HTMLElement) => el.style.width), part + '%')
  }
  await verifyLayout(page, 'Mail limit reached')
  await screens('admin-mail-full')
  await card.getByRole('button', { name: 'Freigeben' }).click()
  await page.waitForURL(site.origin + '/admin/registration')
  await show({ mail: full })
  await card.getByText('Ein eigener Mailserver kennt diese Grenze nicht.').waitFor()
  await card.getByRole('button', { name: 'Einrichten' }).waitFor()

  // The own server takes everything, and the test email says how it went.
  await show({ mail: own })
  await card.getByText('Dein Mailserver hat Vorrang vor Connect.').waitFor()
  assert.deepEqual(await cells('Codes'), ['Mailserver', '14'])
  await server.getByText('post@garten.example verschickt alles. Connect springt nicht ein.').waitFor()
  await verifyLayout(page, 'Mail through the own server')
  await screens('admin-mail-own')
  const sent = (state: 'pending' | 'sent' | 'failed') => ({
    ...own,
    test: {
      id: randomUUID(),
      state,
      failure: state === 'failed' ? ('auth' as const) : null,
      attempts: 1,
      createdAt: Date.now(),
      finishedAt: state === 'pending' ? null : Date.now(),
    },
  })
  let refused = true
  await page.route('**/api/v1/operator/mail/test', (route) => {
    if (refused) return route.abort()
    mail = sent('pending')
    const json: MailResult = { ok: true, settings: mail }
    return route.fulfill({ headers, json })
  })
  await card.getByRole('button', { name: 'Testmail' }).click()
  await card.getByRole('alert').waitFor()
  refused = false
  await card.getByRole('button', { name: 'Testmail' }).click()
  await card.getByRole('button', { name: 'Unterwegs' }).waitFor()
  assert.equal(await card.getByRole('button', { name: 'Unterwegs' }).isDisabled(), true)
  mail = sent('sent')
  await card.getByText('Testmail verschickt. Schau in dein Postfach.').waitFor()
  await show({ mail: sent('failed') })
  await card.getByText('Die Testmail kam nicht raus').waitFor()
  await card.getByRole('button', { name: 'Ändern' }).waitFor()

  // Removing asks once and says what follows.
  await page.route('**/api/v1/operator/mail/remove', (route) => {
    mail = connect
    const json: MailResult = { ok: true, settings: mail }
    return route.fulfill({ headers, json })
  })
  await show({ mail: { ...own, connect: true } })
  await server.getByRole('button', { name: 'Entfernen: Eigener Mailserver' }).click()
  const sure = page.locator('dialog[open]')
  await sure.getByText('Kundenberichte gehen dann nur noch als Link raus.').waitFor()
  await sure.getByRole('button', { name: 'Entfernen', exact: true }).click()
  await card.getByText('Kostenlos über Connect, ohne eigenen Mailserver.').waitFor()

  // A relay without email keeps the list and names the way that works.
  await show({ mail: none })
  await card.getByText('Connect verschickt hier noch keine E-Mails.').waitFor()
  assert.deepEqual(await cells('Codes'), ['Aus', '–'])
  await row('Codes').getByText('Neue Konten gibst du selbst frei').waitFor()
  await screens('admin-mail-old')

  await show({ view: { ...linked, reachable: false } })
  await card.getByText('Connect antwortet gerade nicht').waitFor()
  assert.equal(await card.getByRole('row').count(), 6)

  const { link } = linked
  assert.ok(link)
  await show({ mail: none, view: { ...linked, link: { ...link, state: 'paused' } } })
  await card.getByRole('alert').getByText('Connect verschickt gerade nichts').waitFor()
  assert.equal(await card.getByRole('row').count(), 0)
  await verifyLayout(page, 'Mail stopped')
  await screens('admin-mail-paused')
  await card.getByRole('button', { name: 'Verbindung prüfen' }).click()
  await page.waitForURL(site.origin + '/admin/connect')

  await show({ mail: none, view: unlinked })
  await card.getByRole('heading', { name: 'Noch verschickt niemand E-Mails' }).waitFor()
  await verifyLayout(page, 'Mail without a sender')
  await accessibility(page)
  await screens('admin-mail-none')
  await card.getByRole('button', { name: 'Connect verbinden' }).click()
  await page.waitForURL(site.origin + '/admin/connect')
  // Without the relay's key only the own server is left.
  await show({ mail: none, view: { ...unlinked, available: false } })
  await card.getByRole('button', { name: 'Einrichten' }).click()
  await page.locator('dialog.guide[open]').waitFor()

  unread = true
  await page.goto(site.origin + '/admin/providers')
  await card.getByRole('alert').getByText('Nicht abrufbar').waitFor()
  unread = false
  mail = connect
  view = linked
  await card.getByRole('button', { name: 'Neu prüfen' }).click()
  await row('Codes').getByText('Connect').waitFor()
  clean()
})
