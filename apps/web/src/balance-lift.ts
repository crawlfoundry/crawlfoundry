import { useEffect, useState, useSyncExternalStore } from 'react'

// After a confirmed top-up the header counts from the balance before it to the one of today.
// Both figures come from the server. While the window shows the result, the header behind it
// keeps the earlier figure, so the rise happens where somebody can see it.
type Lift = { org: string; from: number; held: boolean }
let lift: Lift | undefined
let forget: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: Lift | undefined) {
  clearTimeout(forget)
  lift = next
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const read = () => lift

export function holdBalance(org: string, from: number) {
  set({ org, from, held: true })
  return () => {
    set({ org, from, held: false })
    // A header without this balance never counts, and a later one must not start with it.
    forget = setTimeout(() => set(undefined), 10_000)
  }
}

const settle = 250
const duration = 1400
export function useLiftedBalance(org: string, cents: number | undefined) {
  const current = useSyncExternalStore(subscribe, read)
  const [shown, show] = useState<number>()
  const mine = current?.org === org && cents !== undefined && cents > current.from ? current : undefined
  useEffect(() => {
    if (!mine || mine.held || cents === undefined) return undefined
    let frame = 0
    const begin = performance.now() + settle
    const end = () => {
      show(undefined)
      set(undefined)
    }
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    const tick = (now: number) => {
      const part = Math.min(1, Math.max(0, (now - begin) / duration))
      if (calm || part === 1) return end()
      show(Math.round(mine.from + (cents - mine.from) * (1 - (1 - part) ** 3)))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [mine, cents])
  return mine && { cents: mine.held ? mine.from : (shown ?? mine.from), rising: !mine.held }
}
