import type { Database } from '@crawlfoundry/database'
import { logEvent } from './log.ts'

// A stopping service finishes dispatched purchases and their accounting.
// An order that is still being checked must not leave.
type Service = { stop: AbortController; left: Set<Promise<void>> }
const services = new WeakMap<Database, Service>()
function serviceOf(db: Database) {
  const found = services.get(db) ?? { stop: new AbortController(), left: new Set() }
  services.set(db, found)
  return found
}

export type Purchase = {
  stop: AbortSignal
  // Call right before the purchase is recorded as sent. False means it must not leave.
  leave: () => boolean
}

export function serviceStop(db: Database): AbortSignal {
  return serviceOf(db).stop.signal
}

// Only for disposable work. A lost connection can leave shutdown waiting on a pool.
export async function waitForCleanup(work: Promise<unknown>, ms = 5000) {
  const end = Promise.withResolvers<void>()
  const timer = setTimeout(() => {
    logEvent('warn', 'service.cleanup_timeout')
    end.resolve()
  }, ms)
  try {
    await Promise.race([work, end.promise])
  } finally {
    clearTimeout(timer)
  }
}

// Ends the wait for free work, such as the account check, when the service stops.
export async function untilStop<T, R>(
  work: Promise<T>,
  stop: AbortSignal,
  released: R,
  left: () => boolean = () => false,
): Promise<T | R> {
  const ended = Promise.withResolvers<R>()
  const end = () => {
    if (!left()) ended.resolve(released)
  }
  if (stop.aborted) end()
  else stop.addEventListener('abort', end, { once: true })
  try {
    return await Promise.race([work, ended.promise])
  } finally {
    stop.removeEventListener('abort', end)
  }
}

// The service waits from leave() until run has stored the answer.
export async function purchasing<T>(db: Database, run: (purchase: Purchase) => Promise<T>) {
  const { stop, left } = serviceOf(db)
  const stored = Promise.withResolvers<void>()
  const leave = () => {
    if (stop.signal.aborted) return false
    left.add(stored.promise)
    return true
  }
  try {
    return await run({ stop: stop.signal, leave })
  } finally {
    left.delete(stored.promise)
    stored.resolve()
  }
}

export async function finishPurchases(db: Database) {
  const { stop, left } = serviceOf(db)
  stop.abort()
  await Promise.all(left)
}
