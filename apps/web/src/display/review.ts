// Only the cards that buy bring this along, so the other displays stay small. As in the app
// (packages/ui/src/review.ts) a price has to be in sight for half a second before its button
// works, and neither a double click nor a held key buys.
export function reviewed(node: HTMLButtonElement) {
  let timer = 0
  const look = () => {
    clearTimeout(timer)
    node.ariaDisabled = 'true'
    if (document.hidden) return
    requestAnimationFrame(() => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        node.ariaDisabled = 'false'
        document.removeEventListener('visibilitychange', look)
      }, 500)
    })
  }
  look()
  document.addEventListener('visibilitychange', look)
  node.addEventListener(
    'click',
    (event) => {
      if (node.ariaDisabled === 'true' || event.detail > 1) event.stopImmediatePropagation()
    },
    true,
  )
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault()
  })
}
