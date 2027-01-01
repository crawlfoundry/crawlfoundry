import type { Search } from './context.ts'
import type { Bag } from './path-words.ts'
import { isSetupPage, setupWords } from './setup-words.ts'

// The opaque id of an account, as the sign-in creates it.
const person = /^[A-Za-z0-9_-]{1,64}$/
const team = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
// The lists that open one entry as a page of its own.
const entries: Record<string, RegExp> = { users: person, organizations: team }
const sections = new Set([
  'figures',
  'runs',
  'sales',
  'providers',
  'connect',
  'payments',
  'system',
  'registration',
])
// The pages that open a guided setup in a window. Its word follows the page.
const windows: Record<string, readonly unknown[]> = {
  'admin/payments': setupWords.payments,
  'admin/providers': setupWords.providers,
  'setup/sources': setupWords.providers,
  'setup/providers': setupWords.providers,
}
const setupIn = (area: string, section: string, word: unknown) =>
  windows[area + '/' + section]?.includes(word) ?? false

const withWindow = (
  area: string,
  section: string,
  rest: Bag,
  take: (key: keyof Search) => string | undefined,
) => [area, section, ...(setupIn(area, section, rest.setup) ? [String(take('setup'))] : [])]

// The pages of the operator. One person opens as /admin/users/~<id>, one organization as
// /admin/organizations/~<id>, a guided setup by its name as /admin/payments/polar-test.
export function adminParts(rest: Bag, take: (key: keyof Search) => string | undefined): string[] {
  const section = take('s')
  const entry = section && entries[section]
  if (entry) {
    const id = rest.entry
    if (typeof id !== 'string' || !entry.test(id)) return ['admin', section]
    delete rest.entry
    return ['admin', section, '~' + id]
  }
  // Any other section belonged to the former settings and opens the overview.
  if (!section || !sections.has(section)) return ['admin']
  return withWindow('admin', section, rest, take)
}
// The first setup of an installation. A window of its page opens as /setup/providers/google.
export function setupParts(rest: Bag, take: (key: keyof Search) => string | undefined): string[] {
  const page = take('s')
  return isSetupPage(page) ? withWindow('setup', page, rest, take) : ['setup']
}
// What stands behind the section is read here. The rest of the address stays as it is.
export function adminIn(parts: string[], search: Bag) {
  const [area = '', section = '', id = '', ...more] = parts
  if (area === 'admin' && id.startsWith('~') && entries[section]?.test(id.slice(1)))
    search.entry = id.slice(1)
  else if (setupIn(area, section, id)) search.setup = id
  else return parts
  return [area, section, ...more]
}
