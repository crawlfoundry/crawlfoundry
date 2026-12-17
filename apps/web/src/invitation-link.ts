import { readLegacyHash } from './paths.ts'

// Consume invitation fragments before the router, logging or query caches
// can retain a bearer credential. A page reload requires the original link.
let token = ''
let version = 0
const listeners = new Set<() => void>()
// New links read /invite#<token>. Old links read #/einladung?invite=<token>.
function read() {
  const legacy = readLegacyHash(location.hash)
  const fresh = location.pathname === '/invite' && location.hash.length > 1 && !legacy
  if (!fresh && legacy?.kind !== 'invite') return
  const value = fresh ? location.hash.slice(1) : legacy?.kind === 'invite' ? legacy.token : ''
  history.replaceState(null, '', '/invite')
  token = /^[A-Za-z0-9_-]{43}$/.test(value) ? value : ''
  version++
  for (const f of listeners) f()
}
read()
window.addEventListener('popstate', read)
window.addEventListener('hashchange', read)
export const invitationLink = {
  read: () => token,
  clear: () => {
    token = ''
  },
  getVersion: () => version,
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}
