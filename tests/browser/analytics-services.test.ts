import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DailyState } from '@crawlfoundry/contracts/sources'
import { analyticsServices } from '../analytics-services.ts'
import { verifyLayout } from './checks.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

const names = { matomo: 'Matomo', plausible: 'Plausible', cloudflare: 'Cloudflare Web Analytics' }
const short = { matomo: 'Matomo', plausible: 'Plausible', cloudflare: 'Cloudflare' }
// What the window says about an access that a service refuses.
const fixes = {
  matomo: 'Der Nutzer braucht Leserecht für garten.example.',
  plausible: 'Der Schlüssel muss die Art Stats API haben.',
  cloudflare: 'Der Token braucht das Recht Account Analytics, Read.',
}
const labels = { views: 'Seitenaufrufe', visits: 'Besuche', visitors: 'Besucher' }

await test('visitors connect Matomo, Plausible and Cloudflare and distinguish missing metrics from zero', async () => {
  const { providers, configurations, sensitive, state } = analyticsServices()
  await using p = await product(providers)
  const { page, site, visible, click, accept, dialog } = p
  const consoleErrors: string[] = []
  await page.clock.setFixedTime(providers.now())
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error('Content policy violation', event.effectiveDirective, event.blockedURI)
    })
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  // Without a connection the tab shows its empty state, never example figures.
  const unconnected = 'Noch keine Besucherdaten'
  const metrics = page.getByRole('group', { name: 'Messwerte im Detail' })
  // The connected service is named on the connection icon of the page head.
  const connection = (name: string) =>
    page.getByRole('button', { name: new RegExp('^Verbindung · ' + name) })
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
  await visible(unconnected)

  for (const { login, target, metric } of configurations) {
    const name = names[login.provider]
    const cloud = login.provider === 'cloudflare'
    const plausible = login.provider === 'plausible'
    await click('Monitoring einrichten')
    const guide = guided(page, login.provider)
    const own = short[login.provider]
    await guide.title('Wer zählt deine Besucher?')
    await guide.window.getByRole('radio', { name }).check({ force: true })
    await guide.next()
    if (!cloud) {
      await guide.title(`Wo läuft ${own}?`)
      await guide.looks('wo')
      if (login.provider === 'matomo') await guide.field('address').fill(login.address)
      await guide.next()
    }
    await guide.title(plausible ? 'Schlüssel von Plausible einfügen' : `Token von ${own} einfügen`)
    const key = guide.field('key')
    assert.equal(await key.getAttribute('type'), 'password')
    await guide.looks('zugang')
    // What the service refuses is never taken over.
    state.fault = 'access'
    await key.fill('refused-token')
    await guide.says(`${own} lehnt den Zugang ab.`)
    await guide.says(fixes[login.provider])
    await guide.looks('abgelehnt')
    // Neither is an access that does not know this website.
    state.fault = cloud ? undefined : 'mismatch'
    if (cloud) await guide.press('Konto-ID angeben')
    await key.fill(login.token)
    if (cloud) await guide.field('account').fill(target.split('|')[0] ?? '')
    if (!cloud) {
      await guide.says('garten.example gibt es dort nicht.')
      state.fault = undefined
      if (login.provider === 'matomo') {
        // A live refresh sees the source before the connection replies and enables daily reads.
        const first = page.waitForResponse('**/sources/schedule')
        const reply = Promise.withResolvers<void>()
        await page.route(
          '**/sources/connect',
          async (route) => {
            const response = await route.fetch()
            await reply.promise
            await route.fulfill({ response })
          },
          { times: 1 },
        )
        try {
          await guide.press('Nochmal prüfen')
          const plan = DailyState.parse(await (await first).json())
          assert.equal(plan.workspaceId, site.fixture.a)
          assert.equal(plan.mode, 'off')
        } finally {
          reply.resolve()
        }
      } else await guide.press('Nochmal prüfen')
    }
    await guide.says('Die Zahlen kommen an.')
    await guide.looks('zugang-gut')
    await guide.next()
    await guide.title(`${own} ist verbunden`)
    await guide.window.getByText('Neue Zahlen kommen jeden Tag von allein.').waitFor()
    assert.doesNotMatch(await guide.window.innerHTML(), sensitive)
    await guide.looks('fertig')
    await guide.press('Zahlen ansehen')
    await dialog.waitFor({ state: 'hidden' })
    await connection(name).waitFor()
    await visible('/rosen')
    assert.equal(await page.getByText(unconnected).count(), 0)
    assert.equal(await page.getByText('Snippet anzeigen').count(), 0)
    assert.doesNotMatch((await page.locator('.mv-table,.mv-grid').allInnerTexts()).join(' '), sensitive)
    assert.equal(
      await page.getByText('Letzte Besuche', { exact: true }).count(),
      login.provider === 'matomo' ? 1 : 0,
    )
    const pageTable = page.getByRole('table', { name: 'Seiten', exact: true })
    await pageTable.getByRole('columnheader', { name: labels[metric] }).waitFor()
    const figures = await metrics.locator('.figure').allInnerTexts()
    assert.deepEqual(
      figures.map((v) => v.replace(/\s/g, '')),
      [plausible || cloud ? '3' : '4', '8', cloud ? '–' : '25%', cloud ? '–' : '1:15'],
      name,
    )
    assert.equal(await metrics.getByText('Nicht messbar', { exact: true }).count(), cloud ? 2 : 0)
    // The course starts with the visits, wherever their number stands.
    await visible('Besuche je Tag')
    const secondary = page.locator('.visitor-chart-tools button')
    assert.match(await secondary.innerText(), plausible ? /Besuche\s*4/ : /Besucher\s*Nicht messbar/)
    assert.equal(await secondary.getAttribute('aria-pressed'), String(plausible))
    if (!plausible) await secondary.click()
    else await metrics.getByRole('button', { name: /^Besucher / }).click()
    await visible('Besucher je Tag')
    const live = await page.locator('.feature-values strong').allInnerTexts()
    assert.deepEqual(
      live,
      cloud
        ? ['–', '–', '3', '8', '3']
        : plausible
          ? ['2', '3', '4', '8', '–']
          : ['2', '–', '4', '–', '–'],
      name,
    )
    await verifyLayout(page, name)
    if (cloud) {
      await metrics.getByRole('button', { name: /Absprungrate/ }).click()
      await visible('Absprungrate je Tag')
      // A value the source never measures says so in the card's empty form.
      await page
        .locator('.monitor-plot .es-card')
        .getByText('Diese Quelle misst den Wert nicht.', { exact: true })
        .waitFor()
    }
    // Daily values are the chart on the page, nothing folds open.
    assert.equal(await page.getByRole('main').locator('details').count(), 0)
    if (cloud) await page.clock.setFixedTime(providers.now() + 3_600_001)
    await page.reload()
    await connection(name).waitFor()
    await visible('/rosen')
    assert.deepEqual(await metrics.locator('.figure').allInnerTexts(), figures)
    if (cloud) {
      // Once the snapshot expires, only the 30-minute count disappears.
      assert.deepEqual(await page.locator('.mv-live .feature-values strong').allInnerTexts(), [
        '–',
        '–',
        '3',
        '8',
      ])
    }
    await page.setViewportSize({ width: 375, height: 900 })
    // Let the chart's ResizeObserver apply the new viewport before measuring.
    await page.waitForFunction(() => {
      const svg = document.querySelector<SVGSVGElement>('.daily-frame svg')
      return svg && Math.abs(svg.clientWidth - svg.viewBox.baseVal.width) < 2
    })
    await verifyLayout(page, name + ' mobile')
    await page.setViewportSize({ width: 1440, height: 940 })
    await connection(name).click()
    await accept('Verwalten')
    await guide.title(`${own} ist verbunden`)
    await guide.looks('laeuft')
    await guide.press('Trennen')
    await dialog
      .locator('.dialog-page')
      .getByRole('button', { name: 'Verbindung trennen', exact: true })
      .click()
    await visible(unconnected)
  }
  assert.deepEqual(consoleErrors, [])
  p.clean()
})
