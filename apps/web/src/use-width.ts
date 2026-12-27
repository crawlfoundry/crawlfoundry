import { useLayoutEffect, useState } from 'react'

// The width of a box, so a drawing uses real pixels and its text keeps one size.
export function useWidth() {
  const [node, ref] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!node) return
    const measure = () => setWidth(node.clientWidth)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(node)
    return () => watch.disconnect()
  }, [node])
  return { ref, width }
}
