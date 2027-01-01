import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { launch } from './browser.ts'
import { IndexPageQuery } from '@crawlfoundry/contracts/index-monitor'
import { accessibility, stepsFit, verifyLayout } from './checks.ts'
import { indexSimulator, type Phase } from './index-simulator.ts'
import { switchLanguage } from './language.ts'

async function open(phase: Phase, start = '') {
  const handles = new AsyncDisposableStack()
  const site = handles.use(await indexSimulator(phase))
  const browser = await launch({
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  handles.defer(() => browser.close())
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    locale: 'de-DE',
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(site.origin + '/o/gartenwelt/w/gartenwelt/audit/index' + start)
  const pages = (count: number) =>
    page
      .getByRole('status')
      .getByText(`${count.toLocaleString('de')} Seiten`, { exact: true })
      .waitFor()
  const chart = (name: string) =>
    page.locator('.ix-legend').getByRole('button', { name: new RegExp('^' + name) })
  const tile = (name: string) =>
    page.locator('.ix-tiles').getByRole('button', { name: new RegExp(name) })
  const done = () => {
    assert.deepEqual(errors, [])
    assert.deepEqual(site.failures, [])
    assert.deepEqual([...site.unknown], [])
  }
  return {
    ...site,
    page,
    pages,
    chart,
    tile,
    done,
    [Symbol.asyncDispose]: () => handles.disposeAsync(),
  }
}

await test('statuses and changes filter by click, combine and stay in the address', async () => {
  await using app = await open('running')
  const { page, pages, chart, tile, total } = app
  await pages(total({}))
  // A press on the legend filters, the bar follows, a second press clears.
  await chart('Gecrawlt').click()
  await pages(total({ status: 'crawled' }))
  assert.equal(await chart('Gecrawlt').getAttribute('aria-pressed'), 'true')
  assert.match(page.url(), /status=crawled/)
  await chart('Gecrawlt').click()
  await pages(total({}))
  await page.locator('.ix-bar [data-state="noindex"]').click()
  await pages(total({ status: 'noindex' }))
  await page.goBack()
  await pages(total({}))
  // The keyboard reaches the same filters.
  await chart('Weiterleitung').focus()
  await page.keyboard.press('Enter')
  await pages(total({ status: 'redirect' }))
  await page.keyboard.press('Enter')
  await pages(total({}))
  // A change shows what the status was and since when, and combines with a status.
  await tile('Herausgefallen').click()
  await pages(total({ move: 'dropped' }))
  await page.getByRole('columnheader', { name: 'Vorher' }).waitFor()
  await page.getByRole('columnheader', { name: 'Seit', exact: true }).waitFor()
  await chart('Gecrawlt').click()
  await pages(total({ move: 'dropped', status: 'crawled' }))
  const shared = page.url()
  await page.goto(shared)
  await pages(total({ move: 'dropped', status: 'crawled' }))
  await page.getByRole('button', { name: 'Filter aufheben' }).first().click()
  await pages(total({}))
  // Typing replaces the address, sorting and paging keep the filter.
  await page.getByLabel('Seite suchen').fill('/teich/')
  await pages(total({ text: '/teich/' }))
  await page.getByRole('columnheader', { name: 'Seite' }).getByRole('button').click()
  await page.getByRole('button', { name: /Nächste/ }).click()
  await page.waitForURL(/page=2/)
  const last = app.calls.filter((call) => call.path.endsWith('/pages')).at(-1)
  const query = IndexPageQuery.parse(last?.body)
  assert.deepEqual([query.sort, query.page, query.filter.text], ['path', 2, '/teich/'])
  // The alert in the bell leads to exactly these pages.
  const unread = page.locator('.nt-bell .nt-count')
  await unread.waitFor()
  await page.locator('.nt-bell').click()
  await page.locator('.nt-item').first().click()
  await pages(total({ move: 'dropped' }))
  await unread.waitFor({ state: 'detached' })
  await verifyLayout(page, 'index')
  await accessibility(page)
  app.done()
})

await test('the first weeks say why there are no changes yet', async () => {
  await using app = await open('first')
  const { page, pages, total } = app
  await pages(total({}))
  await page.getByText('Noch keine Veränderungen').waitFor()
  assert.equal(await page.locator('.ix-tiles').count(), 0)
  await page.getByRole('combobox', { name: 'Status' }).selectOption('unchecked')
  await pages(total({ status: 'unchecked' }))
  app.done()
})

await test('starting sets up the alert, checks run at once and the export is complete', async () => {
  await using app = await open('offer')
  const { page, pages, total } = app
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Überwachung starten' }).click()
  await accessibility(page)
  await dialog.getByRole('button', { name: 'Überwachung starten' }).click()
  await pages(total({}))
  await page.getByRole('button', { name: 'Hinweis ab 1 Seite' }).waitFor()
  assert.equal(app.schedule()?.toolKind, 'index')
  assert.equal(app.schedule()?.rules[0]?.threshold?.metric, 'index_dropped')
  // Its window asks for little, so everything stands together without scrolling.
  for (const [name, alert, cancel] of [
    ['zeitplan-index', 'Hinweis ab 1 Seite', 'Abbrechen'],
    ['zeitplan-index-en', 'Alert from 1 page', 'Cancel'],
  ] as const) {
    if (name.endsWith('en')) await switchLanguage(page, 'EN')
    await page.getByRole('button', { name: alert }).click()
    await dialog.locator('.auto-numbers', { hasText: /\d/ }).waitFor()
    assert.equal(await dialog.locator('.source-steps').count(), 0)
    await stepsFit(page, name)
    await dialog.getByRole('button', { name: cancel }).click()
  }
  await switchLanguage(page, 'DE')
  // An immediate check accepts paths and addresses and answers for each one.
  await page.getByRole('button', { name: 'Sofort prüfen' }).click()
  await dialog.getByRole('textbox').fill('/a\nhttps://gartenwelt.example/b\n/a')
  await dialog.getByRole('button', { name: '2 Seiten prüfen' }).click()
  await dialog.locator('.ix-results li').nth(1).waitFor()
  assert.equal(await dialog.locator('.ix-results li').count(), 2)
  await dialog.getByRole('button', { name: 'Fertig' }).click()
  await page.getByRole('combobox', { name: 'Status' }).selectOption('unchecked')
  await pages(total({ status: 'unchecked' }))
  const download = page.waitForEvent('download', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Exportieren' }).click()
  const text = await readFile(await (await download).path(), 'utf8')
  assert.equal(text.trim().split(/\r?\n/).length, total({ status: 'unchecked' }) + 1)
  app.done()
})
