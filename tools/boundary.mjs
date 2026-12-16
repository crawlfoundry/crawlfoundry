export function assertBrowserModule(id) {
  const path = id.replaceAll('\\', '/')
  const forbidden =
    /(?:^|\/)(?:packages\/(?:database|core)|apps\/(?:server|worker)|node_modules\/(?:pg|pg-boss|drizzle-orm|better-auth|@crawlfoundry\/(?:database|core|server|worker)))(?:\/|$)/
  if (forbidden.test(path) || path.includes('browser-external:node:') || path.startsWith('node:')) {
    throw new Error('Forbidden browser import: ' + id)
  }
}
export function browserBoundary() {
  return {
    name: 'browser-boundary',
    enforce: 'pre',
    moduleParsed(info) {
      assertBrowserModule(info.id)
      for (const id of [...info.importedIds, ...info.dynamicallyImportedIds]) assertBrowserModule(id)
    },
    generateBundle(_, bundle) {
      for (const entry of Object.values(bundle)) {
        if (entry.type === 'chunk') for (const id of Object.keys(entry.modules)) assertBrowserModule(id)
      }
    },
  }
}
