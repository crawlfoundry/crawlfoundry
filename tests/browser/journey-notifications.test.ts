import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowFits } from './checks.ts'
import { journey, popoverFits, setAllowance } from './journey-work.ts'

await test('a failed inbox is not empty and the recovered request leads to the right team', async () => {
  await using p = await journey()
  const { page, site, click, accept, dialog, visible } = p
  await setAllowance(p, '10')
  await p.profile('editor')
  await page.reload()
  await click('Mehr anfragen')
  await dialog.getByRole('textbox', { name: 'Betrag im Monat in Euro' }).fill('26,40')
  await dialog.getByRole('textbox', { name: 'Begründung (optional)' }).fill('Frühlingskampagne')
  await windowFits(page, 'Request')
  await accept('Anfrage senden')
  await dialog.getByText('Anfrage an Robin Keller gesendet.').waitFor()
  await windowFits(page, 'Sent')
  await accept('Verstanden')
  await dialog.waitFor({ state: 'hidden' })

  await p.profile('owner')
  const notices = '**/api/v1/access-requests/notices'
  // A proxy returns a page instead of the inbox, even on retry.
  await page.route(notices, async (route) => {
    await route.fulfill({
      response: await route.fetch(),
      contentType: 'text/html',
      body: '<html></html>',
    })
  })
  await page.goto(site.origin)
  await click('Meldungen')
  const bell = page.getByRole('dialog', { name: 'Meldungen' })
  await bell
    .getByRole('alert')
    .filter({ hasText: 'Der Server hat keine gültige Antwort gesendet.' })
    .waitFor()
  assert.equal(await bell.getByText('Keine Meldungen').count(), 0)
  await popoverFits(bell)
  await page.unroute(notices)
  await page.reload()
  await click('1 ungelesene Meldung')
  const request = bell.getByRole('link', { name: /Jana Wolf möchte bis zu 26,40 € im Monat ausgeben/ })
  await request.getByText(/Frühlingskampagne/).waitFor()
  await popoverFits(bell)
  await request.click()
  await visible('möchte bis zu 26,40 € im Monat ausgeben')
  await page.getByRole('button', { name: 'Meldungen', exact: true }).waitFor()
  await click('Anfrage von Jana Wolf ablehnen')
  await dialog.getByRole('textbox').fill('Erst im April')
  await windowFits(page, 'Decline')
  await accept('Ablehnen')
  await visible('Anfrage abgelehnt.')
  await p.profile('editor')
  await page.goto(site.origin)
  await click('1 ungelesene Meldung')
  const answer = bell.getByRole('link', { name: /Robin Keller hat deine Anfrage abgelehnt/ })
  await answer.getByText(/Erst im April/).waitFor()
  await popoverFits(bell)
  await answer.click()
  await page.getByRole('button', { name: 'Meldungen', exact: true }).waitFor()
  await page.reload()
  await click('Meldungen')
  await answer.waitFor()
  assert.doesNotMatch(await answer.innerText(), /Ungelesen/)
  await popoverFits(bell)
  p.clean()
})
