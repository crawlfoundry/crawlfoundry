export type Review = string | number | boolean

// Start after paint. A background tab never counts as time spent reading a price.
export function waitForReview(show: (ready: boolean) => void) {
  let frame: number
  let timer: number
  function stop() {
    window.cancelAnimationFrame(frame)
    window.clearTimeout(timer)
  }
  function start() {
    stop()
    show(false)
    if (!document.hidden)
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          timer = window.setTimeout(() => show(true), 500)
        })
      })
  }
  start()
  document.addEventListener('visibilitychange', start)
  return () => {
    stop()
    document.removeEventListener('visibilitychange', start)
  }
}
