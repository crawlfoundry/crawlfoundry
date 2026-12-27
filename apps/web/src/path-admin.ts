import type { Search } from './context.ts'
import type { Bag } from './path-words.ts'
import { isSetupPage, setupWords } from './setup-words.ts'

// The opaque id of an account, as the sign-in creates it.
const person = /^[A-Za-z0-9_-]{1,64}$/
const sections = new Set(['providers', 'connect', 'payments', 'system', 'organizations', 'registration'])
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

// The pages of the operator. One person opens as /admin/users/~<id>, a guided setup by its name
// as /admin/payments/polar-test.
export function adminParts(rest: Bag, take: (key: keyof Search) => string | undefined): string[] {
  const section = take('s')
  if (section === 'users') {
    const user = rest.entry
    if (typeof user !== 'string' || !person.test(user)) return ['admin', 'users']
    delete rest.entry
    return ['admin', 'users', '~' + user]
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
  if (area === 'admin' && section === 'users' && id.startsWith('~') && person.test(id.slice(1)))
    search.entry = id.slice(1)
  else if (setupIn(area, section, id)) search.setup = id
  else return parts
  return [area, section, ...more]
}
