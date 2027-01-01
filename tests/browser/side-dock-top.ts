import type { Page } from 'playwright'

// The top bar beside the open bar: its title and what gave way to it (PageTrail).
export const topNow = (page: Page) =>
  page.evaluate(() => {
    const seen = (part: Element | null) => {
      const { width, height } = part?.getBoundingClientRect() ?? { width: 0, height: 0 }
      return width > 0 && height > 0
    }
    const bar = document.querySelector<HTMLElement>('.top')!
    const title = bar.querySelector('h1')!
    return {
      // Whether the field also takes questions, and the width its rules know (side-dock.css).
      ask: !!bar.querySelector('.top-search[data-ask]'),
      room: document.querySelector('.frame')!.clientWidth,
      title: title.innerText,
      cut: title.scrollWidth > title.clientWidth + 1,
      step: Number(bar.dataset.tight ?? 0),
      search: Math.round(bar.querySelector('.search-bar')!.getBoundingClientRect().width),
      keys: seen(bar.querySelector('kbd')),
      sample: seen(bar.querySelector('.utilities > .desktop:first-child .badge')),
      over: bar.scrollWidth - bar.clientWidth,
    }
  })

// Every page is named in full. The search gives its room first, then its keys, then the sign of
// the sample goes.
export async function topProblems(page: Page) {
  const now = await topNow(page)
  // The longer words of a field that takes questions need the room of its keys in a narrow bar.
  const keys = now.step < 2 && !(now.ask && now.room < 1200)
  const rules = {
    'the title is cut': !now.cut,
    'the top bar is too wide': now.over <= 0,
    'the keys of the search': now.keys === keys,
    'the sign of the sample': now.sample === now.step < 3,
    'the room of the search': now.step === 4 ? now.search === 36 : now.search >= 112,
  }
  return Object.entries(rules).flatMap(([name, kept]) => (kept ? [] : `${name}: ${JSON.stringify(now)}`))
}
