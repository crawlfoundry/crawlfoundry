import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { verificationPath } from '@crawlfoundry/contracts/fetch'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { publicSite } from '../public-https.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('The operator can verify the exact file and audit a site without a Google account', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog, click, accept, screens } = p
  const domain = 'garten.auditfixture'
  const { fileGrant, worker } = await publicSite(handles, site, { domain, origin: 'https://' + domain })
  const grant = await fileGrant()
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Website über HTTPS prüfen')
  await dialog.getByText(verificationPath, { exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Google|Search Console/)
  assert.ok(!(await dialog.innerText()).includes(grant.contents.file))
  assert.ok(await dialog.getByRole('button', { name: 'Prüfung starten' }).isDisabled())
  await screens('public-https-file')
  await dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ }).check()
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/start'
  const response = page.waitForResponse(api)
  await accept('Prüfung starten')
  await grant.check()
  const done = await response
  assert.equal(done.status(), 202)
  const { operationId } = Accepted.parse(await done.json())
  assert.deepEqual(grant.received, ['/robots.txt', verificationPath])
  await processAudit(worker, samples(undefined, grant.fetch), operationId)
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=history')
  await page
    .getByRole('table', { name: 'Crawl-Verlauf' })
    .getByText('Öffentliche Website über HTTPS', { exact: true })
    .waitFor()
  await switchLanguage(page, 'EN')
  await click('Audit site over HTTPS')
  await dialog.getByText(/Only a match with the current approval/).waitFor()
  assert.ok(!(await dialog.getByRole('checkbox', { name: /I own this site/ }).isChecked()))
  assert.ok(!(await page.locator('body').innerText()).includes(grant.contents.file))
  p.clean()
})
