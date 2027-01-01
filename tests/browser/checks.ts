import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { BrowserContext, Page } from 'playwright'

// Include the customer's tabs, without recording addresses or message contents.
// The browser also reports an ordinary refusal, such as a price without a supplier.
export const refusal = (text: string) => /the server responded with a status of 4(04|09)\b/.test(text)

export function watchJourney(context: BrowserContext) {
  const problems: string[] = []
  context.on('console', (message) => {
    if (message.type() === 'error' && !refusal(message.text()))
      problems.push(message.text().slice(0, 300) + ' ' + message.location().url)
  })
  context.on('weberror', (error) => problems.push('page error: ' + error.error().message.slice(0, 300)))
  context.on('response', (response) => {
    if (response.status() >= 500)
      problems.push('HTTP ' + response.status() + ' ' + new URL(response.url()).pathname)
  })
  return () => assert.deepEqual(problems, [])
}

// Install before the app in every context. Detect even two opens in the same task.
export function watchDialogs() {
  const check = () => {
    const count = document.querySelectorAll('dialog[open]').length
    if (count > 1) console.error('Overlapping dialogs: ' + count)
  }
  for (const method of ['showModal', 'show'] as const) {
    const open: (this: HTMLDialogElement) => void = Reflect.get(HTMLDialogElement.prototype, method)
    HTMLDialogElement.prototype[method] = function (this: HTMLDialogElement) {
      open.call(this)
      check()
    }
  }
  // Also cover declarative dialogs and changes to the open attribute.
  new MutationObserver((changes) => {
    if (
      changes.some(
        (change) =>
          change.target instanceof HTMLDialogElement ||
          [...change.addedNodes].some(
            (node) =>
              node instanceof Element && (node.matches('dialog') || node.querySelector('dialog')),
          ),
      )
    )
      check()
  }).observe(document, { subtree: true, childList: true, attributeFilter: ['open'] })
}

export async function verifyLayout(page: Page, name: string) {
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready
    // Measure what is painted: a resize reaches ResizeObserver layouts (the page head's
    // fit) only in the next rendering step, before anything is shown.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const root = document.documentElement
    // One primary action per view. An open modal is the view, the page behind it is inert.
    const windows = document.querySelectorAll('dialog[open]')
    const view = windows[0] ?? document
    const actions = [...view.querySelectorAll<HTMLElement>('.btn.primary')]
      .filter((button) => !button.closest('[inert]'))
      .map((button) => button.innerText)
    const mobile = document.querySelector('.bottom')
    const bounds = mobile?.getBoundingClientRect()
    // The closing buttons of a window stand in one row. A phone may need two.
    const closing =
      innerWidth < 720 || view === document ? [] : [...view.querySelectorAll('.actions.end')]
    const rows = closing.map((group) => {
      const middles = [...group.children]
        .map((child) => child.getBoundingClientRect())
        .filter((box) => box.height)
        .map((box) => box.top + box.height / 2)
      return middles.length ? Math.max(...middles) - Math.min(...middles) : 0
    })
    // A column without room for its words breaks them into single letters.
    // A head that only a screen reader gets is one pixel wide.
    const painted = (cell: Element) =>
      [cell.parentElement, cell.closest('thead')].every((part) => !part || part.clientWidth > 1)
    const letters = [...view.querySelectorAll<HTMLElement>('td, th')]
      .filter((cell) => {
        const text = cell.innerText.trim()
        const style = getComputedStyle(cell)
        const room = cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        return (
          /\p{L}{4}/u.test(text.replace(/\n/g, '')) && cell.clientWidth > 0 && room < 12 && painted(cell)
        )
      })
      .map((cell) => cell.innerText.replace(/\s+/g, ' ').slice(0, 40))
    // A long name must neither widen a window nor push its cross out of sight.
    const frame = windows[0]
    const edge = frame?.getBoundingClientRect()
    const crosses = [...(frame?.querySelectorAll('.dialog-heading > .btn:last-child') ?? [])]
      .filter((cross) => !cross.closest('[inert]'))
      .map((cross) => cross.getBoundingClientRect())
      .filter((box) => box.width)
    return {
      windows: windows.length,
      letters,
      overflow: Math.max(root.scrollWidth, document.body.scrollWidth) - root.clientWidth,
      sideways: frame ? frame.scrollWidth - frame.clientWidth : 0,
      hidden: crosses.filter(
        (box) =>
          !edge ||
          box.left < Math.max(edge.left, 0) - 1 ||
          box.right > Math.min(edge.right, innerWidth) + 1 ||
          box.top < Math.max(edge.top, 0) - 1 ||
          box.bottom > Math.min(edge.bottom, innerHeight) + 1,
      ).length,
      actions,
      broken: Math.max(0, ...rows),
      bottom: bounds?.height ? Math.abs(bounds.bottom - window.innerHeight) : 0,
    }
  })
  assert.ok(metrics.windows <= 1, name + ' has overlapping dialogs')
  if (metrics.overflow > 1 || metrics.sideways > 1) {
    console.error(
      'Overflow',
      await page.evaluate(() =>
        [...document.querySelectorAll('body *')]
          .map((e) => [
            e.tagName,
            e.className,
            e.getBoundingClientRect().right,
            e.scrollWidth,
            e.clientWidth,
          ])
          .filter((a) => Number(a[2]) > innerWidth + 2 || Number(a[3]) - Number(a[4]) > 1)
          .slice(0, 12),
      ),
    )
  }
  assert.ok(metrics.overflow <= 1, name + ' overflows by ' + metrics.overflow)
  assert.equal(metrics.hidden, 0, name + ' has its closing button outside the window')
  assert.ok(metrics.sideways <= 1, name + ' has a window that scrolls sideways by ' + metrics.sideways)
  assert.ok(
    metrics.actions.length <= 1,
    name + ' has multiple primary actions: ' + metrics.actions.join(', '),
  )
  assert.deepEqual(metrics.letters, [], name + ' has a table column without room for its words')
  assert.ok(metrics.broken < 12, name + ' breaks the closing buttons of its window into rows')
  assert.ok(metrics.bottom <= 1, name + ' bottom navigation is off-screen')
}

// Measure before any interaction can scroll a column into view.
export async function verifyColumn(page: Page, frame: string, column: string) {
  const fits = await page.locator(frame).evaluate((panel, name) => {
    const box = panel.getBoundingClientRect()
    const right = Math.min(box.left + panel.clientWidth, document.documentElement.clientWidth)
    return (
      panel.scrollLeft === 0 &&
      ['thead th', 'tbody td'].every((tag) => {
        const cell = panel.querySelector(tag + name)
        if (!cell) return false
        const bounds = cell.getBoundingClientRect()
        return (
          bounds.width > 0 &&
          bounds.height > 0 &&
          bounds.left >= Math.max(0, box.left) - 1 &&
          bounds.right <= right + 1 &&
          cell.scrollWidth <= cell.clientWidth + 1
        )
      })
    )
  }, column)
  assert.ok(fits, column + ' outside ' + frame + ' at ' + page.viewportSize()?.width)
}

// The builder of @axe-core/playwright loads the 0.6 MB checker again for every check and
// opens a second page to collect the result. The checker itself runs in the page.
let checker: Promise<string> | undefined
function axe() {
  const builder = createRequire(import.meta.url).resolve('@axe-core/playwright')
  checker ??= readFile(createRequire(builder).resolve('axe-core/axe.min.js'), 'utf8')
  return checker
}
declare global {
  interface Window {
    axe?: {
      run(
        within: string | Document,
        options: { runOnly: string[]; resultTypes: string[] },
      ): Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }>
    }
  }
}

// Checks the whole page, or one part of it when the rest was already checked.
// page: also a frame inside a page.
export async function accessibility(page: Pick<Page, 'evaluate'>, within?: string) {
  if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(await axe())
  const violations = await page.evaluate(async (within) => {
    // Colors are only final once transitions have ended. Endless marks never do.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (item) =>
            item.playState === 'running' && item.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((item) => item.finished),
    )
    if (!window.axe) throw new Error('The accessibility checker is missing')
    const result = await window.axe.run(within ?? document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      resultTypes: ['violations'],
    })
    return result.violations.map((v) => ({
      id: v.id,
      targets: v.nodes.slice(0, 4).map((n) => n.target),
    }))
  }, within)
  assert.deepEqual(violations, [])
}

// The sizes every window has to fit into.
export const windowSizes = [
  [1440, 900],
  [1280, 720],
  [390, 844],
] as const
// A window never scrolls, neither as a whole nor a part of it, and lies within the screen.
export async function windowFits(page: Page, name: string) {
  assert.deepEqual(await page.evaluate(windowProblems), [], name)
}

// Runs in the page and uses nothing from outside itself.
export async function windowProblems() {
  // Its lists give way in the frame after something came in or the screen changed (useFit).
  const frame = () => new Promise((done) => requestAnimationFrame(done))
  await frame()
  await frame()
  await new Promise((done) => setTimeout(done))
  let problems = look()
  // A busy machine takes some frames more. A window that does not fit stays that way.
  for (let left = 10; problems.length && left > 0; left--) {
    await frame()
    problems = look()
  }
  return problems

  function look() {
    const windows = document.querySelectorAll('dialog[open]')
    if (windows.length > 1) return ['overlapping dialogs']
    const box = windows[0]
    if (!box) return ['no window']
    const { top, bottom, left, right } = box.getBoundingClientRect()
    const outside = top < 0 || left < 0 || bottom > innerHeight + 1 || right > innerWidth + 1
    const scrolling = [box, ...box.querySelectorAll('*')].filter((part) => {
      const { overflowY, overflowX } = getComputedStyle(part)
      const free = (overflow: string) => overflow === 'auto' || overflow === 'scroll'
      return (
        part.localName !== 'textarea' &&
        ((free(overflowY) && part.scrollHeight > part.clientHeight + 1) ||
          (free(overflowX) && part.scrollWidth > part.clientWidth + 1) ||
          (part === box && part.scrollHeight > part.clientHeight + 1))
      )
    })
    // Content that leaves a box of fixed height covers what stands below it.
    const spilling = [...box.querySelectorAll<HTMLElement>('*')].filter((part) => {
      const { overflowY, maxHeight, display } = getComputedStyle(part)
      return (
        part instanceof HTMLElement &&
        !['none', '100%'].includes(maxHeight) &&
        !display.startsWith('inline') &&
        overflowY === 'visible' &&
        part.scrollHeight > part.clientHeight + 4
      )
    })
    // A box that hides what does not fit must not cut a button.
    const cut = [...box.querySelectorAll('button')].filter((button) => {
      if (!button.checkVisibility({ visibilityProperty: true })) return false
      const { bottom } = button.getBoundingClientRect()
      for (let part = button.parentElement; part && part !== box; part = part.parentElement)
        if (
          getComputedStyle(part).overflowY === 'hidden' &&
          bottom > part.getBoundingClientRect().bottom + 1
        )
          return true
      return false
    })
    return [
      ...(outside ? ['leaves the screen'] : []),
      ...cut.map((button) => `${button.ariaLabel ?? button.innerText} is cut off`),
      ...spilling.map((part) => `${part.localName}.${part.className} spills over what follows`),
      ...scrolling.map(
        (part) =>
          `${part.localName}.${part.className} scrolls by ${part.scrollHeight - part.clientHeight}/${part.scrollWidth - part.clientWidth}`,
      ),
    ]
  }
}

// The open window in every size. Pictures are for people and taken only on request.
export async function windowEverywhere(page: Page, name: string) {
  const before = page.viewportSize() ?? { width: 1440, height: 940 }
  for (const [width, height] of windowSizes) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, name + ' ' + width)
    await windowFits(page, name + ' ' + width)
    if (!process.env.CF_SHOTS) continue
    for (const theme of ['dunkel', 'hell']) {
      await page.evaluate((dark) => {
        document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      }, theme === 'dunkel')
      await page.screenshot({
        path: `.agent-work/staging/browser/fenster-${name}-${width}-${theme}.png`,
        animations: 'disabled',
      })
    }
  }
  await page.setViewportSize(before)
}

// Goes through a window step by step and ends on its last one.
export async function stepsFit(page: Page, name: string) {
  const form = page.locator('dialog[open] .step-form')
  const steps = form.locator('.step-stage > section')
  const count = await steps.count()
  for (let at = 1; at <= count; at++) {
    await steps
      .nth(at - 1)
      .and(page.locator(':not([inert])'))
      .waitFor()
    await windowEverywhere(page, count > 1 ? `${name}-${at}` : name)
    if (at < count) await form.locator('.actions [type=submit]').click()
  }
}
