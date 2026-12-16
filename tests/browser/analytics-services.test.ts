import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dashboardStart } from '@crawlfoundry/contracts/monitoring'
import { analyticsServices } from '../analytics-services.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

const names = { matomo: 'Matomo', plausible: 'Plausible', cloudflare: 'Cloudflare Web Analytics' }
const labels = { views: 'Seitenaufrufe', visits: 'Besuche', visitors: 'Besucher' }

await test('visitors connect Matomo, Plausible and Cloudflare and distinguish missing metrics from zero', async () => {
  const { providers, configurations, sensitive } = analyticsServices()
  const asOf = providers.now()
  const monthDays = 1 + Math.floor((asOf - dashboardStart(asOf, 30)) / 86400000)
  await using p = await product(providers)
  const { page, site, visible, click, accept, dialog } = p
  const consoleErrors: string[] = []
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error('Content policy violation', event.effectiveDirective, event.blockedURI)
    })
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  const sample = 'Beispieldaten · alpenrad.de'
  const metrics = page.getByRole('group', { name: 'Messwerte im Detail' })
  const daily = page.getByRole('table', { name: 'Tageswerte' })
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
  await visible(sample)

  for (const { login, target, metric } of configurations) {
    const name = names[login.provider]
    const cloud = login.provider === 'cloudflare'
    const plausible = login.provider === 'plausible'
    await click('Monitoring einrichten')
    await dialog.getByRole('button', { name }).click()
    await accept('Weiter')
    const key = dialog.getByLabel(plausible ? 'API-Schlüssel' : 'API-Token')
    await key.waitFor()
    assert.equal(await key.getAttribute('type'), 'password')
    if (login.provider === 'matomo') await dialog.getByLabel('Adresse der Instanz').fill(login.address)
    if (cloud) await dialog.getByLabel('Konto-ID').fill(target.split('|')[0] ?? '')
    await key.fill(login.token)
    await accept('Websites abrufen')
    const website = dialog.getByRole('combobox')
    await website.waitFor()
    assert.equal(await website.inputValue(), target)
    assert.match(await dialog.locator('option:checked').innerText(), /garten\.example/)
    await accept('Verbinden und abrufen')
    await dialog.waitFor({ state: 'hidden' })
    await visible(name)
    await visible('/rosen')
    assert.equal(await page.getByText(sample).count(), 0)
    assert.equal(await page.getByText('Snippet anzeigen').count(), 0)
    assert.doesNotMatch(
      (await page.locator('.monitor-tables,.recent-row').allInnerTexts()).join(' '),
      sensitive,
    )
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
    await metrics
      .getByRole('button', { pressed: true, name: plausible ? /^Besucher / : /^Besuche / })
      .waitFor()
    const secondary = page.locator('.visitor-chart-tools button')
    assert.match(await secondary.innerText(), plausible ? /Besuche\s*4/ : /Besucher\s*Nicht messbar/)
    await secondary.click()
    await visible(plausible ? 'Besuche je Tag' : 'Besucher je Tag')
    await metrics.getByRole('button', { name: plausible ? /^Besucher / : /^Besuche / }).click()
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
      await page
        .locator('.monitor-plot')
        .locator('.data-summary')
        .and(page.getByText('Nicht messbar', { exact: true }))
        .waitFor()
    }
    await page.locator('summary', { hasText: 'Tageswerte' }).click()
    const rows = daily.locator('tbody tr')
    assert.equal(await rows.count(), monthDays)
    assert.deepEqual(
      (await rows.first().locator('td').allInnerTexts()).slice(1),
      cloud
        ? ['–', '0', '0', '–', '–']
        : plausible
          ? ['0', '0', '0', '–', '–']
          : ['–', '–', '–', '–', '–'],
    )
    await page.reload()
    await visible(name)
    await visible('/rosen')
    assert.deepEqual(await metrics.locator('.figure').allInnerTexts(), figures)
    await page.setViewportSize({ width: 375, height: 900 })
    // Let the chart's ResizeObserver apply the new viewport before measuring.
    await page.waitForFunction(() => {
      const svg = document.querySelector<SVGSVGElement>('.daily-frame svg')
      return svg && Math.abs(svg.clientWidth - svg.viewBox.baseVal.width) < 2
    })
    await verifyLayout(page, name + ' mobile')
    await page.setViewportSize({ width: 1440, height: 940 })
    await click('Verbindung trennen')
    await accept('Verbindung trennen')
    await visible(sample)
  }
  assert.deepEqual(consoleErrors, [])
  p.clean()
})
