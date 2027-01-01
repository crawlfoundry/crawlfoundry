import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowFits } from './checks.ts'
import { answerSpending, spendingAnswers } from './funds-fixture.ts'
import { journey, setAllowance } from './journey-work.ts'

await test('owner and member see the same cents and a cancelled increase changes nothing', async () => {
  await using p = await journey()
  const { page, dialog, click, accept } = p
  await setAllowance(p, '12,50')
  const jana = page.getByRole('row', { name: /Jana Wolf/ })
  await page.reload()
  await jana.getByText('0,00 € von 12,50 €').waitFor()
  await click('Zugriff für Jana Wolf ändern')
  const amount = dialog.getByRole('textbox', { name: 'Betrag im Monat in Euro' })
  assert.equal(await amount.inputValue(), '12,50')
  await amount.fill('12,555')
  await dialog.getByText('Gib einen Betrag an, zum Beispiel 50 oder 12,50.').waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Weiter' }).isDisabled())
  await windowFits(page, 'Invalid amount')
  await amount.fill('120,50')
  await accept('Weiter')
  await windowFits(page, 'Review increase')
  await accept('Zurück')
  assert.equal(await amount.inputValue(), '120,50')
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'hidden' })

  await p.profile('editor')
  await page.reload()
  await click('Mehr anfragen')
  await dialog
    .getByText('Bisher darfst du 12,50 € im Monat ausgeben, davon sind 0,00 € verbraucht.')
    .waitFor()
  await amount.fill('12,51')
  await windowFits(page, 'One cent more')
  assert.ok(await dialog.getByRole('button', { name: 'Anfrage senden' }).isEnabled())
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'hidden' })
  p.clean()
})

await test('the filtered spending receipt and CSV keep the website and both currencies', async () => {
  await using p = await journey()
  const { page, context, site, dialog, visible } = p
  const { a, b, org } = site.fixture
  const garden = { workspaceId: a, domain: 'garten.example' }
  const bikes = { workspaceId: b, domain: 'radhaus.example' }
  const report = spendingAnswers(org, { wallet: true, supplier: true }, [
    { ago: 2, tool: 'metrics', site: garden, cents: 123, usd: '0.078125' },
    { ago: 1, tool: 'tracking', site: bikes, cents: 812, usd: '3.25' },
  ])
  await page.goto(site.origin)
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  await answerSpending(context, page, () => report)
  await page.goto(site.origin + '/#/org/guthaben?org=' + org)
  const jobs = page.locator('.fd-jobs')
  const csv = jobs.getByRole('button', { name: 'CSV exportieren' })
  const tool = jobs.getByRole('combobox', { name: 'Werkzeug' })
  const receipt = jobs.getByRole('status').filter({ hasText: /^1 · 1,23\s*€/ })
  await jobs.getByRole('combobox', { name: 'Website' }).selectOption({ label: garden.domain })
  await receipt.waitFor()
  await tool.selectOption('tracking')
  await visible('Keine passenden Aufträge')
  assert.ok(await csv.isDisabled())
  await tool.selectOption('metrics')
  await receipt.waitFor()
  await page.reload()
  await receipt.waitFor()
  await jobs.getByRole('row').filter({ hasText: garden.domain }).getByRole('button').first().click()
  await dialog.getByText(garden.domain, { exact: true }).waitFor()
  await dialog.getByText('1,23 €', { exact: true }).waitFor()
  await windowFits(page, 'Spending receipt')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  const download = page.waitForEvent('download')
  await csv.click()
  const stream = await (await download).createReadStream()
  stream.setEncoding('utf8')
  let content = ''
  for await (const chunk of stream) content += String(chunk)
  const lines = content.trim().split('\n')
  assert.equal(lines.length, 2)
  assert.match(lines[0]!, /Vom Guthaben \(EUR\).*Kosten bei Anbietern \(USD\)/)
  assert.match(lines[1]!, /garten\.example.*1\.23.*0\.078125/)
  assert.ok(!content.includes(bikes.domain))
  p.clean()
})
