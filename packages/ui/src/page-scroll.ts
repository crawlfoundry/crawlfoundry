// What the page scrolls in: the window, or the page itself while a bar stands at its edge and
// reaches from the top of the window to its bottom (side-dock.css).
export const pageScroller = () =>
  document.querySelector(':is([data-dock="beside"], [data-dock="over"]) .page-scroll') ??
  document.documentElement
// Where the page ends while it stands at its start, from the top of the window.
export function pageEnd() {
  const page = pageScroller()
  const start = page === document.documentElement ? 0 : page.getBoundingClientRect().top
  return start + page.scrollHeight
}
