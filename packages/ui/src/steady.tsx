import { useLayoutEffect, useRef, type ReactNode } from 'react'

// Keeps the height of the tallest content shown so far, so a filter or another page moves
// nothing around it. Other content (id) or another width starts over.
export function Steady({ id, children }: { id: string; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const [frame, content] = [outer.current, inner.current]
    if (!frame || !content) return
    let [width, tallest] = [0, 0]
    const measure = () => {
      if (content.offsetWidth !== width) [width, tallest] = [content.offsetWidth, 0]
      if (content.offsetHeight <= tallest) return
      tallest = content.offsetHeight
      frame.style.minHeight = tallest + 'px'
    }
    frame.style.minHeight = ''
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [id])
  return (
    <div ref={outer}>
      <div ref={inner}>{children}</div>
    </div>
  )
}
