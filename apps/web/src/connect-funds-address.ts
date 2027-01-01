import { orgAreas, uuid } from './path-words.ts'

// A return destination for sign-in only. Access still depends on the session.
export function connectFunds(pathname: string, search: string) {
  const [start, kind, slug, area, ...extra] = pathname.split('/')
  if (
    start ||
    kind !== 'o' ||
    !slug ||
    !/^[a-z0-9][a-z0-9-]*$/.test(slug) ||
    area !== orgAreas['/org/guthaben'] ||
    extra.length
  )
    return undefined
  const query = new URLSearchParams(search)
  return query.size === 1 && uuid.test(query.get('connect') ?? '') ? pathname + search : undefined
}
