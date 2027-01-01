import type { BrowserContext, Page } from 'playwright'

// Names as people and machines really enter them: no place to break, longer than any column.
export const longPhrase =
  'donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft'.slice(0, 80)
export const longWord = 'rindfleischetikettierungsueberwachungsaufgabenuebertragungsgesetz'
export const longList = 'Liste' + 'L'.repeat(55)
export const longHost = 'gartenwelt-mit-einem-ungewoehnlich-langen-namen-fuer-eine-seite.example'
export const wideHost = 'w'.repeat(60) + '.example'

// Every answer of the server names them instead of the short ones, and every question of the page
// is translated back. So each screen shows long names without a fixture of its own.
export async function lengthen(context: BrowserContext, names: Record<string, string>) {
  await context.addInitScript((pairs: [string, string][]) => {
    const ask = window.fetch.bind(window)
    const swap = (text: string, from: 0 | 1, code = (name: string) => name) =>
      pairs.reduce((all, pair) => all.replaceAll(code(pair[from]), code(pair[1 - from]!)), text)
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.includes('/api/v1')) return ask(input, init)
      const body = typeof init?.body === 'string' ? swap(init.body, 1) : init?.body
      const answer = await ask(swap(url, 1, encodeURIComponent), { ...init, ...(body && { body }) })
      if (!answer.headers.get('content-type')?.includes('json')) return answer
      const { status, statusText, headers } = answer
      return new Response(swap(await answer.text(), 0), { status, statusText, headers })
    }
  }, Object.entries(names))
}

// What a long name breaks on the open page: text that leaves its box, text that ends in the middle
// of a word, and boxes that stand outside the screen.
export const broken = (page: Page) =>
  page.evaluate(() => {
    const found = new Set<string>()
    const label = (part: Element) =>
      part.localName +
      (part.getAttribute('class') ? '.' + part.getAttribute('class')!.trim().replace(/\s+/g, '.') : '')
    const scrolls = (part: Element | null): boolean =>
      !!part && (/auto|scroll/.test(getComputedStyle(part).overflowX) || scrolls(part.parentElement))
    const tiny = (part: Element | null): boolean =>
      !!part && (part.getBoundingClientRect().width <= 1 || tiny(part.parentElement))
    const view = document.querySelector('dialog[open]') ?? document.body
    const walk = document.createTreeWalker(view, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    while (walk.nextNode()) {
      const text = walk.currentNode
      const owner = text.parentElement
      if (!owner || !text.textContent?.trim()) continue
      if (owner.closest('svg, .sr, .skip, [inert], option, script, style, textarea, [aria-hidden=true]'))
        continue
      if (!owner.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      range.selectNodeContents(text)
      const boxes = [...range.getClientRects()].filter((box) => box.width > 0)
      if (!boxes.length) continue
      const right = Math.max(...boxes.map((box) => box.right))
      const words = text.textContent.trim().slice(0, 24)
      // One letter below the other. Words only a screen reader gets stand in a box of one pixel.
      const letters = boxes.length > 2 && boxes.every((box) => box.width < 14)
      if (letters && !tiny(owner)) found.add(`"${words}" stands in single letters in ${label(owner)}`)
      let dots = false
      for (let box: Element | null = owner; box && box !== document.body; box = box.parentElement) {
        const style = getComputedStyle(box)
        if (style.display === 'contents') continue
        const { right: edge, width } = box.getBoundingClientRect()
        // Words only a screen reader gets.
        if (width <= 1) break
        if (/auto|scroll/.test(style.overflowX)) break
        dots ||=
          style.textOverflow === 'ellipsis' &&
          style.overflowX !== 'visible' &&
          style.display !== 'inline'
        if (/hidden|clip/.test(style.overflowX)) {
          if (right > edge + 1 && !dots) found.add(`cut "${words}" in ${label(box)}`)
          break
        }
        if (style.display !== 'inline' && right > edge + 2) {
          // A wide table scrolls in its card.
          if (box.querySelector('table') && scrolls(box)) break
          found.add(`"${words}" leaves ${label(box)} by ${Math.round(right - edge)}`)
          break
        }
        if (style.position === 'fixed') break
      }
    }
    return [...found]
  })
