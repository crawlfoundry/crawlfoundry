// A mailed link carries its key behind the # so that no log sees it. The key is
// taken out of the address before the router or a cache can keep it. A page reload
// requires the original link.
export function linkToken(path: string) {
  let token = ''
  let version = 0
  const listeners = new Set<() => void>()
  const read = () => {
    if (location.pathname !== path || location.hash.length < 2) return
    const value = location.hash.slice(1)
    history.replaceState(null, '', path)
    token = /^[A-Za-z0-9_-]{43}$/.test(value) ? value : ''
    version++
    for (const listener of listeners) listener()
  }
  read()
  window.addEventListener('popstate', read)
  window.addEventListener('hashchange', read)
  return {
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
}
export const resetLink = linkToken('/reset')
export const emailLink = linkToken('/email')
