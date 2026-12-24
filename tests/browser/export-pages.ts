// Checks and pictures shared by the browser tests of the export.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import type { Page } from 'playwright'
import { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

export const shots = '.agent-work/staging/export-design/product/'

// Every page must hold its content, no word may break and no text may be cut.
export const inspect = (page: Page) =>
  page.evaluate(() => {
    const pages = [...document.querySelectorAll<HTMLElement>('body > .ex-doc .ex-page')]
    return pages.map((sheet, index) => {
      const foot = sheet.querySelector('.ex-foot')?.getBoundingClientRect().top ?? 0
      const last = [...sheet.querySelectorAll('*')]
        .filter((el) => !el.closest('.ex-foot') && el.closest('aside, .ex-cover') === null)
        .reduce((most, el) => Math.max(most, el.getBoundingClientRect().bottom), 0)
      const cut = [...sheet.querySelectorAll<HTMLElement>('td, th, h1, h2, h3, p, .ex-bars span')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
        .map((el) => el.textContent)
      const heads = [...sheet.querySelectorAll('th, dd, .ex-figures strong, .ex2-big strong')].filter(
        (th) => {
          const range = document.createRange()
          const text = th.firstChild
          if (!text || text.nodeType !== Node.TEXT_NODE) return false
          range.selectNodeContents(text)
          return range.getClientRects().length > 1
        },
      )
      return {
        index,
        height: Math.round(sheet.getBoundingClientRect().height),
        over:
          sheet.classList.contains('ex-one') || sheet.classList.contains('ex-cover')
            ? sheet.scrollHeight - sheet.clientHeight
            : Math.max(0, Math.round(last - foot)),
        cut,
        broken: heads.map((th) => th.textContent),
      }
    })
  })

export async function shoot(page: Page, name: string, widths: number[]) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      if (pictures) await page.screenshot({ path: shots + name + '-' + theme + '-' + width + '.png' })
      await verifyLayout(page, name + ' ' + theme + ' ' + width)
      const cut = await page.locator('dialog[open]').evaluate((box) => box.scrollWidth - box.clientWidth)
      assert.ok(cut <= 1, name + ' ' + theme + ' ' + width + ' overflows by ' + cut)
    }
    await accessibility(page)
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.setViewportSize({ width: 1440, height: 940 })
}

// Drives the export dialog and keeps every check it asks the server for.
export function tools(page: Page) {
  const main = page.getByRole('main')
  const dialog = page.locator('dialog[open]')
  const checks: MarketExport[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/domain-profile/export'))
      checks.push(MarketExport.parse(request.postDataJSON()))
  })
  const button = (name: string | RegExp) => dialog.getByRole('button', { name, exact: true })
  // The keyword window covers the page and has its own button.
  const start = async () => {
    const place = (await dialog.count()) ? dialog.locator('.kw-tools') : main
    await place.getByRole('button', { name: 'Exportieren', exact: true }).click()
    await dialog.locator('.choice-card').first().waitFor()
  }
  const card = (name: string) => dialog.locator('.choice-card').filter({ hasText: name }).click()
  const closed = () => dialog.waitFor({ state: 'hidden' })
  // `after` waits for what stands there once the export is done.
  async function csv(after = closed) {
    await card('Daten')
    await button('CSV').click()
    const [file] = await Promise.all([page.waitForEvent('download'), button('CSV laden').click()])
    await after()
    const text = await readFile(await file.path(), 'utf8')
    return {
      name: file.suggestedFilename(),
      lines: text
        .replace(/^\ufeff/, '')
        .trim()
        .split(/\r?\n/),
    }
  }
  // Prints one document and checks every sheet of it.
  async function print(kind: string, file: string, after = closed) {
    await start()
    await card(kind)
    await button('PDF erstellen').click()
    await page.locator('html[data-printed]').waitFor()
    const title = await page.title()
    const text = await page.locator('body > .ex-doc').innerText()
    await page.emulateMedia({ media: 'print' })
    const sheets = await inspect(page)
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
    await writeFile(shots + file + '.pdf', pdf)
    assert.deepEqual(
      sheets.filter((s) => s.height !== 1122 || s.over || s.cut.length || s.broken.length),
      [],
      file,
    )
    assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, sheets.length, file)
    await page.emulateMedia({ media: null })
    await page.evaluate(() => {
      delete document.documentElement.dataset.printed
      window.dispatchEvent(new Event('afterprint'))
    })
    await after()
    return { title, text, sheets: sheets.length }
  }
  return { main, dialog, checks, button, start, csv, print }
}
export const catchPrint = () => {
  window.print = () => {
    document.documentElement.dataset.printed = document.title
  }
}
