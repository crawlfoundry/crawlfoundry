// The room of a page head. Its order is fixed: title, tabs, actions. Without room the
// period folds into its select first (PeriodPicker), then tabs fold behind "More"
// (MoreTabs), and only a row too short for that button moves the tabs below.

// What the tabs need at least: the button that holds them.
export const leastTabs = 96
export const widthOf = (part: Element | Range) => part.getBoundingClientRect().width
export const gapOf = (part: Element) => parseFloat(getComputedStyle(part).columnGap) || 0
// Every tab keeps its width in the row, also while it waits behind "More".
export const tabParts = (nav: Element) =>
  [...nav.children].filter((part) => !part.matches('.tabs-measure, .tabs-more, .tabs-menu'))
export const tabsWidth = (nav: Element) => {
  const gap = gapOf(nav)
  return tabParts(nav).reduce((sum, part) => sum + widthOf(part) + gap, -gap)
}
// What stands in the row of the actions. A control that only keeps its place (HeadRoom) has no
// box of its own, an open window of a button takes no room.
export const headParts = (row: Element): Element[] =>
  [...row.children].flatMap((child) =>
    child.matches('.head-room') ? headParts(child) : child.matches('dialog') ? [] : [child],
  )
// A small tool of the head keeps close to its neighbors with negative margins.
export const takenBy = (part: Element) => {
  const { marginLeft, marginRight } = getComputedStyle(part)
  return widthOf(part) + (parseFloat(marginLeft) || 0) + (parseFloat(marginRight) || 0)
}
// Title and lead with the gaps behind them.
export const titleWidth = (bar: Element) => {
  const text = document.createRange()
  const title = bar.querySelector(':scope > h1')
  if (title) text.selectNodeContents(title)
  const lead = bar.querySelector(':scope > .page-lead')
  const gap = gapOf(bar)
  return (lead ? takenBy(lead) + gap : 0) + (title ? widthOf(text) + gap : 0)
}
// Without the side bar the tabs always have a row of their own below the title, so they
// stand still whatever a tab or a state of the area brings into the head.
export const stacked = () => matchMedia('(max-width: 1023px)').matches

// Picks the first layout in which nothing in the head is cut. The title stays in every one.
export function fitHead(bar: HTMLElement) {
  const tabs = bar.querySelector(':scope > .tabs')
  if (stacked()) return stackHead(bar)
  for (const fit of ['full', 'wrap']) {
    bar.dataset.fit = fit
    const cut = [bar, ...bar.children].some(
      (part) => part !== tabs && part.scrollWidth > part.clientWidth + 1,
    )
    if (!cut && !(tabs && tabs.clientWidth < leastTabs)) return
  }
}

// An icon button, also one whose words are hidden for lack of room.
const iconWidth = 48
// The title shares its row with all actions, else with the icons and the main button, which is
// the last one, else with the icons alone. What finds no room there follows below the tabs.
function stackHead(bar: HTMLElement) {
  const actions = bar.querySelector(':scope > .page-actions')
  const parts = actions ? headParts(actions) : []
  // Beside the title every part has its own width.
  bar.dataset.fit = 'stack'
  for (const part of parts) part.removeAttribute('data-below')
  const gap = gapOf(bar)
  const rows = parts.map((part) => ({
    part,
    width: takenBy(part) + gap,
    icon: widthOf(part) <= iconWidth,
  }))
  // The title brings the gap in front of the first part.
  let room = bar.clientWidth + gap - titleWidth(bar)
  const taken = (some: typeof rows) => some.reduce((sum, { width }) => sum + width, 0)
  const last = parts.at(-1)
  const main = last?.matches('.btn, :has(> .btn)') ? last : undefined
  const few = rows.filter(({ icon, part }) => icon || part === main)
  const beside = [rows, few].find((some) => taken(some) <= room)
  // Icons without room leave from the left, so the last one keeps its place.
  for (const row of rows.toReversed()) {
    const fits = beside ? beside.includes(row) : row.icon && row.width <= room
    if (!beside && row.icon) room = fits ? room - row.width : 0
    row.part.toggleAttribute('data-below', !fits)
  }
}
