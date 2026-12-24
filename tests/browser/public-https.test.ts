import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { verificationPath } from '@crawlfoundry/contracts/fetch'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { publicGoogle, publicSite } from '../public-https.ts'
import { product } from './product.ts'

async function checkSource({ page, site }: Awaited<ReturnType<typeof product>>) {
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=history')
  await page
    .getByRole('table', { name: 'Crawl-Verlauf' })
    .getByText('Öffentliche Website über HTTPS', { exact: true })
    .waitFor()
}

await test('Public HTTPS stays opt-in alongside HTML and shows its original source after revocation', async () => {
  const google = publicGoogle()
  await using p = await product(google.providers)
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
  await checkSource(p)
  await click('Sprache wechseln · EN')
  await click('Audit site over HTTPS')
  assert.ok(!(await dialog.getByRole('checkbox', { name: /I own this site/ }).isChecked()))
  await accept('Revoke HTTPS approval')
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
  await dialog.getByRole('combobox', { name: 'Mode', exact: true }).selectOption('upload')
  assert.ok(await dialog.locator('input[type=file]').count())
  assert.doesNotMatch(await page.locator('body').innerText(), /private-gsc|fixture-access/)
  p.clean()
})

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
  await checkSource(p)
  await click('Sprache wechseln · EN')
  await click('Audit site over HTTPS')
  await dialog.getByText(/Only a match with the current approval/).waitFor()
  assert.ok(!(await dialog.getByRole('checkbox', { name: /I own this site/ }).isChecked()))
  assert.ok(!(await page.locator('body').innerText()).includes(grant.contents.file))
  p.clean()
})
