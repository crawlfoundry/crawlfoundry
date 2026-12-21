import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { verifyLayout } from './checks.ts'

await test('an open dialog is the view for the primary action count', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const primary = '<button class="btn primary">Go</button>'
    const view = (page: string, dialog: string) =>
      '<main>' + page + '</main><dialog id="d">' + dialog + '</dialog>'
    // The page behind a modal keeps its own primary action.
    await page.setContent(view(primary, primary))
    await page.evaluate(() => document.querySelector<HTMLDialogElement>('#d')?.showModal())
    await verifyLayout(page, 'page and dialog')
    // Two primary actions inside the dialog still count.
    await page.setContent(view('', primary + primary))
    await page.evaluate(() => document.querySelector<HTMLDialogElement>('#d')?.showModal())
    await assert.rejects(verifyLayout(page, 'dialog'), /dialog has multiple primary actions/)
    // Without an open dialog the whole page is the view.
    await page.setContent(view(primary + primary, ''))
    await assert.rejects(verifyLayout(page, 'page'), /page has multiple primary actions/)
  } finally {
    await browser.close()
  }
})
