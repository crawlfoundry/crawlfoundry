import type { Page } from 'playwright'

// The head of the open page as it is drawn: the path with the title in the top bar, the row
// below it, and where the content starts. The numbers are pixels of the window.
export const measured = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value * 2) / 2
    const seen = (part: Element) => {
      const box = part.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && getComputedStyle(part).visibility !== 'hidden'
    }
    const place = (part: Element) => {
      const { left, right, top, bottom } = part.getBoundingClientRect()
      return { left: round(left), right: round(right), top: round(top), bottom: round(bottom) }
    }
    const main = document.querySelector('main')
    const titles = [...document.querySelectorAll('h1')].filter(seen)
    const crumbs = [...document.querySelectorAll('.trail-crumb')].filter(seen)
    // A place that gave way waits behind "…", the first word is what can be read.
    const first = [...document.querySelectorAll('.trail :is(.trail-more, .trail-crumb, h1)')].find(seen)
    const words = document.createRange()
    if (titles[0]) words.selectNodeContents(titles[0])
    const bar = [...document.querySelectorAll<HTMLElement>('main .page-bar')].find(seen)
    const head = bar?.closest('.page-head') ?? document.querySelector('main .page-head')
    // Buttons, choices and switches. What a button opens is no part of the row.
    const tools = [...(bar?.querySelectorAll('.page-actions *') ?? [])]
      .filter((part) => part.matches('.btn, .select, .segment, .run-picker'))
      .filter((part) => seen(part) && !part.closest('dialog, [popover]'))
      .filter((part) => !part.parentElement?.closest('.select, .segment, .run-picker'))
      .map((part) => {
        const face = part.matches('.select')
          ? (part.querySelector('select') ?? part)
          : part.matches('.run-picker')
            ? (part.querySelector('.run-face') ?? part)
            : part
        const { borderTopWidth, borderTopColor } = getComputedStyle(face)
        const text = [...part.childNodes]
          .filter((node) => !(node instanceof Element) || !node.matches('svg, .tip, .tool-note, .sr'))
          .map(({ textContent }) => textContent ?? '')
          .join('')
          .trim()
        return {
          ...place(face),
          name: part.getAttribute('aria-label') ?? part.textContent.trim().slice(0, 40),
          part: part.closest<HTMLElement>('.head-part')?.dataset['part'] ?? 'more',
          button: part.matches('.btn'),
          text: part.matches('.btn') && !part.matches('.icon-only, .ac-more') ? text : '',
          framed: parseFloat(borderTopWidth) > 0 && !/, 0\)$/.test(borderTopColor),
        }
      })
      .sort((a, b) => a.left - b.left)
    const after = [...(main?.querySelectorAll('*') ?? [])].find(
      (part) =>
        head &&
        head.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING &&
        !part.closest('dialog, [popover], .sr, .page-head') &&
        seen(part),
    )
    const frame = main && place(main)
    const inner = main && getComputedStyle(main)
    return {
      titles: titles.map((part) => part.textContent.trim()),
      inBar: titles.every((part) => !!part.closest('.trail')),
      // A title without room has its whole text in the hint.
      cut: !!titles[0] && !titles[0].title && titles[0].scrollWidth > titles[0].clientWidth + 1,
      crumbs: crumbs.map((part) => part.textContent.trim()),
      halfCrumbs: crumbs
        .filter((part) => place(part).right > (titles[0] ? place(titles[0]).left + 1 : 0))
        .map((part) => part.textContent.trim()),
      path: first && place(first).left,
      // The way back beside the title on a phone.
      back: [...document.querySelectorAll('.trail-back')].some(seen),
      line: titles[0] && place(titles[0]),
      row: bar && place(bar),
      tabs: !!bar?.querySelector(':scope > .tabs'),
      // What stands at the left end of the row.
      lead: [...(bar?.querySelectorAll(':scope > .tabs > *, :scope > .page-left > *') ?? [])]
        .filter(seen)
        .map((part) => place(part).left)[0],
      tools,
      start: after && round(after.getBoundingClientRect().top + scrollY),
      edge: frame &&
        inner && {
          left: frame.left + parseFloat(inner.paddingLeft),
          right: frame.right - parseFloat(inner.paddingRight),
        },
      over: Math.max(
        document.documentElement.scrollWidth - innerWidth,
        main ? main.scrollWidth - main.clientWidth : 0,
      ),
    }
  })
export type Measured = Awaited<ReturnType<typeof measured>>

// The page is there and stands still.
export const settle = async (page: Page) => {
  await page.locator('h1:visible').first().waitFor()
  for (let last = '', same = 0, turns = 0; same < 3 && turns < 100; turns++) {
    await page.waitForTimeout(80)
    const busy = await page.locator('main .loading:visible').count()
    const now = busy ? '' : JSON.stringify(await measured(page))
    same = now && now === last ? same + 1 : 0
    last = now
  }
}
