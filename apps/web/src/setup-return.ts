import type { Search } from './context.ts'

// Crawl Foundry and GitHub lead back to a page of the operator. Whoever left for them during the
// setup goes on there.
const key = 'cf.setup.return'
const patience = 30 * 60 * 1000
const places = {
  connect: { s: 'sources' },
  github: { s: 'providers', setup: 'github' },
} as const satisfies Record<string, Search>
const origins = ['finish', 'overview'] as const
export const setupReturn = {
  set: (way: keyof typeof places, from: Search['from']) =>
    sessionStorage.setItem(key, `${way} ${Date.now()} ${from ?? ''}`),
  clear: () => sessionStorage.removeItem(key),
  take(way: keyof typeof places): Search | undefined {
    const [left, at, from] = (sessionStorage.getItem(key) ?? '').split(' ')
    if (left !== way) return undefined
    setupReturn.clear()
    if (Date.now() - Number(at) > patience) return undefined
    return { ...places[way], from: origins.find((origin) => origin === from) }
  },
}
