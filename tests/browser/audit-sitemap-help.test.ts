import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publicSite } from '../public-https.ts'
import { product } from './product.ts'

async function hint(mode: 'links' | 'sitemap') {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog } = p
  const domain = 'garten.auditfixture'
  const { fileGrant } = await publicSite(handles, site, { domain, origin: 'https://' + domain })
  await fileGrant()
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await p.click('Website über HTTPS prüfen')
  await dialog.getByLabel('Seitenlimit für diese Prüfung').selectOption('25')
  const choice = dialog.getByRole('combobox', { name: 'Seiten finden über' })
  await choice.selectOption(mode)
  const text = await choice.locator('xpath=ancestor::div[1]/following-sibling::p[1]').innerText()
  p.clean()
  return text
}

await test('Sitemap-Hilfe nennt die Startseite und erlaubt mehr als zwei Kinddateien', async () => {
  const text = await hint('sitemap')
  assert.doesNotMatch(text, /bis zu (?:zwei|2)\b/i, 'Mit Limit 25 kann auch eine dritte Sitemap folgen')
  assert.match(text, /Startseite/i, 'Auch eine nicht gelistete Startseite zählt zum Seitenlimit')
})

await test('Die Linksuche beginnt auf der Startseite', async () => {
  const text = await hint('links')
  assert.match(text, /Startseite/i)
  assert.doesNotMatch(text, /bis zu (?:zwei|2)\b/i)
})
