import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publicSite } from '../public-https.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('A priced HTTPS audit cannot use a free confirmation and the approval stays revocable', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog, click, accept } = p
  const domain = 'garten.auditfixture'
  const { pg, fileGrant } = await publicSite(handles, site, { domain, origin: 'https://' + domain })
  const grant = await fileGrant()
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/'
  await pg.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [site.fixture.org])
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Website über HTTPS prüfen')
  await dialog.getByText('Kostenfrei', { exact: true }).waitFor()
  await dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ }).check()
  const started = page.waitForResponse(api + 'start')
  await accept('Prüfung starten')
  // Activate the price while the isolated gateway is still waiting for the proof.
  await pg.query('UPDATE billing.compute_price SET active=true WHERE version=1')
  await grant.check()
  assert.equal((await started).status(), 409)
  await dialog.getByText(/Der Crawl-Preis hat sich geändert/).waitFor()
  await dialog.getByText(/0,01\s€ je 1\.000 Seiten/).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Kostenfrei|kostenlos|Prüfung starten/)
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await dialog.getByText('Schließen', { exact: true }).click()
  await page.reload()
  await switchLanguage(page, 'EN')
  await click('HTTPS approval')
  await dialog.getByText(/The crawl price has changed/).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /\bfree\b|Start audit/i)
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await accept('Revoke approval')
  const withdrawn = page.waitForResponse(api + 'revoke')
  await accept('Revoke')
  assert.equal((await withdrawn).status(), 200)
  assert.equal(
    (
      await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id=$1', [
        grant.profile.approvalId,
      ])
    ).rowCount,
    0,
  )
  p.clean()
})
