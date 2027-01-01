// The room of a page head. Its one row holds what changes the view on the left (tabs, else a
// filter or the period) and the tools on the right. Without room the period folds into its
// select first (PeriodPicker), then tabs fold behind "More" (MoreTabs), then icons move behind
// "…" from the last to the first, and at the very end the main button gives up its words.
// Without the side bar the tabs have a row of their own above the tools.

// What the tabs need at least: the button that holds them.
const leastTabs = 96
export const widthOf = (part: Element | Range) => part.getBoundingClientRect().width
export const gapOf = (part: Element) => parseFloat(getComputedStyle(part).columnGap) || 0
// Every tab keeps its width in the row, also while it waits behind "More".
export const tabParts = (nav: Element) =>
  [...nav.children].filter((part) => !part.matches('.tabs-measure, .tabs-more, .tabs-menu'))
export const tabsWidth = (nav: Element) => {
  const gap = gapOf(nav)
  return tabParts(nav).reduce((sum, part) => sum + widthOf(part) + gap, -gap)
}
// What stands in the row. Groups and controls that only keep their place (HeadRoom) have no box
// of their own. A window, a menu and an announcement take no room.
const headParts = (row: Element): Element[] =>
  [...row.children].flatMap((child) =>
    child.matches('.head-part, .head-room')
      ? getComputedStyle(child).display === 'none'
        ? []
        : headParts(child)
      : child.matches('dialog, [popover], .sr, .page-more')
        ? []
        : [child],
  )
export const takenBy = (part: Element) => {
  const { marginLeft, marginRight } = getComputedStyle(part)
  return widthOf(part) + (parseFloat(marginLeft) || 0) + (parseFloat(marginRight) || 0)
}
// Without the side bar the tabs always have a row of their own, so they stand still whatever a
// tab or a state of the area brings into the head.
export const stacked = () => matchMedia('(max-width: 1023px)').matches

const leftOf = (bar: Element) => bar.querySelector(':scope > .page-left')
const toolsOf = (bar: Element) => bar.querySelector<HTMLElement>(':scope > .page-actions')
// The parts of a group with the room they want, also those that wait behind "…".
function wanted(group: HTMLElement | Element | null) {
  if (!group) return []
  group.toggleAttribute('data-whole', true)
  const parts = headParts(group).map((part) => ({ part, width: takenBy(part) }))
  group.toggleAttribute('data-whole', false)
  return parts
}
const sumOf = (parts: { width: number }[], gap: number) =>
  parts.length ? parts.reduce((sum, { width }) => sum + width + gap, -gap) : 0

// Everything of the row but the tabs, without the one control that asks. The answer must not
// depend on the form that control has right now, or it would change its form without end.
export function rowWidth(bar: Element, own: Element) {
  const groups = [leftOf(bar), toolsOf(bar)].flatMap((group) => {
    const parts = wanted(group).map(({ part, width }) => ({
      width: part === own ? 0 : part.contains(own) ? width - widthOf(own) : width,
    }))
    return group && parts.length ? [sumOf(parts, gapOf(group))] : []
  })
  return groups.reduce((sum, width) => sum + width, gapOf(bar) * Math.max(0, groups.length - 1))
}

// Hides what finds no room. Nothing in the head is cut and no row grows.
export function fitHead(bar: HTMLElement) {
  if (!bar.clientWidth) return
  bar.dataset.fit = stacked() ? 'stack' : 'row'
  const row = toolsOf(bar)
  // While the hidden ones are open they are no part of the row.
  if (!row || row.dataset.open === 'true') return
  const gap = gapOf(row)
  let shown = wanted(row)
  const tabs = bar.querySelector(':scope > .tabs')
  const left = leftOf(bar)
  const view = left ? sumOf(wanted(left), gapOf(left)) : 0
  const beside = view && view + gapOf(bar)
  // On a phone the tools take a row of their own when the filter leaves too little.
  const own = stacked() && sumOf(shown, gap) > bar.clientWidth - beside
  const room =
    bar.clientWidth +
    1 -
    (own ? 0 : beside) -
    (tabs && !stacked() ? Math.min(leastTabs, tabsWidth(tabs)) + gapOf(bar) : 0)
  // A place that is only kept free goes first, then the last icon.
  const kept = ({ part }: { part: Element }) => !!part.closest('.head-room[data-on="false"]')
  const tools = shown.filter(({ part }) => part.closest('[data-part="tools"]'))
  const leaving = [...tools.filter(kept), ...tools.filter((tool) => !kept(tool)).reverse()]
  const over = new Set<Element>()
  let places = 0
  // The button "…" is as wide as every icon.
  const icon = parseFloat(getComputedStyle(row).getPropertyValue('--control-height')) + gap
  const more = () => (places ? icon : 0)
  while (leaving.length && sumOf(shown, gap) + more() > room) {
    const last = leaving.shift()
    if (!last) break
    over.add(last.part)
    if (!kept(last) && last.part instanceof HTMLElement)
      last.part.style.setProperty('--at', String(places++))
    shown = shown.filter((entry) => entry !== last)
  }
  for (const { part } of tools) part.toggleAttribute('data-over', over.has(part))
  row.toggleAttribute('data-more', places > 0)
  row.style.setProperty('--places', String(places))
  row.toggleAttribute('data-dense', sumOf(shown, gap) + more() > room)
}
