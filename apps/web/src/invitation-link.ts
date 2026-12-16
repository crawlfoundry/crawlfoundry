// Consume invitation fragments before the router, logging or query caches
// can retain a bearer credential. A page reload requires the original link.
let token = ''
let version = 0
const listeners = new Set<() => void>()
function read() {
  if (!location.hash.startsWith('#/einladung?')) return
  const values = new URLSearchParams(location.hash.split('?')[1]).getAll('invite')
  history.replaceState(null, '', location.pathname + '#/einladung')
  token = values.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(values[0] ?? '') ? (values[0] ?? '') : ''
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
