import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { publicGoogle, publicSite } from '../public-https.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('Public HTTPS stays opt-in alongside HTML and shows its original source after revocation', async () => {
  const google = publicGoogle()
  await using p = await product(google.providers, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog, click, accept, screens, visible } = p
  const { connect, approve, pulse, worker } = await publicSite(handles, site, google)
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/'
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('HTTPS einrichten')
  await dialog.getByText('approve-public-https').waitFor()
  await dialog.getByText(google.origin, { exact: true }).waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await screens('public-https-setup')
  await dialog.getByText('Schließen', { exact: true }).click()
  await connect()
  const profile = await approve()
  await click('HTTPS-Freigabe')
  await dialog.getByText(/isolierte Dienst ist/).waitFor()
  await dialog.getByText('Schließen', { exact: true }).click()
  await pulse(profile)
  await click('Website über HTTPS prüfen')
  await dialog.getByText(profile.origin, { exact: true }).waitFor()
  await dialog.getByText(profile.origin + '/', { exact: true }).waitFor()
  const start = dialog.getByRole('button', { name: 'Prüfung starten' })
  assert.ok(await start.isDisabled())
  await screens('public-https-approval')
  await dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ }).check()
  assert.ok(await start.isEnabled())
  const response = page.waitForResponse(api + 'start')
  await start.click()
  const result = await response
  assert.equal(result.status(), 202)
  const { operationId } = Accepted.parse(await result.json())
  await processAudit(
    worker,
    samples(undefined, ({ path, binding }) => {
      assert.ok(binding && 'kind' in binding && binding.kind === 'public')
      assert.equal(binding.approvalId, profile.approvalId)
      return Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html: '<title>Garten</title>',
      })
    }),
    operationId,
  )
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=history')
  await page
    .getByRole('table', { name: 'Crawl-Verlauf' })
    .getByText('Öffentliche Website über HTTPS', { exact: true })
    .waitFor()
  await switchLanguage(page, 'EN')
  await click('Audit site over HTTPS')
  assert.ok(!(await dialog.getByRole('checkbox', { name: /I own this site/ }).isChecked()))
  await accept('Revoke approval')
  const withdrawn = page.waitForResponse(api + 'revoke')
  await accept('Revoke')
  assert.equal((await withdrawn).status(), 200)
  await click('HTTPS approval')
  await visible('Approval was revoked.')
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await dialog.getByText('Close', { exact: true }).click()
  await page.reload()
  await page
    .getByRole('table', { name: 'Crawl history' })
    .getByText('Public site over HTTPS', { exact: true })
    .waitFor()
  await click('New crawl')
  // Without the approval, and for a site the crawler could reach, HTML files still go in.
  const begin = dialog.getByRole('button', { name: 'Start crawl' })
  assert.equal(await dialog.locator('input[type=file]').count(), 0)
  await dialog.getByRole('radio', { name: /Upload HTML files/ }).check()
  // The files have a step of their own.
  await accept('Next')
  const pick = async () => {
    await dialog.getByRole('combobox', { name: 'Source' }).selectOption('page')
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'start.html',
      mimeType: 'text/html',
      buffer: Buffer.from('<title>Garten</title><h1>Rosen</h1>'),
    })
    await dialog.getByText(/1 page selected/).waitFor()
  }
  await pick()
  await screens('new-crawl-files')
  // Another answer drops the files, so no crawl starts with them.
  await accept('Back')
  await dialog.getByRole('radio', { name: /Whole website/ }).check()
  await dialog.getByRole('radio', { name: /Upload HTML files/ }).check()
  await accept('Next')
  assert.ok(await begin.isDisabled())
  await pick()
  const imported = page.waitForResponse('**/imports')
  await begin.click()
  assert.equal((await imported).status(), 202)
  await dialog.waitFor({ state: 'detached' })
  assert.doesNotMatch(await page.locator('body').innerText(), /private-gsc|fixture-access/)
  p.clean()
})
