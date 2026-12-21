import assert from 'node:assert/strict'
import type { SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { product } from './product.ts'

export async function checkReportEvidence(
  p: Awaited<ReturnType<typeof product>>,
  task: SearchWorkPackage,
) {
  const { page, context, site, screens } = p
  await page.goto(site.origin + '/#/berichte?site=' + task.workspaceId + '&entry=new&zeit=7')
  const main = page.getByRole('main')
  const work = main.getByRole('checkbox', { name: 'Erledigte Arbeiten' })
  await work.waitFor()
  assert.equal(await work.isChecked(), false)
  await work.check()
  const article = main.getByRole('article')
  await article.getByText('Als umgesetzt markiert', { exact: true }).waitFor()
  assert.doesNotMatch(await article.innerText(), /rosen|Klickverlust|nachgemessen|behoben/i)
  assert.equal(await article.getByRole('link').count(), 0)
  await main.getByText('Belege im Action Center öffnen', { exact: true }).click()
  const link = main.locator('.rp-choices a')
  // The link is the readable address of the task and keeps the report period.
  const href = (await link.getAttribute('href')) ?? ''
  assert.match(href, /^\/o\/[^/]+\/w\/[^/]+\/actions\/packages\/\d+\?period=7$/)
  assert.ok(!href.includes(task.packageId))
  await screens('reports-evidence')
  const opened = context.waitForEvent('page', { timeout: 9000 })
  await link.click()
  const detail = await opened
  try {
    await detail.getByText('Klickverlust prüfen', { exact: true }).first().waitFor({ timeout: 9000 })
    await detail.getByText('Nachprüfung steht aus', { exact: true }).first().waitFor({ timeout: 9000 })
    // The task opens by its number. Only the API names it by its ID.
    await detail.waitForURL(/\/actions\/packages\/\d+(\?|$)/)
    assert.ok(!detail.url().includes(task.packageId))
  } finally {
    await detail.close()
  }
  assert.ok(await work.isChecked())
}
