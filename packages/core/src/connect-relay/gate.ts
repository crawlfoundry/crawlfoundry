// Two small brakes in memory. A restart clears them, which is harmless.

// At most `each` running requests per link and `all` together. Waiting links
// take turns, so a busy customer never blocks the others.
export function gate(all: number, each: number) {
  const waiting = new Map<string, (() => void)[]>()
  const running = new Map<string, number>()
  let total = 0
  const free = (key: string) => total < all && (running.get(key) ?? 0) < each
  function take(key: string) {
    total++
    running.set(key, (running.get(key) ?? 0) + 1)
    let held = true
    return () => {
      if (!held) return
      held = false
      total--
      const left = running.get(key)! - 1
      if (left) running.set(key, left)
      else running.delete(key)
      next()
    }
  }
  function next() {
    for (const [key, queue] of waiting) {
      if (total >= all) return
      if (!free(key)) continue
      const start = queue.shift()!
      // Back to the end of the line.
      waiting.delete(key)
      if (queue.length) waiting.set(key, queue)
      start()
    }
  }
  // null when no place became free in time.
  return function enter(key: string, patience: number): Promise<(() => void) | null> {
    if (free(key) && !waiting.has(key)) return Promise.resolve(take(key))
    return new Promise((done) => {
      const queue = waiting.get(key) ?? []
      const start = () => {
        clearTimeout(timer)
        done(take(key))
      }
      const timer = setTimeout(() => {
        const at = queue.indexOf(start)
        if (at >= 0) queue.splice(at, 1)
        if (!queue.length && waiting.get(key) === queue) waiting.delete(key)
        done(null)
      }, patience)
      queue.push(start)
      waiting.set(key, queue)
    })
  }
}

// Counts per key in a fixed window. `size` keeps a flood of keys from filling the memory.
export function limiter(max: number, windowMs: number, size = 10_000) {
  let counts = new Map<string, number>()
  let until = 0
  const current = (now: number) => {
    if (now >= until) {
      counts = new Map()
      until = now + windowMs
    }
    return counts
  }
  return {
    full: (key: string, now = Date.now()) => (current(now).get(key) ?? 0) >= max,
    count(key: string, now = Date.now()) {
      const seen = current(now)
      const n = (seen.get(key) ?? 0) + 1
      if (n > 1 || seen.size < size) seen.set(key, n)
      return n <= max && (n > 1 || seen.size <= size)
    },
  }
}

// True once per value within the window. Two generations, so nothing is
// forgotten early at the edge of a window.
export function once(windowMs: number, size = 200_000) {
  let recent = new Set<string>()
  let before = new Set<string>()
  let until = 0
  return (value: string, now = Date.now()) => {
    if (now >= until || recent.size >= size) {
      before = now >= until + windowMs ? new Set() : recent
      recent = new Set()
      until = now + windowMs
    }
    if (recent.has(value) || before.has(value)) return false
    recent.add(value)
    return true
  }
}
