// Every window with a list or a long form, opened one after the other with more entries than fit
// on a screen (window-cases.ts). None may scroll, stand higher than its place, lie on another one
// or change its height when somebody turns a page. A new window belongs into that list.
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { verifyLayout, watchDialogs, windowFits, windowProblems } from './checks.ts'
import { withComponent } from './component-page.ts'
import { windowCases } from './window-cases.ts'

declare global {
  interface Window {
    // Puts one window on the empty page.
    showWindow: (name: string, locale: 'de' | 'en') => void
    windowNames: string[]
    // What it asked for without an answer in window-cases.ts.
    unanswered: string[]
    windowProblems: typeof windowProblems
    // An example is still pressing its way to the screen it shows.
    walking: boolean
  }
}
const sizes = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
]
// Only for people: CF_SHOTS=folder, and CF_WINDOW=name for one of them.
const { CF_SHOTS: folder, CF_WINDOW: only } = process.env

// Turns every list in view a few pages on and back. All of it runs in the page, because this is
// what takes most of the time.
async function turnPages(page: Page, name: string) {
  const problems = await page.evaluate(async () => {
    const box = document.querySelector('dialog[open]')
    if (!box) return ['no window']
    const height = () => Math.round(box.getBoundingClientRect().height)
    const pagers = () =>
      [...box.querySelectorAll('.pager')].filter((pager) =>
        pager.checkVisibility({ visibilityProperty: true }),
      )
    const problems: string[] = []
    for (let at = 0; at < pagers().length; at++) {
      const before = height()
      for (const label of ['Nächste Seite', 'Vorherige Seite'])
        for (let turns = 0; turns < 3; turns++) {
          const button = pagers()[at]?.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
          if (!button || button.disabled) break
          const place = `list ${at + 1}, ${label}: `
          const { x, y, width, height: high } = button.getBoundingClientRect()
          if (!button.contains(document.elementFromPoint(x + width / 2, y + high / 2)))
            problems.push(place + 'something covers the button')
          button.click()
          problems.push(...(await window.windowProblems()).map((problem) => place + problem))
          const now = height()
          if (Math.abs(now - before) > 1) problems.push(place + `jumps from ${before} to ${now}`)
        }
    }
    return problems
  })
  assert.deepEqual(problems, [], name)
}

// Leads through the steps up to the last one, whose button would buy or save.
async function takeSteps(page: Page, name: string) {
  const steps = page.locator('dialog[open] .source-steps').first().locator('> li')
  const next = page.locator('dialog[open] .step-form > .actions > [type=submit]')
  for (let at = 1; at < (await steps.count()); at++) {
    if (!(await next.isEnabled())) return
    await next.click()
    if ((await steps.nth(at).getAttribute('aria-current')) !== 'step') return
    await settled(page)
    await windowFits(page, `${name}, step ${at + 1}`)
    await take(page, `${name}-${at + 1}`)
    await turnPages(page, `${name}, step ${at + 1}`)
  }
}

// The switch between websites keeps its height and the line under the pointer while somebody
// folds an organization or searches, and every page says which organization it shows.
async function foldAndSearch(page: Page, name: string) {
  const height = await page.evaluate(
    () => document.querySelector('dialog[open]')?.getBoundingClientRect().height,
  )
  const look = () =>
    page.evaluate(async (height) => {
      const box = document.querySelector('dialog[open]')
      const problems = await window.windowProblems()
      const now = box?.getBoundingClientRect().height
      if (now !== height) problems.push(`jumps from ${height} to ${now}`)
      // The first line stands below the title or the organization that goes on. Hits have neither.
      const lead = box?.querySelector('.paged .site-lead')
      const goesOn = lead?.nextElementSibling?.matches('.site-option') ?? false
      if (goesOn !== !!lead?.querySelector('[aria-expanded]'))
        problems.push('a page starts without its organization')
      return problems
    }, height)
  const here = page.locator('.paged .site-option.active')
  const search = page.getByRole('searchbox')
  assert.ok(await here.isVisible(), name + ': the website on screen is not in view')
  for (const words of ['praxis', 'standort-3', 'gibt es nicht', '']) {
    await search.fill(words)
    assert.deepEqual(await look(), [], `${name}, search ${words}`)
  }
  assert.ok(await here.isVisible(), name + ': the website on screen is gone after a search')
  const folds = page.locator('.paged [aria-expanded]')
  const labels = await folds.evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? ''))
  for (const label of labels)
    for (let times = 0; times < 2; times++) {
      const fold = page.getByRole('button', { name: label, exact: true })
      const lead = await fold.evaluate((one) => !!one.closest('.site-lead'))
      const open = await fold.getAttribute('aria-expanded')
      const top = (await fold.boundingBox())?.y
      await fold.click()
      assert.deepEqual(await look(), [], `${name}, ${label}`)
      assert.notEqual(await fold.getAttribute('aria-expanded'), open, `${name}, ${label}`)
      assert.ok(await fold.evaluate((one) => one === document.activeElement), `${name}, ${label}`)
      if (!lead) assert.equal((await fold.boundingBox())?.y, top, `${name}, ${label} moves away`)
    }
  const next = page.getByRole('button', { name: 'Nächste Seite' })
  for (let turns = 0; turns < 3 && (await next.isVisible()) && (await next.isEnabled()); turns++) {
    await next.click()
    assert.deepEqual(await look(), [], `${name}, page ${turns + 2}`)
  }
}

const settled = (page: Page) =>
  page
    .locator('dialog[open]')
    .locator('.loading, [data-icon=loading]')
    .first()
    .waitFor({ state: 'detached' })

async function take(page: Page, name: string) {
  if (!folder) return
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme
    }, theme)
    await page.screenshot({ path: `${folder}/${name}-${theme}.png` })
  }
}

await test('no window scrolls, stands higher than its place or jumps', async () => {
  // The styles of the parts stand in the same order as in the app: the shared ones first.
  const web = 'apps/web/src'
  const parts = (await readdir(web)).filter((file) => file.endsWith('.css')).sort()
  const css = await build({
    stdin: {
      resolveDir: resolve(web),
      loader: 'css',
      contents: ['@crawlfoundry/ui/theme.css', ...parts.map((file) => './' + file)]
        .map((file) => `@import '${file}';`)
        .join('\n'),
    },
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  })
  const failures: string[] = []
  const check = async (size: (typeof sizes)[number], page: Page, mount: () => Promise<void>) => {
    page.setDefaultTimeout(20_000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setContent(
      '<!doctype html><html lang="de"><title>Fenster</title><body><div id="root"></div></body></html>',
    )
    await page.evaluate(watchDialogs)
    // A window that keeps resizing itself reports that here and not as a page error.
    await page.evaluate(() => window.addEventListener('error', (event) => console.error(event.message)))
    const complaints: string[] = []
    page.on('console', (line) => {
      if (line.type() === 'error') complaints.push(line.text())
    })
    page.on('pageerror', (error) => complaints.push(error.message))
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()
    await page.evaluate(`window.windowProblems = ${String(windowProblems)}`)
    await page.setViewportSize(size)
    for (const name of await page.evaluate(() => window.windowNames)) {
      if (only && !name.includes(only)) continue
      const place = `${name} ${size.width}`
      await page.evaluate((name) => window.showWindow(name, 'de'), name)
      try {
        await page.locator('dialog[open]').waitFor()
        await page.waitForFunction(() => !window.walking, undefined, { timeout: 20_000 })
        await settled(page)
        await windowFits(page, place)
        await take(page, `${name}-${size.width}`)
        await verifyLayout(page, place)
        if (name.startsWith('websiteWechseln')) await foldAndSearch(page, place)
        await turnPages(page, place)
        await takeSteps(page, `${name}-${size.width}`)
        assert.deepEqual(complaints.splice(0), [], place)
      } catch (error) {
        if (folder) {
          await page.screenshot({ path: `${folder}/${name}-${size.width}-problem.png` })
          await takeSteps(page, `${name}-${size.width}`).catch(() => undefined)
        }
        const asked = await page.evaluate(() => window.unanswered.join(', '))
        const text = error instanceof Error ? error.message : String(error)
        failures.push(
          place + ': ' + text + (asked && ' Unanswered: ' + asked) + complaints.splice(0).join(' '),
        )
      }
    }
  }
  // Both sizes at once: most of the time is waiting for the next frame.
  await Promise.all(
    sizes.map((size) => withComponent(windowCases, (page, mount) => check(size, page, mount))),
  )
  assert.deepEqual(failures, [])
})
