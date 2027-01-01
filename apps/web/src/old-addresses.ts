// Addresses from before ADR 0010, and the place where one waits until it can be translated.
// paths.ts hands both on, nothing else reads them from here.
import { defaultParseSearch } from '@tanstack/react-router'
import { routes, searchSchema, type Route, type Search } from './context.ts'
import type { Decoded } from './paths.ts'

// Old hash addresses (#/audit?site=…) stay valid for at least two releases. The
// invitation and OAuth tokens move into the fragment and never reach a path or query.
export type Legacy =
  | { kind: 'view'; route: Route; search: Search }
  | { kind: 'invite'; token: string }
  | { kind: 'consent'; request: string }
export function readLegacyHash(hash: string): Legacy | undefined {
  if (!hash.startsWith('#/')) return undefined
  const [path = '', query = ''] = hash.slice(1).split(/\?(.*)/s, 2)
  const values = new URLSearchParams(query)
  if (path === '/einladung') {
    const token = values.getAll('invite')
    return token.length === 1 && token[0]
      ? { kind: 'invite', token: token[0] }
      : { kind: 'invite', token: '' }
  }
  if (path === '/oauth/authorize') {
    const request = values.getAll('request')
    return { kind: 'consent', request: request.length === 1 && request[0] ? request[0] : '' }
  }
  if (path === '/ki/labor') {
    const { site } = searchSchema.parse(defaultParseSearch('?' + query))
    return { kind: 'view', route: '/content', search: { site, coView: 'comparisons' } }
  }
  const route = routes.find((r) => r === path)
  if (!route) return { kind: 'view', route: '/dashboard', search: {} }
  return { kind: 'view', route, search: searchSchema.parse(defaultParseSearch('?' + query)) }
}

// A translated old address waits here until the session data can place it.
let pending: (Decoded & { stay: boolean }) | undefined
let since = 0
const waiting = new Set<() => void>()
export const pendingView = {
  // `stay` keeps the open page on screen meanwhile.
  set(route: Route, search: Search, stay = false) {
    pending = { route, search, stay }
    since = Date.now()
    for (const listener of waiting) listener()
  },
  read: () => pending,
  age: () => Date.now() - since,
  // A new snapshot makes the waiting view try again.
  retry() {
    if (!pending) return
    pending = { ...pending }
    for (const listener of waiting) listener()
  },
  clear() {
    pending = undefined
    for (const listener of waiting) listener()
  },
  subscribe(listener: () => void) {
    waiting.add(listener)
    return () => {
      waiting.delete(listener)
    }
  },
}
